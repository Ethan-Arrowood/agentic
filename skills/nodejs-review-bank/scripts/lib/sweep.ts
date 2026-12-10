// The cleanup sweep: open networking PRs (or, with --all, every open PR)
// whose authors went quiet, so the
// user can apply `stalled` or ping the author. Read-only: it lists, and the
// user acts. The ledger (<bank>/sweep.json) keeps what the user did, so a
// PR comes back only when its author pushes.
import path from "node:path";
import { BANK, NAME, OWNER, REPO } from "./config.ts";
import { parsePr } from "./entry.ts";
import { gh, graphql, me } from "./github.ts";
import { DAY, clip, die, iso, now, parseIso, print, readCacheJson, readText, sleep, writeAtomic, writeCacheJson } from "./util.ts";

// The networking labels to sweep, space- or comma-separated.
const LABELS = (process.env.SWEEP_LABELS ?? "net http https http2 quic dgram tls dns stream").split(/[\s,]+/).filter(Boolean);
const LIST_SLEEP = Number(process.env.SWEEP_SLEEP ?? "10"); // seconds between label lists
const STALLED_DAYS = 180; // no author activity for 6 months
const ACTIVE_RECHECK_DAYS = 30; // when a PR found active is checked again
const LEDGER = path.join(BANK, "sweep.json");
const DISPOSITIONS = ["stalled", "pinged", "kept", "reviewed", "closed"];
const EXTERNAL = ["NONE", "FIRST_TIMER", "FIRST_TIME_CONTRIBUTOR", "CONTRIBUTOR"];

// disposition is one of DISPOSITIONS, or active (found active; checked again
// after ACTIVE_RECHECK_DAYS).
type Swept = { disposition: string; head: string; at: string };
type Ledger = { swept: Record<string, Swept> };

type Listed = { number: number; createdAt: string; isDraft: boolean; author: { login: string } | null; labels: { name: string }[] };

type Detail = {
  number: number;
  title: string;
  createdAt: string;
  headRefOid: string;
  mergeable: string;
  authorAssociation: string;
  author: { login: string } | null;
  commits: { nodes: { commit: { committedDate: string; statusCheckRollup: { state: string } | null } }[] };
  comments: { nodes: { author: { login: string } | null; createdAt: string }[] };
  timelineItems: { nodes: LabelEvent[] };
};

type LabelEvent = { __typename: string; createdAt: string; actor: { login: string } | null; label: { name: string } };

// The user labeled this PR stalled, and something removed the label since.
type Unstalled = { labeledAt: number; removedAt: number; removedBy: string };

function readLedger(): Ledger {
  try {
    const l = JSON.parse(readText(LEDGER)) as Ledger;
    return { swept: l.swept ?? {} };
  } catch {
    return { swept: {} };
  }
}

function writeLedger(l: Ledger): void {
  writeAtomic(LEDGER, JSON.stringify(l, null, 2) + "\n");
}

// Every open, non-draft PR not by the user with one of LABELS. gh pr list
// ANDs repeated --label flags, so it lists one label at a time, spaced.
// With all, it lists every open PR in one paginated call instead.
function discover(all: boolean): Map<string, Listed> {
  const login = me();
  const prs = new Map<string, Listed>();
  const lists = all ? [[]] : LABELS.map((label) => ["--label", label]);
  for (const [i, filter] of lists.entries()) {
    if (i) sleep(LIST_SLEEP);
    const out: Listed[] = JSON.parse(gh("pr", "list", "--repo", REPO, "--state", "open", ...filter,
      "--limit", all ? "10000" : "1000", "--json", "number,createdAt,author,isDraft,labels"));
    for (const p of out) {
      if (!p.isDraft && p.author?.login !== login) prs.set(String(p.number), p);
    }
  }
  return prs;
}

function details(prs: string[]): Map<string, Detail> {
  const out = new Map<string, Detail>();
  for (let i = 0; i < prs.length; i += 30) {
    const fields = prs.slice(i, i + 30).map((n) =>
      `p${n}: pullRequest(number:${n}){number title createdAt headRefOid mergeable authorAssociation author{login} ` +
      "commits(last:1){nodes{commit{committedDate statusCheckRollup{state}}}} comments(last:50){nodes{author{login} createdAt}} " +
      "timelineItems(last:50,itemTypes:[LABELED_EVENT,UNLABELED_EVENT]){nodes{__typename " +
      "...on LabeledEvent{createdAt actor{login} label{name}} ...on UnlabeledEvent{createdAt actor{login} label{name}}}}}").join(" ");
    const repo = graphql<Record<string, Detail | null>>(`query{repository(owner:"${OWNER}",name:"${NAME}"){${fields}}}`);
    for (const d of Object.values(repo)) if (d) out.set(String(d.number), d);
  }
  return out;
}

// The author's last activity: their last commit, or their last comment.
// updatedAt is useless here: bot and label sweeps and collaborators'
// comments keep it recent on PRs whose author left long ago.
function lastAuthorActivity(d: Detail): number {
  const commit = parseIso(d.commits.nodes.at(-1)?.commit.committedDate) ?? 0;
  const login = d.author?.login;
  const comments = d.comments.nodes.filter((c) => login && c.author?.login === login).map((c) => parseIso(c.createdAt) ?? 0);
  return Math.max(commit, ...comments);
}

// Whether the user labeled the PR stalled and the label was removed since.
// node's close-stalled workflow (actions/stale) removes it when it counts
// activity after the label, so the PR stays open with nothing to show for
// the user's earlier pass.
function unstalled(d: Detail, login: string): Unstalled | null {
  const events = d.timelineItems.nodes.filter((e) => e.label?.name === "stalled");
  const mine = events.filter((e) => e.__typename === "LabeledEvent" && e.actor?.login === login).at(-1);
  if (!mine) return null;
  const labeledAt = parseIso(mine.createdAt) ?? 0;
  const removed = events.find((e) => e.__typename === "UnlabeledEvent" && (parseIso(e.createdAt) ?? 0) >= labeledAt);
  if (!removed) return null;
  return { labeledAt, removedAt: parseIso(removed.createdAt) ?? 0, removedBy: removed.actor?.login ?? "ghost" };
}

function day(t: number): string {
  return iso(t).slice(0, 10);
}

// bank.ts sweep [--all] [--batch N]: the oldest N open networking PRs (or,
// with --all, any open PRs) not swept yet (or revived by a push), split into
// clean `stalled` targets (external authors) and collaborator-parked PRs
// (ping or leave). With --all, it reads details oldest first and stops once
// the batch is full, since reading all ~2,000 open PRs would take dozens of
// GraphQL calls.
export function sweepCmd(args: string[]): void {
  if (args[0] === "mark") return markCmd(args.slice(1));
  const all = args.includes("--all");
  const i = args.indexOf("--batch");
  const batchArg = i >= 0 ? args[i + 1] ?? die("--batch needs a value", 2) : "30";
  if (!/^\d+$/.test(batchArg) || Number(batchArg) < 1) die("--batch must be a positive whole number", 2);
  const batch = Number(batchArg);

  const login = me();
  const ledger = readLedger();
  const listed = discover(all);
  const labeled = [...listed.values()].filter((p) => p.labels.some((l) => l.name === "stalled"));
  const open = [...listed.values()].filter((p) => !p.labels.some((l) => l.name === "stalled"))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.number - b.number);
  // Every open PR but those found active recently: a handled one is checked
  // for a push, and any can turn out to be one the user stalled before.
  const due = open.filter((p) => {
    const s = ledger.swept[String(p.number)];
    return !(s?.disposition === "active" && now() - (parseIso(s.at) ?? 0) <= ACTIVE_RECHECK_DAYS * DAY);
  }).map((p) => String(p.number));

  const restall: string[] = [], quiet: [string, boolean][] = [];
  let active = 0, revived = 0, stillHandled = 0;
  const heads: Record<string, string> = {};
  let read = 0;
  for (let c = 0; c < due.length; c += 30) {
    if (all && quiet.length + restall.length >= batch) break;
    const chunk = due.slice(c, c + 30);
    const info = details(chunk);
    read += chunk.length;
    for (const n of chunk) {
      const d = info.get(n);
      if (!d) continue;
      heads[n] = d.headRefOid;
      const prior = ledger.swept[n];
      const handled = prior !== undefined && prior.disposition !== "active";
      // Every listed PR is open, so one the user closed was reopened.
      const reopened = handled && prior.disposition === "closed";
      const isRevived = handled && (prior.head !== d.headRefOid || reopened);
      if (handled && !isRevived) {
        stillHandled++;
        continue;
      }
      const last = lastAuthorActivity(d);
      const un = unstalled(d, login);
      const badges = [
        reopened ? "🔁 REOPENED (you closed it)" : isRevived ? `🔁 REVIVED (was ${prior!.disposition})` : "",
        `⏳ ${((now() - last) / (365 * DAY)).toFixed(1)}y`,
        d.mergeable === "CONFLICTING" ? "⚔️ CONFLICTING" : "",
        ["FAILURE", "ERROR"].includes(d.commits.nodes.at(-1)?.commit.statusCheckRollup?.state ?? "") ? "⚠️ CI" : "",
      ].filter(Boolean).join(" ");
      const line = `  https://github.com/${REPO}/pull/${n}  created ${day(parseIso(d.createdAt) ?? 0)}, ` +
        `author last active ${day(last)}  @${d.author?.login ?? "ghost"} (${d.authorAssociation})  ${badges}  ${clip(d.title, 60)}`;
      // Stalled by the user, label removed, and the author still silent since.
      if (un && last < un.labeledAt) {
        restall.push(`${line}\n      🏷️ you labeled it stalled ${day(un.labeledAt)}; @${un.removedBy} removed the label ${day(un.removedAt)}`);
        continue;
      }
      if (now() - last <= STALLED_DAYS * DAY && !isRevived) {
        ledger.swept[n] = { disposition: "active", head: d.headRefOid, at: iso(now()) };
        active++;
        continue;
      }
      if (isRevived) revived++;
      quiet.push([line, EXTERNAL.includes(d.authorAssociation)]);
    }
  }
  writeLedger(ledger);
  writeCacheJson("sweep-heads.json", { ...readCacheJson<Record<string, string>>("sweep-heads.json"), ...heads });

  const shown = quiet.slice(0, batch);
  const targets = shown.filter(([, ext]) => ext).map(([l]) => l), parked = shown.filter(([, ext]) => !ext).map(([l]) => l);
  const swept = Object.values(ledger.swept).filter((s) => s.disposition !== "active").length;
  print(`sweep: ${listed.size} open PRs ${all ? "(all)" : `labeled ${LABELS.join(" ")}`}; ${labeled.length} already labeled stalled ` +
    `(🏷️ the automation owns them); ${swept} handled by you before`);
  const unread = due.length - read;
  print(`batch: the oldest ${shown.length} of ${quiet.length} quiet PRs not swept yet; ` +
    (unread ? `${quiet.length - shown.length} more found, ${unread} PRs not read yet` : `${quiet.length - shown.length} more after this`) +
    " (mark these, then sweep again)");
  print(`\n🏷️ stalled by you before, label since removed, author still silent (${restall.length}): re-label or close`);
  print(restall.join("\n") || "  none");
  print(`\n🧹 stalled targets: external authors, no author activity for 6 months (${targets.length}), oldest first`);
  print(targets.join("\n") || "  none");
  print(`\n🤝 collaborator-parked: ping or leave, never treat as abandoned (${parked.length})`);
  print(parked.join("\n") || "  none");
  print(`\nactive (author activity within 6 months, checked again in ${ACTIVE_RECHECK_DAYS} days): ${active}; ` +
    `handled before and not pushed since: ${stillHandled}; revived: ${revived}`);
  print(`record what you did: bank.ts sweep mark <pr> ${DISPOSITIONS.join("|")}`);
}

// bank.ts sweep mark <pr> <disposition>: record what the user did, at the
// head the last sweep saw, so the PR stays out until its author pushes.
function markCmd(args: string[]): void {
  const usage = `usage: sweep mark <pr> ${DISPOSITIONS.join("|")}`;
  if (args.length !== 2) die(usage, 2);
  const pr = parsePr(args[0]);
  const disposition = args[1];
  if (!DISPOSITIONS.includes(disposition)) die(usage, 2);
  const head = readCacheJson<Record<string, string>>("sweep-heads.json")[pr] ?? die(`#${pr} wasn't in a sweep; run sweep first`, 2);
  const ledger = readLedger();
  ledger.swept[pr] = { disposition, head, at: iso(now()) };
  writeLedger(ledger);
  print(disposition === "closed"
    ? `#${pr}: closed; the sweep lists only open PRs, so it comes back only if it's reopened`
    : `#${pr}: ${disposition} at ${head.slice(0, 12)}; it comes back if the author pushes`);
}
