// The merge check: a PR that conflicts with its base gets no review. The
// user asks the author to rebase instead, or the bank defers it when
// someone already asked.
import { CLONE, DEFER_DAYS, REPO } from "./config.ts";
import { type Discussion, type PrInfo } from "./screen.ts";
import { clip, git, lines, parseIso, run, squash } from "./util.ts";

// The PR's merge with its base: clean, conflicting files, or unknown when
// the check couldn't run (a base the bank doesn't fetch, or a git error).
export type MergeCheck = { result: "clean" | "conflict" | "unknown"; base: string; files: string[]; why?: string };

// git merge-tree merges in memory, without a working tree, so it needs no
// slot. It writes the merged tree's objects to the clone's object store,
// where git gc prunes them. Exit 1 means conflicts, listed by name after
// the tree's oid.
export function mergeCheck(baseRef: string, ref: string): MergeCheck {
  const base = `upstream/${baseRef || "main"}`;
  if (git(["rev-parse", "--verify", "-q", `refs/remotes/${base}`], { check: false }).trim() === "") {
    return { result: "unknown", base, files: [], why: `${base} isn't fetched` };
  }
  const r = run(["git", "-C", CLONE, "merge-tree", "--write-tree", "--name-only", "--no-messages", base, ref]);
  if (r.status === 0) return { result: "clean", base, files: [] };
  if (r.status === 1) {
    const files = [...new Set(lines(r.stdout.trim()).slice(1).filter(Boolean))];
    return { result: "conflict", base, files };
  }
  return { result: "unknown", base, files: [], why: clip(squash(r.stderr) || `exit ${r.status}`, 120) };
}

// One line for the entry's note, list, and plan.
export function conflictLine(m: MergeCheck): string {
  const shown = m.files.slice(0, 3).join(", ") + (m.files.length > 3 ? `, +${m.files.length - 3} more` : "");
  return `conflicts with ${m.base} in ${m.files.length} file(s): ${shown || "?"}`;
}

const ASKS = /\brebase\b|\bmerge conflicts?\b|\bconflicts? with\b|\bresolve (?:the )?conflicts?\b/i;

export type RebaseAsk = { author: string; at: string; url: string | null; quote: string };

// The latest comment or review asking the author to rebase since the PR's
// head was committed, by anyone but the author or a bot. Null when there is
// none, or when the head's commit time is unknown: an older ask may predate
// a rebase.
export function rebaseAsk(info: PrInfo, disc: Discussion): RebaseAsk | null {
  const committed = parseIso(info.commits?.at(-1)?.committedDate ?? null);
  if (committed === null) return null;
  const author = info.author?.login ?? null;
  const asks = [...(disc.comments ?? []), ...(disc.reviews ?? [])].filter((c) => {
    const who = c.author ?? "";
    const at = parseIso(c.at ?? null);
    return who !== author && !who.endsWith("[bot]") && !who.startsWith("github-actions") &&
      at !== null && at > committed && ASKS.test(c.body ?? "");
  }).sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
  const last = asks.at(-1);
  if (!last) return null;
  const body = squash(last.body ?? "");
  const m = ASKS.exec(body)!;
  return { author: last.author!, at: last.at!, url: last.url ?? null,
    quote: clip(body.slice(Math.max(0, m.index - 40)), 120) };
}

// A conflict entry's body: the files and an outline for the user's comment.
// An outline, not a comment: the user writes it.
export function conflictBody(pr: string, info: PrInfo, m: MergeCheck): string {
  const author = info.author?.login || "ghost";
  return [
    `## [#${pr}](https://github.com/${REPO}/pull/${pr}) ${info.title} (merge conflict)`, "",
    "### Conflict", "",
    `The head ${info.headRefOid.slice(0, 12)} doesn't merge cleanly with \`${m.base}\`. No review was prepared.`, "",
    ...m.files.map((f) => `- \`${f}\``), "",
    "### Outline for your comment", "",
    `- Ask @${author} to rebase on \`${m.base.replace(/^upstream\//, "")}\` and resolve the conflicts.`,
    "- Name the conflicting files if there are only a few.",
    "- Say you'll review once it's rebased.", "",
    "### Next", "",
    `After you comment, \`sync\` holds it until @${author} pushes or comments, or ${DEFER_DAYS} days pass. ` +
    "The next prefetch checks the merge again.",
  ].join("\n") + "\n";
}
