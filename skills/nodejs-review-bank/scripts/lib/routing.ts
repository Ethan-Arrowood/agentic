// How Node.js routes reviews to the user: the team queue (PRs whose
// nodejs-github-bot review request lists one of the user's teams), the
// re-review lane (PRs the user already reviewed), and a PR's discussion.
// Every gh call is serial (the bin/gh shim) and backs off on the secondary
// rate limit. Read-only.
import { MY_TEAMS, NAME, OWNER, REPO, SEARCH_SLEEP, TEAM_LABELS } from "./config.ts";
import { gh, ghRaw, graphql, me } from "./github.ts";
import { CommandError, DAY, iso, lines, now, parseIso, printErr, sleep } from "./util.ts";

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

// Open, non-draft PR numbers not by the user that match the qualifiers. One
// page of 100 at a time, SEARCH_SLEEP seconds apart: search/* is the most
// sensitive endpoint to the secondary rate limit, and `gh api --paginate`
// fetches pages back to back. The search API returns at most 10 pages.
export function searchPrs(qualifiers: string): string[] {
  const out: string[] = [];
  for (let page = 1; page <= 10; page++) {
    const text = gh("api", "-X", "GET", "search/issues",
      "-f", `q=repo:${REPO} is:pr is:open draft:false -author:${me()} ${qualifiers}`,
      "-f", "per_page=100", "-f", `page=${page}`, "--jq", ".items[].number");
    const nums = lines(text).map((l) => l.trim()).filter((l) => /^\d+$/.test(l));
    out.push(...nums);
    if (nums.length < 100) break;
    sleep(SEARCH_SLEEP);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Team queue
// ---------------------------------------------------------------------------

export type QueueRun = {
  // <pr>\t<unchecked>\t<checked>\t<pinged>\t<labeled>: my teams, "-" when none
  rows: string[];
  failed: string[]; // calls that failed: search:<team>, label:<label>, comments:<pr>, or body:<pr>
  log: string[];
};

const BOT = "nodejs-github-bot";
const CHECKBOX = /^\s*- \[( |x)\] @nodejs\/(\S+)/;
const MENTION = /@nodejs\/([A-Za-z0-9_-]+)/g;

// A comment or PR body: who wrote it and what it says.
type Post = { user: string; body: string | null };

// MY_TEAMS that a person mentions in the posts. Quoted lines don't count,
// and neither do the user's own mentions: pinging a team isn't a request
// to yourself.
export function pingedTeams(posts: Post[], login: string): Set<string> {
  const out = new Set<string>();
  for (const p of posts) {
    if (p.user === BOT || p.user === login) continue;
    for (const line of lines(p.body ?? "")) {
      if (/^\s*>/.test(line)) continue;
      for (const m of line.matchAll(MENTION)) if (MY_TEAMS.includes(m[1])) out.add(m[1]);
    }
  }
  return out;
}

// PRs that ask one of MY_TEAMS for review, or are in its area. It first
// searches each team's mentions in PR bodies and comments, and each
// TEAM_LABELS label, then sorts each team on a PR into:
//   unchecked  an unchecked box in the bot's "Review requested:" list
//   checked    a checked box there: that team's review is satisfied
//   pinged     no box, but someone mentioned the team by hand
//   labeled    neither, but the PR has one of the team's labels
// The bot builds its list from CODEOWNERS, which doesn't cover every team,
// so a ping by hand or a label is all some PRs get. The PR body is read
// only when the comments hold no request.
export function buildQueue(): QueueRun {
  const run: QueueRun = { rows: [], failed: [], log: [] };
  const login = me();
  const candidates = new Set<string>();
  for (const team of MY_TEAMS) {
    run.log.push(`== search @nodejs/${team} @ ${iso(now())} ==`);
    try {
      for (const n of searchPrs(`in:body,comments "@nodejs/${team}"`)) candidates.add(n);
    } catch (err) {
      if (!(err instanceof CommandError)) throw err;
      run.failed.push(`search:${team}`);
      run.log.push(err.message);
    }
    sleep(SEARCH_SLEEP);
  }
  const labeled = new Map<string, Set<string>>();
  for (const [team, labels] of TEAM_LABELS) {
    if (!MY_TEAMS.includes(team)) continue;
    for (const label of labels) {
      run.log.push(`== search label ${label} @ ${iso(now())} ==`);
      try {
        for (const n of searchPrs(`label:"${label}"`)) {
          candidates.add(n);
          labeled.set(n, (labeled.get(n) ?? new Set()).add(team));
        }
      } catch (err) {
        if (!(err instanceof CommandError)) throw err;
        run.failed.push(`label:${label}`);
        run.log.push(err.message);
      }
      sleep(SEARCH_SLEEP);
    }
  }
  const prs = [...candidates].sort((a, b) => Number(a) - Number(b));
  run.log.push(`== ${prs.length} candidates; reading review requests ==`);
  const fail = (what: string, err: unknown) => {
    if (!(err instanceof CommandError)) throw err;
    run.failed.push(what);
    run.log.push(err.message);
  };
  for (const n of prs) {
    let posts: Post[];
    try {
      posts = lines(gh("api", "--paginate", `repos/${REPO}/issues/${n}/comments`,
        "--jq", ".[] | {user: .user.login, body}")).filter(Boolean).map((l) => JSON.parse(l) as Post);
    } catch (err) {
      fail(`comments:${n}`, err);
      continue;
    }
    const todo = new Set<string>(), checked = new Set<string>();
    for (const p of posts.filter((x) => x.user === BOT)) {
      for (const line of lines(p.body ?? "")) {
        const m = CHECKBOX.exec(line);
        if (!m || !MY_TEAMS.includes(m[2])) continue;
        (m[1] === " " ? todo : checked).add(m[2]);
      }
    }
    let pinged = pingedTeams(posts, login);
    if (!todo.size && !checked.size && !pinged.size) {
      try {
        const pr = JSON.parse(gh("api", `repos/${REPO}/issues/${n}`, "--jq", "{user: .user.login, body}")) as Post;
        pinged = pingedTeams([pr], login);
      } catch (err) {
        fail(`body:${n}`, err);
        continue;
      }
    }
    for (const t of [...todo, ...checked]) pinged.delete(t);
    const inArea = new Set([...labeled.get(n) ?? []].filter((t) => !todo.has(t) && !checked.has(t) && !pinged.has(t)));
    if (!todo.size && !checked.size && !pinged.size && !inArea.size) continue;
    const col = (s: Set<string>) => [...s].join(",") || "-";
    run.rows.push(`${n}\t${col(todo)}\t${col(checked)}\t${col(pinged)}\t${col(inArea)}`);
  }
  return run;
}

// ---------------------------------------------------------------------------
// Re-review lane
// ---------------------------------------------------------------------------

type Review = { author: { login: string } | null; state: string; commit: { oid: string } | null; submittedAt: string | null };
type ReviewedPr = {
  number: number;
  title: string;
  createdAt: string;
  updatedAt: string;
  headRefOid: string;
  mergeable: string;
  labels: { nodes: { name: string }[] };
  reviews: { nodes: Review[] };
};

const DECISIVE = new Set(["APPROVED", "CHANGES_REQUESTED", "DISMISSED"]);

// Each reviewer's latest decisive review. COMMENTED reviews don't change a
// reviewer's state, as in GitHub's review decision.
function latestStates(reviews: Review[]): Map<string, Review> {
  const out = new Map<string, Review>();
  const sorted = [...reviews].sort((a, b) => (a.submittedAt ?? "").localeCompare(b.submittedAt ?? ""));
  for (const r of sorted) if (r.author?.login && DECISIVE.has(r.state)) out.set(r.author.login, r);
  return out;
}

// The PR's re-review bucket and approval count. Null when the user only
// commented (or their only decisive review was dismissed by a later one).
//   RE-REVIEW-ASAP  changes requested, and the head moved: the author pushed a fix
//   RE-REVIEW       approved, and the head moved: the approval may not cover
//                   it. Not once it has commit-queue: the queue lands it.
//   CQ-CANDIDATE    approved at the head, enough approvals (2, or 1 once open
//                   over 7 days), mergeable or UNKNOWN, no commit-queue label
//   UNADDRESSED     changes requested, head unchanged: waiting on the author
//   CURRENT         everything else
function classify(d: ReviewedPr, login: string): [string | null, number] {
  const head = d.headRefOid;
  const labels = new Set(d.labels.nodes.map((l) => l.name));
  const states = latestStates(d.reviews.nodes);
  const mine = states.get(login);
  if (!mine) return [null, 0];
  const advanced = (mine.commit?.oid ?? head) !== head;
  const approvals = [...states.values()].filter((r) => r.state === "APPROVED").length;
  const needed = now() - (parseIso(d.createdAt) ?? now()) > 7 * DAY ? 1 : 2;
  if (mine.state === "CHANGES_REQUESTED") return [advanced ? "RE-REVIEW-ASAP" : "UNADDRESSED", approvals];
  if (mine.state === "APPROVED" && advanced) return [labels.has("commit-queue") ? "CURRENT" : "RE-REVIEW", approvals];
  if (mine.state === "APPROVED" && approvals >= needed && !labels.has("commit-queue") &&
      ["MERGEABLE", "UNKNOWN"].includes(d.mergeable)) {
    return ["CQ-CANDIDATE", approvals];
  }
  return ["CURRENT", approvals];
}

// Every open PR the user reviewed, one TSV row each:
//   bucket pr my_state my_state_commit my_last_review_commit head approvals
//   mergeable updated_at created_at labels
// bucket is NONE when the user only commented, labels are comma-separated,
// and missing values are "-". GitHub computes mergeable lazily, so UNKNOWN
// is common. `reviewed-by:` finds the user's own reviews; it isn't a search
// for review requests.
export function rereviewTsv(): string {
  const login = me();
  const prs = searchPrs(`reviewed-by:${login}`);
  const rows: ReviewedPr[] = [];
  for (let i = 0; i < prs.length; i += 30) {
    const fields = prs.slice(i, i + 30).map((n) =>
      `p${n}: pullRequest(number:${n}){number title createdAt updatedAt headRefOid mergeable ` +
      "labels(first:50){nodes{name}} reviews(last:100){nodes{author{login} state commit{oid} submittedAt}}}").join(" ");
    const repo = graphql<Record<string, ReviewedPr | null>>(`query{repository(owner:"${OWNER}",name:"${NAME}"){${fields}}}`);
    rows.push(...Object.values(repo).filter((d) => d !== null));
  }
  const oid = (r: Review | undefined) => r?.commit?.oid || "-";
  return rows.map((d) => {
    const [bucket, approvals] = classify(d, login);
    const mine = d.reviews.nodes.filter((r) => r.author?.login === login);
    const last = mine.reduce<Review | undefined>((a, r) => (!a || (r.submittedAt ?? "") >= (a.submittedAt ?? "") ? r : a), undefined);
    const decisive = latestStates(d.reviews.nodes).get(login);
    return [bucket ?? "NONE", d.number, decisive?.state ?? "-", oid(decisive), oid(last), d.headRefOid, approvals,
      d.mergeable, d.updatedAt, d.createdAt, d.labels.nodes.map((l) => l.name).join(",") || "-"].join("\t") + "\n";
  }).join("");
}

// ---------------------------------------------------------------------------
// Discussion
// ---------------------------------------------------------------------------

type Node = {
  author: { login: string } | null;
  authorAssociation: string;
  createdAt?: string;
  submittedAt?: string;
  isMinimized: boolean;
  minimizedReason: string | null;
  body: string;
  url?: string;
  state?: string;
  commit?: { oid: string } | null;
};
type ThreadNode = { isResolved: boolean; isOutdated: boolean; path: string; line: number | null; comments: { nodes: Node[] } };
type PrDiscussion = {
  reviews: { totalCount: number; nodes: Node[] };
  comments: { totalCount: number; nodes: Node[] };
  reviewThreads: { totalCount: number; nodes: ThreadNode[] };
};

type Item = { author: string; association: string; at: string | null; status: string; body: string; url: string | null };
export type DiscussionJson = {
  pr: number;
  reviews: (Item & { state: string; commit: string })[];
  comments: Item[];
  threads: { path: string; line: number | null; resolved: boolean; outdated: boolean; comments: Item[] }[];
  excluded: { kind: string; author: string; why: string; where: string }[];
  block_check: string;
  truncated: string[];
};

const DROPPED = ["spam", "abuse", "low-quality", "off-topic"];
const OUTSIDERS = ["NONE", "FIRST_TIMER", "FIRST_TIME_CONTRIBUTOR", "CONTRIBUTOR"];

// Logins the org blocked, among authors who aren't members. The check needs
// the user's org moderation rights (204 blocked, 404 not); without them it
// is "unavailable". A lookup that fails leaves that author unchecked and
// makes it "unknown". BLOCKS=0 turns it off.
function blockedLogins(nodes: Node[]): [Set<string>, string] {
  const blocked = new Set<string>();
  if (process.env.BLOCKS === "0") return [blocked, "off"];
  let check = "ok";
  const logins = new Set(nodes.filter((x) => OUTSIDERS.includes(x.authorAssociation)).map((x) => x.author?.login)
    .filter((l): l is string => Boolean(l)));
  for (const login of [...logins].sort()) {
    const r = ghRaw("api", "-i", `orgs/${OWNER}/blocks/${login}`);
    const code = lines(r.stdout)[0]?.split(" ")[1] ?? "";
    if (code === "204") blocked.add(login);
    else if (code === "404") continue;
    else if (code === "") {
      check = "unknown";
      printErr(`note: block check for ${login} failed; not checked`);
    } else {
      printErr(`note: org block check unavailable (HTTP ${code}); skipping it`);
      return [blocked, "unavailable"];
    }
  }
  return [blocked, check];
}

// A PR's reviews, comments, and inline threads, without content hidden as
// spam, abuse, low-quality, or off-topic, or by a user the org blocked. Those
// are listed under excluded, without bodies. Content hidden as outdated,
// duplicate, or resolved stays, with status resolved-context. Reads through
// GraphQL, because only GraphQL has isMinimized and minimizedReason. Takes
// the first 100 of each list; truncated names any list with more.
export function discussion(prArg: string): DiscussionJson {
  const n = Number(prArg);
  const who = "author{login} authorAssociation isMinimized minimizedReason body url";
  const repo = graphql<{ pullRequest: PrDiscussion | null }>(`query{repository(owner:"${OWNER}",name:"${NAME}"){` +
    `pullRequest(number:${n}){reviews(first:100){totalCount nodes{${who} state submittedAt commit{oid}}} ` +
    `comments(first:100){totalCount nodes{${who} createdAt}} ` +
    `reviewThreads(first:100){totalCount nodes{isResolved isOutdated path line comments(first:50){nodes{${who} createdAt}}}}}}}`);
  const p = repo.pullRequest ?? (() => { throw new CommandError(`discussion: no PR ${n}`); })();
  const truncated = (["reviews", "comments", "reviewThreads"] as const).filter((k) => p[k].totalCount > 100);
  for (const k of truncated) printErr(`warning: ${k} has ${p[k].totalCount} entries; only the first 100 are shown`);

  const all = [...p.reviews.nodes, ...p.comments.nodes, ...p.reviewThreads.nodes.flatMap((t) => t.comments.nodes)];
  const [blocked, blockCheck] = blockedLogins(all);
  const login = (x: Node) => x.author?.login ?? "ghost";
  const reason = (x: Node) => (x.minimizedReason ?? "").toLowerCase().replace(/_/g, "-");
  const isBlocked = (x: Node) => blocked.has(login(x));
  const hidden = (x: Node) => (x.isMinimized && DROPPED.includes(reason(x))) || isBlocked(x);
  const why = (x: Node) => (isBlocked(x) ? "org-blocked user" : `hidden as ${reason(x)}`);
  const item = (x: Node): Item => ({
    author: login(x), association: x.authorAssociation, at: x.createdAt ?? x.submittedAt ?? null,
    status: x.isMinimized ? "resolved-context" : "active", body: x.body, url: x.url ?? null,
  });
  const excluded = (kind: string, xs: Node[], where = "") =>
    xs.filter(hidden).map((x) => ({ kind, author: login(x), why: why(x), where }));
  return {
    pr: n,
    reviews: p.reviews.nodes.filter((x) => !hidden(x) && (x.body.length > 0 || x.state !== "COMMENTED"))
      .map((x) => ({ ...item(x), state: x.state ?? "", commit: (x.commit?.oid ?? "").slice(0, 12) })),
    comments: p.comments.nodes.filter((x) => !hidden(x)).map(item),
    threads: p.reviewThreads.nodes.map((t) => ({
      path: t.path, line: t.line, resolved: t.isResolved, outdated: t.isOutdated,
      comments: t.comments.nodes.filter((x) => !hidden(x)).map(item),
    })).filter((t) => t.comments.length > 0),
    excluded: [...excluded("review", p.reviews.nodes), ...excluded("comment", p.comments.nodes),
      ...p.reviewThreads.nodes.flatMap((t) => excluded("inline", t.comments.nodes, `${t.path}:${t.line ?? "?"}`))],
    block_check: blockCheck,
    truncated,
  };
}
