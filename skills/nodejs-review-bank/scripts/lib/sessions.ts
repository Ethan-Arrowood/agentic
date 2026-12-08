// Review sessions: one headless agent session per review. bank.ts starts,
// resumes, verifies, and archives them, so the orchestrating chat never reads
// a dossier or a draft. The session's id and working directory are in the
// entry, so the user can open it with `claude --resume <id>` from that
// directory. Only Claude Code is supported: its session ids can be chosen up
// front (`--session-id`), so the entry records one before the agent starts.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import {
  ARCHIVE, BANK_SCRIPT, LOCKS, PROFILE, REFERENCE, SESSION_LIMIT, SLOT_LIMIT, BRIEFS, CACHE, CLAUDE_HOME, CLONE, DOSSIER, ENV, NC, REPO, SESSION_CMD, SESSION_MAX_TOKENS,
  SESSION_MODEL, SESSION_TIMEOUT_MINUTES, SESSION_TOOLS, SESSIONS, WORK,
} from "./config.ts";
import { put, deferCmd } from "./commands.ts";
import {
  BY_HAND, type Entry, dropInputs, hasValue, load, openMarker, parsePr, save, sessionPidFile, stopSession,
} from "./entry.ts";
import { Flock, SlotLock, entryLock, running } from "./lock.ts";
import { slots } from "./slots.ts";
import { MINUTE, clip, die, iso, lines, now, print, readText, removeTree, run, sleep, squash, writeText } from "./util.ts";

const TOOL = "claude";
const LOG = path.join(CACHE, "sessions.tsv");
const LOG_COLUMNS = ["at", "pr", "role", "session", "status", "seconds", "cost_usd", "turns", "context"];

type Role = "prepare" | "verify" | "check-defer" | "resume";

type Outcome = {
  ok: boolean;
  result: string; // the agent's final message
  error: string;
  cost: number;
  turns: number;
  context: number; // tokens in the context at the last model call
  seconds: number;
  denials: number; // tool calls the permission rules refused
};

// "claude:<uuid>" as [tool, id], or null.
function parseSession(v: string): [string, string] | null {
  if (!hasValue(v)) return null;
  const i = v.indexOf(":");
  return i < 0 ? null : [v.slice(0, i), v.slice(i + 1)];
}

// Claude Code keeps a session's transcript under projects/, in a directory
// named for the working directory with every character other than a letter
// or digit replaced by "-". The directory may be named for the path as given
// or with symlinks resolved, so look for both. Null when there is none.
function transcriptPath(cwd: string, id: string): string | null {
  const dirs = new Set([cwd]);
  try {
    dirs.add(fs.realpathSync(cwd));
  } catch {
    // gone: only the path as given
  }
  for (const d of dirs) {
    const p = path.join(CLAUDE_HOME, "projects", d.replace(/[^A-Za-z0-9]/g, "-"), `${id}.jsonl`);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Briefs
// ---------------------------------------------------------------------------

// briefs/<name>.md with each {{key}} filled in. A key the brief uses but vars
// lacks is a bug in the caller.
function brief(name: string, vars: Record<string, string>): string {
  const all: Record<string, string> = { ...vars };
  if (name !== "rules") all.rules = brief("rules", vars);
  return readText(path.join(BRIEFS, `${name}.md`)).replace(/\{\{(\w+)\}\}/g, (_, k: string) => {
    if (!(k in all)) throw new Error(`briefs/${name}.md: no value for {{${k}}}`);
    return all[k];
  }).trim() + "\n";
}

function briefVars(e: Entry, head: string, slot: string | null): Record<string, string> {
  return {
    pr: e.pr, url: `https://github.com/${REPO}/pull/${e.pr}`, lane: e.lane, head, dossier: path.join(DOSSIER, e.pr),
    work: path.join(WORK, e.pr),
    clone: CLONE, nc: NC, bank: BANK_SCRIPT, reference: REFERENCE, ref: `refs/review-bank/${e.pr}`,
    slot: slot ? `${slot} (slot ${slotName(slot)}), held for you; build and run only there` : "none",
    slotsnote: SLOT_LIMIT === 0
      ? "- This bank has no build slots: put a run under Open questions, not Needs a run, unless it can wait for the user."
      : "",
    exec: slot ? `${BANK_SCRIPT} slot exec ${slotName(slot)} ${e.pr}` : "(no slot)",
    rereview: hasValue(e.rereview_from)
      ? `This is a re-review: the user's last decisive review was at ${e.rereview_from}. Focus on what changed since.`
      : "",
    earlier: earlierSummary(e.pr) ?? "none",
  };
}

function slotName(p: string): string {
  return slots().find(([, sp]) => sp === p)?.[0] ?? "?";
}

// The most recent archived review of pr, or null.
function earlierSummary(pr: string): string | null {
  const names = fs.readdirSync(ARCHIVE).filter((f) => f.startsWith(`${pr}-`) && f.endsWith(".md"));
  const paths = names.map((f) => path.join(ARCHIVE, f));
  paths.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return paths[0] ?? null;
}

// ---------------------------------------------------------------------------
// Running a session
// ---------------------------------------------------------------------------

// Allowed tools: read anything, write only the PR's dossier and work folder
// (and the slot, when it has one), and run git and text tools. Never gh, and
// nothing that changes the clone without a slot.
function allowedTools(pr: string, slot: string | null): string[] {
  const d = path.join(DOSSIER, pr), w = path.join(WORK, pr);
  const tools = ["Read", "Grep", "Glob", "Skill", `Edit(/${d}/**)`, `Write(/${d}/**)`, `Edit(/${w}/**)`, `Write(/${w}/**)`,
    "Bash(git:*)", "Bash(grep:*)", "Bash(sed:*)", "Bash(awk:*)", "Bash(head:*)", "Bash(tail:*)", "Bash(wc:*)",
    "Bash(cat:*)", "Bash(jq:*)", "Bash(sort:*)", "Bash(uniq:*)", "Bash(diff:*)", "Bash(cut:*)", "Bash(tr:*)",
    "Bash(nl:*)", "Bash(ls:*)", "Bash(echo:*)", `Bash(${BANK_SCRIPT} show:*)`];
  if (slot) {
    tools.push(`Bash(${BANK_SCRIPT} slot exec ${slotName(slot)} ${pr}:*)`, `Edit(/${slot}/**)`, `Write(/${slot}/**)`);
  }
  return [...tools, ...SESSION_TOOLS.split(",").map((t) => t.trim()).filter(Boolean)];
}

function deniedTools(slot: string | null): string[] {
  const deny = ["Bash(gh:*)", "Bash(git push:*)", "Bash(git node:*)", "Bash(git commit:*)", "Bash(git fetch:*)",
    "WebFetch", "WebSearch"];
  if (!slot) {
    deny.push("Bash(git checkout:*)", "Bash(git switch:*)", "Bash(git reset:*)", "Bash(git clean:*)",
      "Bash(git apply:*)", "Bash(git stash:*)", "Bash(git restore:*)");
  }
  return deny;
}

type Run = { id: string; resume: boolean; cwd: string; prompt: string; slot: string | null; role: Role };

// The Claude Code command line. The prompt goes on stdin.
function command(pr: string, r: Run): string[] {
  const args = [SESSION_CMD, "-p", r.resume ? "--resume" : "--session-id", r.id, "--output-format", "json",
    "--permission-mode", "dontAsk", "--allowedTools", allowedTools(pr, r.slot).join(","),
    "--disallowedTools", deniedTools(r.slot).join(","), "--name", `review #${pr} (${r.role})`,
    "--add-dir", CLONE, "--add-dir", path.join(DOSSIER, pr), "--add-dir", path.join(WORK, pr)];
  if (r.slot) args.push("--add-dir", r.slot);
  if (SESSION_MODEL) args.push("--model", SESSION_MODEL);
  return args;
}

// Run one session turn to completion, recording its pid so a hold or a done
// entry can stop it, and log what it cost.
async function runSession(pr: string, r: Run): Promise<Outcome> {
  const started = now();
  const cmd = command(pr, r);
  fs.mkdirSync(path.join(WORK, pr), { recursive: true });
  const child = spawn(cmd[0], cmd.slice(1), { cwd: r.cwd, env: ENV, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "", stderr = "", timedOut = false;
  child.stdout.on("data", (b: Buffer) => (stdout += b.toString()));
  child.stderr.on("data", (b: Buffer) => (stderr += b.toString()));
  child.stdin.on("error", () => {});
  child.stdin.end(r.prompt);
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGTERM");
  }, SESSION_TIMEOUT_MINUTES * MINUTE);
  if (child.pid) writeText(sessionPidFile(pr), `${child.pid}\n`);
  const [status, spawnError] = await new Promise<[number, string]>((resolve) => {
    child.on("error", (err) => resolve([-1, err.message]));
    child.on("close", (code, signal) => resolve([code ?? -1, signal ? `killed by ${signal}` : ""]));
  });
  clearTimeout(timer);
  fs.rmSync(sessionPidFile(pr), { force: true });

  const out: Outcome = { ok: false, result: "", error: "", cost: 0, turns: 0, context: 0,
    seconds: Math.round((now() - started) / 1000), denials: 0 };
  const json = parseResult(stdout);
  if (json) {
    out.result = typeof json.result === "string" ? json.result : "";
    out.cost = Number(json.total_cost_usd) || 0;
    out.turns = Number(json.num_turns) || 0;
    out.context = contextTokens(json.usage);
    out.denials = Array.isArray(json.permission_denials) ? json.permission_denials.length : 0;
    out.ok = status === 0 && json.is_error !== true;
  }
  if (!out.ok) {
    out.error = timedOut ? `timed out after ${SESSION_TIMEOUT_MINUTES} minutes` :
      spawnError || squash(json && typeof json.result === "string" ? json.result : stderr || stdout).slice(-300) ||
      `exit ${status}`;
  }
  logSession(pr, r, out);
  const cost = out.cost ? ` $${out.cost.toFixed(2)}` : "";
  print(`session #${pr} ${r.role} ${TOOL}:${r.id}: ${out.ok ? "done" : "failed"} in ${out.seconds}s${cost}` +
    (out.denials ? `, ${out.denials} tool calls denied` : ""));
  return out;
}

// The JSON result object: the last line of stdout that parses as one.
function parseResult(stdout: string): Record<string, unknown> | null {
  for (const line of lines(stdout).reverse()) {
    try {
      const v: unknown = JSON.parse(line);
      if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
    } catch {
      // not JSON
    }
  }
  return null;
}

// Tokens in the context at the last model call: what a resume starts from.
function contextTokens(usage: unknown): number {
  if (!usage || typeof usage !== "object") return 0;
  const u = usage as Record<string, unknown>;
  const its = Array.isArray(u.iterations) ? u.iterations : [];
  const last = (its[its.length - 1] ?? u) as Record<string, unknown>;
  return ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens"]
    .reduce((n, k) => n + (Number(last[k]) || 0), 0);
}

function logSession(pr: string, r: Run, o: Outcome): void {
  if (!fs.existsSync(LOG)) writeText(LOG, LOG_COLUMNS.join("\t") + "\n");
  const row = [iso(now()), pr, r.role, `${TOOL}:${r.id}`, o.ok ? "ok" : "failed", String(o.seconds),
    o.cost.toFixed(4), String(o.turns), String(o.context)];
  fs.appendFileSync(LOG, row.join("\t") + "\n");
}

function logRows(): Record<string, string>[] {
  if (!fs.existsSync(LOG)) return [];
  const [head, ...rows] = lines(readText(LOG)).filter((l) => l.trim()).map((l) => l.split("\t"));
  return rows.map((cols) => Object.fromEntries(head.map((k, i) => [k, cols[i] ?? ""])));
}

// Whether a session can be resumed: its transcript is still there and its
// context hadn't outgrown SESSION_MAX_TOKENS.
function resumable(cwd: string, session: [string, string]): boolean {
  if (session[0] !== TOOL || !transcriptPath(cwd, session[1])) return false;
  const last = logRows().filter((r) => r.session === `${TOOL}:${session[1]}`).at(-1);
  return !last || Number(last.context) <= SESSION_MAX_TOKENS;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

// The slot's checkout, after checking that it is held for pr.
function slotPath(name: string | null, pr: string): string | null {
  if (name === null) return null;
  const slot = slots().find(([n]) => n === name) ?? die(`no slot ${name}`, 2);
  const holder = new SlotLock(name).holder();
  if (holder?.pr !== pr) die(`slot ${name} is not held for #${pr}; acquire it first (slot acquire ${name} ${pr})`, 2);
  return slot[1];
}

function refuseWhileOpen(pr: string): void {
  if (fs.existsSync(openMarker(pr))) {
    die(`#${pr}'s session is open for you (session open); run session close ${pr} first`, 3);
  }
}

// One session command per PR at a time.
function sessionLock(pr: string): Flock {
  const lock = new Flock(`session-${pr}`);
  if (!lock.acquire(false)) die(`a session command for #${pr} is already running`, 3);
  const others = runningSessions().filter((n) => n !== pr);
  if (others.length >= SESSION_LIMIT) {
    lock.release();
    die(`the ${PROFILE} profile runs ${SESSION_LIMIT} session(s) at a time; #${others.join(", #")} is running`, 3);
  }
  return lock;
}

// PRs whose review session's agent is running now.
function runningSessions(): string[] {
  return fs.readdirSync(LOCKS).map((f) => /^session-(\d+)\.pid$/.exec(f)?.[1]).filter((n): n is string => Boolean(n))
    .filter((n) => running(`session-${n}`));
}

// Edit the entry under its lock, if it is still prepared against head in one
// of states. Returns the saved entry, or null when it moved on.
function update(pr: string, head: string, states: string[], fields: Partial<Entry>): Entry | null {
  using lock = entryLock(pr).enter();
  const e = load(pr);
  if (!e || !states.includes(e.state) || e.head !== head) return null;
  Object.assign(e, fields);
  save(e);
  return e;
}

function gone(pr: string): never {
  const e = load(pr);
  die(`#${pr} is now ${e ? `${e.state} at ${e.head.slice(0, 12)}` : "gone"}; the session's work was not banked`, 5);
}

// A session run failed. Say why, unless the entry moved on meanwhile (a hold
// or a done entry stops its session): then say that.
function failed(pr: string, head: string, what: string, error: string): never {
  const e = load(pr);
  if (!e || !["preparing", "needs-run"].includes(e.state) || e.head !== head) gone(pr);
  die(`#${pr}: the ${what} session failed: ${error}. The entry stays ${e.state} ` +
    (e.state === "preparing" ? "until its lease lapses to stale." : "until it is resumed."));
}

// The last line of the agent's final message that starts with one of words.
function verdict(result: string, words: string[]): [string, string] | null {
  for (const line of lines(result).reverse()) {
    const m = /^\W*([A-Z-]+)\W*(?::\s*(.*))?$/.exec(line.trim());
    if (m && words.includes(m[1])) return [m[1], (m[2] ?? "").trim()];
  }
  return null;
}

// Prepare a prefetched entry: resume its earlier session when there is one
// (a re-review, or a PR back from a hold or a push), else start one. Then
// verify the draft in a fresh session and bank it.
async function start(pr: string, slotName: string | null): Promise<void> {
  using lock = sessionLock(pr);
  refuseWhileOpen(pr);
  const e0 = load(pr) ?? die(`no entry for ${pr}; prefetch it first`);
  if (BY_HAND.has(e0.lane)) die(`#${pr} is a ${e0.lane} entry; it needs no session`, 5);
  if (e0.state !== "preparing") die(`#${pr} is ${e0.state}, not preparing; prefetch it first`, 5);
  const head = e0.head, slot = slotPath(slotName, pr);
  const prior = parseSession(e0.session);
  const priorCwd = hasValue(e0.session_cwd) ? e0.session_cwd : SESSIONS;
  let resume = prior !== null && resumable(priorCwd, prior);
  const vars = briefVars(e0, head, slot);
  let out: Outcome | null = null;
  if (resume) {
    const r: Run = { id: prior![1], resume, cwd: priorCwd, slot, role: "prepare", prompt: brief("again", vars) };
    if (!update(pr, head, ["preparing"], { session_archived: "-", verifier: "-", lease: iso(now()) })) gone(pr);
    out = await runSession(pr, r);
    // A resume that fails (a lost transcript, say) starts fresh, unless
    // it ran out of time: a fresh session would likely do the same.
    if (!out.ok && !out.error.startsWith("timed out")) resume = false;
  }
  if (!resume) {
    const id = randomUUID();
    const fields = { session: `${TOOL}:${id}`, session_cwd: SESSIONS, session_archived: "-", verifier: "-", lease: iso(now()) };
    if (!update(pr, head, ["preparing"], fields)) gone(pr);
    out = await runSession(pr, { id, resume: false, cwd: SESSIONS, slot, role: "prepare", prompt: brief("prepare", vars) });
  }
  if (!out!.ok) failed(pr, head, "preparing", out!.error);
  await afterPrepare(pr, head, slot, out!, true);
}

// A prepare turn ended: check a defer, or verify and bank the draft.
async function afterPrepare(pr: string, head: string, slot: string | null, out: Outcome, retry: boolean): Promise<void> {
  const v = verdict(out.result, ["DEFER", "DRAFT"]);
  if (v?.[0] === "DEFER") {
    const reason = v[1] || die(`#${pr}: the preparing session deferred without a reason`);
    const e = update(pr, head, ["preparing"], { lease: iso(now()) }) ?? gone(pr);
    const check = await runSession(pr, {
      id: randomUUID(), resume: false, cwd: SESSIONS, slot: null, role: "check-defer",
      prompt: brief("check-defer", { ...briefVars(e, head, null), reason }),
    });
    const c = check.ok ? verdict(check.result, ["CONFIRMED", "REJECTED"]) : null;
    if (c?.[0] === "CONFIRMED") {
      deferCmd(pr, [reason]);
      return;
    }
    const why = c?.[1] || check.error || "no verdict";
    if (!retry) die(`#${pr}: the defer was rejected (${why}) and the session deferred again; not banked`);
    // The check rejected it: back to the preparing session, once.
    const s = parseSession(e.session)!;
    const again = await runSession(pr, {
      id: s[1], resume: true, cwd: hasValue(e.session_cwd) ? e.session_cwd : SESSIONS, slot, role: "prepare",
      prompt: `A fresh check rejected the defer: ${why}\nPrepare the review instead, as the first brief says, ` +
        `and end with the line DRAFT.\n`,
    });
    if (!again.ok) failed(pr, head, "preparing", again.error);
    return afterPrepare(pr, head, slot, again, false);
  }
  if (!fs.existsSync(path.join(DOSSIER, pr, "draft.md"))) {
    die(`#${pr}: the preparing session wrote no draft.md (it said: ${clip(squash(out.result), 200) || "nothing"})`);
  }
  await verifyAndPut(pr, head, slot);
}

// Check the draft in a fresh session, then bank what it wrote.
async function verifyAndPut(pr: string, head: string, slot: string | null): Promise<void> {
  const summary = path.join(DOSSIER, pr, "summary.md");
  fs.rmSync(summary, { force: true });
  const id = randomUUID();
  const e = update(pr, head, ["preparing", "needs-run"], { verifier: `${TOOL}:${id}`, lease: iso(now()) }) ?? gone(pr);
  const out = await runSession(pr, {
    id, resume: false, cwd: SESSIONS, slot, role: "verify", prompt: brief("verify", briefVars(e, head, slot)),
  });
  if (!out.ok) failed(pr, head, "verifying", `${out.error} (session verify ${pr} tries again)`);
  if (!fs.existsSync(summary)) {
    die(`#${pr}: the verifying session wrote no summary.md (it said: ${clip(squash(out.result), 200) || "nothing"})`);
  }
  put(pr, summary, head);
  print(`BANKED #${pr} ${load(pr)?.state ?? "gone"}`);
}

// Continue the review's session: run its Needs a run items in a slot, or
// pass it a message. Then verify and bank again.
async function resumeCmd(pr: string, slotName: string | null, message: string): Promise<void> {
  using lock = sessionLock(pr);
  refuseWhileOpen(pr);
  const e = load(pr) ?? die(`no entry for ${pr}`);
  if (!["preparing", "needs-run"].includes(e.state)) die(`#${pr} is ${e.state}, not preparing or needs-run`, 5);
  const s = parseSession(e.session) ?? die(`#${pr} has no session; use session start`, 5);
  if (s[0] !== TOOL) die(`#${pr}'s session is a ${s[0]} session; only ${TOOL} sessions can be resumed here`, 5);
  const slot = slotPath(slotName, pr);
  if (!message && !slot) die(`usage: session resume ${pr} --slot <name> (to run its Needs a run items) or a message`, 2);
  const vars = briefVars(e, e.head, slot);
  const prompt = message ? `${message}\n\nWrite the updated summary to ${vars.dossier}/draft.md and end with the line DRAFT.\n`
    : brief("run", vars);
  update(pr, e.head, ["preparing", "needs-run"], { lease: iso(now()), session_archived: "-" }) ?? gone(pr);
  const cwd = hasValue(e.session_cwd) ? e.session_cwd : SESSIONS;
  const out = await runSession(pr, { id: s[1], resume: true, cwd, slot, role: "resume", prompt });
  if (!out.ok) failed(pr, e.head, "resumed", out.error);
  await afterPrepare(pr, e.head, slot, out, true);
}

async function verifyCmd(pr: string, slotName: string | null): Promise<void> {
  using lock = sessionLock(pr);
  const e = load(pr) ?? die(`no entry for ${pr}`);
  if (!["preparing", "needs-run"].includes(e.state)) die(`#${pr} is ${e.state}, not preparing or needs-run`, 5);
  if (!fs.existsSync(path.join(DOSSIER, pr, "draft.md"))) die(`#${pr} has no draft.md to verify`, 5);
  await verifyAndPut(pr, e.head, slotPath(slotName, pr));
}

// Mark the session archived and stop it if it is running. --delete also
// removes its transcripts (the preparing and the verifying session's) and
// its work folder.
function archiveCmd(pr: string, del: boolean): void {
  const stopped = stopSession(pr);
  let e: Entry;
  {
    using lock = entryLock(pr).enter();
    e = load(pr) ?? die(`no entry for ${pr}`);
    if (!hasValue(e.session)) die(`#${pr} has no session`, 5);
    if (!hasValue(e.session_archived)) e.session_archived = iso(now());
    save(e);
  }
  const removed: string[] = [];
  if (del) {
    const cwd = hasValue(e.session_cwd) ? e.session_cwd : SESSIONS;
    for (const v of [e.session, e.verifier]) {
      const s = parseSession(v);
      if (!s || s[0] !== TOOL) continue;
      const p = transcriptPath(cwd, s[1]);
      if (p) {
        fs.rmSync(p);
        removed.push(s[1]);
      }
    }
  }
  const work = path.join(WORK, pr);
  const hadWork = del && fs.existsSync(work);
  if (hadWork) removeTree(work);
  print(`#${pr}: session ${e.session} archived${stopped ? ", stopped its running agent" : ""}` +
    (del ? `, ${removed.length} transcript(s) deleted` : "") + (hadWork ? `, ${work} deleted` : ""));
}

// inputs_owed: when a hold or a done entry left the dossier for close to drop.
type OpenSession = { short: string; url: string | null; at: string; inputs_owed?: string };

// Open the review's session for the user: Claude Code runs it in the
// background with Remote Control, so it can be used from the Claude app or
// claude.ai as well as with claude attach. Prints the link once it appears.
function openCmd(pr: string): void {
  using lock = sessionLock(pr);
  const e = load(pr) ?? die(`no entry for ${pr}`);
  const s = parseSession(e.session) ?? die(`#${pr} has no session`, 5);
  if (s[0] !== TOOL) die(`#${pr}'s session is a ${s[0]} session; only ${TOOL} sessions can be opened here`, 5);
  if (fs.existsSync(openMarker(pr))) {
    const o = JSON.parse(readText(openMarker(pr))) as OpenSession;
    print(`#${pr}: already open as ${o.short}${o.url ? `: ${o.url}` : ""}`);
    return;
  }
  const cwd = hasValue(e.session_cwd) ? e.session_cwd : SESSIONS;
  const r = run([SESSION_CMD, "--bg", "--resume", s[1], "--remote-control", `review #${pr}`],
    { cwd, env: ENV, stderr: "stdout" });
  if (/not trusted/i.test(r.stdout)) {
    die(`Claude Code doesn't trust ${cwd} yet. Run claude there once and accept the prompt ` +
      `(or set hasTrustDialogAccepted for it in ~/.claude.json), then retry`, 4);
  }
  const short = /backgrounded\W+([0-9a-z]+)/i.exec(r.stdout)?.[1];
  if (r.status !== 0 || !short) die(`#${pr}: could not open the session: ${clip(squash(r.stdout), 300)}`);
  // The Remote Control link shows up in the session's output once it connects.
  let url: string | null = null;
  for (let i = 0; i < 30 && !url; i++) {
    url = /https:\/\/claude\.ai\/code\/session_[A-Za-z0-9]+/.exec(run([SESSION_CMD, "logs", short], { env: ENV }).stdout)?.[0] ?? null;
    if (!url) sleep(1);
  }
  writeText(openMarker(pr), JSON.stringify({ short, url, at: iso(now()) } satisfies OpenSession) + "\n");
  print(`#${pr}: session open as ${short} (${TOOL}:${s[1]})`);
  print(url ? `  remote: ${url}` : "  remote: no link yet; it shows in the Claude app under Remote Control");
  print(`  here: claude attach ${short}. When done: bank.ts session close ${pr}`);
}

// Stop the session the user had open, and let the bank use it again. If the
// entry was held or finished meanwhile, drop the inputs that kept for it.
function closeCmd(pr: string): void {
  if (!fs.existsSync(openMarker(pr))) die(`#${pr}'s session is not open`, 5);
  const o = JSON.parse(readText(openMarker(pr))) as OpenSession;
  const r = run([SESSION_CMD, "stop", o.short], { env: ENV, stderr: "stdout" });
  let dropped = false;
  {
    using lock = entryLock(pr).enter();
    fs.rmSync(openMarker(pr));
    const e = load(pr);
    if (e && ["done", "waiting"].includes(e.state)) {
      dropped = fs.existsSync(path.join(DOSSIER, pr));
      dropInputs(pr);
    }
  }
  print(`#${pr}: session ${o.short} closed` + (r.status === 0 ? "" : ` (claude stop said: ${clip(squash(r.stdout), 200)})`));
  if (dropped) print(`  the entry is ${load(pr)!.state}: dropped its dossier and ref`);
}

// What sessions cost, from cache/sessions.tsv.
function costCmd(days: number): void {
  const since = now() - days * 24 * 60 * MINUTE;
  const rows = logRows().filter((r) => (Date.parse(r.at) || 0) >= since);
  const sum = (rs: Record<string, string>[], k: string) => rs.reduce((n, r) => n + (Number(r[k]) || 0), 0);
  const prs = new Set(rows.map((r) => r.pr));
  print(`sessions in the last ${days} days: ${rows.length} runs for ${prs.size} PRs, $${sum(rows, "cost_usd").toFixed(2)}` +
    (prs.size ? `, $${(sum(rows, "cost_usd") / prs.size).toFixed(2)} per PR` : ""));
  for (const role of ["prepare", "resume", "verify", "check-defer"]) {
    const rs = rows.filter((r) => r.role === role);
    if (!rs.length) continue;
    const failed = rs.filter((r) => r.status !== "ok").length;
    print(`  ${role.padEnd(11)} ${String(rs.length).padStart(4)} runs  $${sum(rs, "cost_usd").toFixed(2).padStart(8)}` +
      `  ${Math.round(sum(rs, "seconds") / rs.length)}s avg` + (failed ? `  ${failed} failed` : ""));
  }
}

export const SESSION_USAGE = "session start <pr> [--slot <name>] | resume <pr> [--slot <name>] [message...] | " +
  "verify <pr> [--slot <name>] | open <pr> | close <pr> | archive <pr> [--delete] | cost [--days N]";

export async function sessionCmd(args: string[]): Promise<void> {
  const [sub, ...rest] = args;
  const flag = (f: string): string | null => {
    const i = rest.indexOf(f);
    if (i < 0) return null;
    const v = rest[i + 1] ?? die(`${f} needs a value`, 2);
    rest.splice(i, 2);
    return v;
  };
  if (sub === "cost") {
    const d = flag("--days") ?? "7";
    if (!/^\d+$/.test(d)) die("--days must be a whole number", 2);
    return costCmd(Number(d));
  }
  const slot = flag("--slot");
  const del = rest.includes("--delete");
  const [prArg, ...words] = rest.filter((a) => a !== "--delete");
  if (!prArg) die(`usage: ${SESSION_USAGE}`, 2);
  const pr = parsePr(prArg);
  switch (sub) {
    case "start":
      return start(pr, slot);
    case "resume":
      return resumeCmd(pr, slot, words.join(" "));
    case "verify":
      return verifyCmd(pr, slot);
    case "open":
      return openCmd(pr);
    case "close":
      return closeCmd(pr);
    case "archive":
      return archiveCmd(pr, del);
    default:
      die(`usage: ${SESSION_USAGE}`, 2);
  }
}
