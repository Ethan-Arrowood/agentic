#!/usr/bin/env node
// A stand-in for the Claude Code CLI (`claude -p`), for the bank's session
// tests. Installed as SESSION_CMD.
//
// Turns come from $FAKE_CLAUDE_DIR/turns.json: {role: [turn, ...]}, where role is
// the one in --name ("review #5 (prepare)"). Each call takes the role's next
// turn, and the last one repeats. A turn has:
//   write    {file: text} written into the dossier (the second --add-dir)
//   result   the final message (default "DRAFT")
//   rc       exit status (default 0), is_error, cost, context (tokens)
//   sleep    seconds to wait before answering
// A resume of a session with no transcript fails like the real CLI. Every call
// is appended to $FAKE_CLAUDE_DIR/calls.log as {argv, cwd, prompt, role}.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { appendLine, readJson, sleep, write } from "./fake_lib.ts";

const d = process.env.FAKE_CLAUDE_DIR!;
const argv = process.argv.slice(2);
const cwd = process.cwd();

// Background sessions (session open/close): `--bg`, `logs`, and `stop`.
if (argv[0] === "logs" || argv[0] === "stop" || argv.includes("--bg")) {
  appendLine(path.join(d, "bg.log"), JSON.stringify({ argv, cwd }));
  if (process.env.FAKE_UNTRUSTED) {
    write(1, "Workspace not trusted. Run `claude` in this directory once and accept the trust prompt, then retry.\n");
  } else if (argv[0] === "logs") {
    write(1, "\x1b[2m/remote-control is active · Continue at https://claude.ai/code/session_01Fake\x1b[0m\n");
  } else if (argv.includes("--bg")) {
    write(1, `backgrounded · ${argv[argv.indexOf("--resume") + 1].slice(0, 8)} (idle)\n`);
  }
  process.exit(0);
}

const prompt = fs.readFileSync(0, "utf8");

function opt(flag: string): string | undefined {
  const i = argv.indexOf(flag);
  return i < 0 ? undefined : argv[i + 1];
}

const role = /\((.+)\)/.exec(opt("--name") ?? "")?.[1] ?? "?";
const addDirs = argv.flatMap((a, i) => (a === "--add-dir" ? [argv[i + 1]] : []));
appendLine(path.join(d, "calls.log"), JSON.stringify({ argv, cwd, prompt, role }));

const sid = opt("--resume") ?? opt("--session-id");
const home = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude");
const transcript = path.join(home, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"), `${sid}.jsonl`);
if (opt("--resume") && !fs.existsSync(transcript)) {
  write(1, `${JSON.stringify({ type: "result", is_error: true,
    result: `No conversation found with session ID: ${sid}`, session_id: sid ?? null })}\n`);
  process.exit(1);
}

const statePath = path.join(d, "turns.json");
const turns = readJson(statePath, {});
const queue: any[] = turns[role]?.length ? turns[role] : [{}];
const turn = queue.length > 1 ? queue.shift() : queue[0];
turns[role] = queue;
fs.writeFileSync(statePath, JSON.stringify(turns));

sleep(turn.sleep ?? 0);
for (const [f, text] of Object.entries(turn.write ?? {})) {
  fs.writeFileSync(path.join(addDirs[1], f), text as string);
}
fs.mkdirSync(path.dirname(transcript), { recursive: true });
appendLine(transcript, JSON.stringify({ prompt }));
const ctx = turn.context ?? 1000;
write(1, `${JSON.stringify({
  type: "result", is_error: turn.is_error ?? false, result: turn.result ?? "DRAFT",
  session_id: sid ?? null, total_cost_usd: turn.cost ?? 0.5, num_turns: 3,
  usage: { iterations: [{ input_tokens: 1, cache_read_input_tokens: ctx - 1 }] },
  permission_denials: [],
})}\n`);
process.exit(turn.rc ?? 0);
