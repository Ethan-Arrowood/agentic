---
name: nodejs-review-bank
description: Keeps a bank of prepared, verified nodejs/node reviews on disk, so the user can work through them one at a time. It finds the PRs nodejs-github-bot routed to the user's teams and a re-review lane of PRs they already reviewed, prunes landed or already-reviewed PRs, prepares each review in its own headless agent session, and reads the user's dispositions back from GitHub. The full profile runs a loop of ticks with parallel build slots; the lean profile prepares one PR ahead on request. Also runs a cleanup sweep for stalled PRs, in networking or across the repo. Never posts to GitHub. Use when the user wants a review bank or node reviews prepared in the background, says "node review queue" or asks what node PRs to review, says they're ready to work through prepared node reviews, or wants to clean up stalled or abandoned PRs, in networking or any subsystem.
metadata:
  author: Ethan Arrowood
  tags: nodejs, github, code-review, pull-requests, workflow, background
  version: 0.5.0
allowed-tools:
  - Bash
  - Read
  - Grep
  - Glob
---

# Node.js review bank

Keep a bank of prepared `nodejs/node` reviews ready, so the user works through them one at a time instead of waiting for each to be prepared. The bank lives on disk and survives context resets and restarts.

What to review, how to review it, the summary format, and every hard rule are in [references/review.md](references/review.md). This file covers when and how reviews are prepared, kept, and presented.

This skill builds on `nodejs-contribute` (building, running, CI status, and label policy), which must be installed alongside it.

## Hard rules

1. **All of the [review hard rules](references/review.md#hard-rules) apply.** Read-only on GitHub (never post, label, review, or react). The user writes all review text, following [Human Voice](https://ai-policy.dev/policies/human-voice/1.0.0). One PR action at a time. Full upstream URLs for every PR.
2. **Never bank an unverified finding as verified.** A preparing session's draft is a lead, not a result. A fresh verifier session checks it before it's banked. See [Verify](#4-verify).
3. **One agent per slot.** Only a session holding a slot builds, checks out, or runs anything. See [Slots](#slots).
4. **`gh` stays serial across all agents.** Only `bank.ts` calls `gh`, through a lock (`scripts/bin/gh`) with backoff on the secondary rate limit. It runs `git node metadata`, which calls GitHub itself, under the same lock. Review sessions read the dossier and can't call `gh`. GitHub's secondary rate limit trips on concurrent calls (see [GitHub rate limits](references/review.md#github-rate-limits)).
5. **CI status only from the dossier**, never `gh pr checks`: Jenkins from `ci-status.sh` (`ci.txt`), GitHub Actions from `gates.json`.
6. **The orchestrator doesn't read dossiers or drafts.** `bank.ts session` runs the preparing and verifying sessions and banks the result. The orchestrating chat reads `bank.ts` output and presents banked summaries, so its context lasts.

## Bank on disk

`scripts/bank.ts` owns the bank. It lives at `$XDG_STATE_HOME/nodejs-review-bank/` (default `~/.local/state/nodejs-review-bank/`, `NODE_REVIEW_BANK` overrides). That is outside every checkout, so no `git clean` or worktree removal touches it, and both slots share it.

| Path | Contents |
|------|----------|
| `prs/<pr>.md` | One entry per PR: front matter, then the review summary |
| `dossier/<pr>/` | Prefetched GitHub data for review sessions, and their drafts (see [The dossier](#the-dossier)). Rebuilt by each prefetch, and deleted when the entry is done or held. |
| `work/<pr>/` | What review sessions make: run scripts, logs, probes, rebuilt tests. Summaries cite them by path. Only `session archive <pr> --delete` removes it. |
| `cache/` | Team queue, re-review lane, candidate metadata, CI results for `cq` candidates, the Docker Hub answer, image pull and move results and logs, and `sessions.tsv` (each session run: role, id, time, cost, context size) |
| `sessions/` | The working directory of every review session. Resuming a session needs the directory it started in. |
| `locks/` | Tick, `gh`, per-entry, slot, and image pull and move locks. The kernel releases all but the slot locks when their process exits. |
| `archive/` | Earlier entries for a PR that came back after a new push |
| `slots.tsv` | Slot name and checkout path, one per line |

Entry front matter: `pr`, `url`, `title`, `author`, `lane`, `state`, `head` (SHA prepared against), `pr_head` (latest seen), `acted_head` (the head the user's action covered: the reviewed commit, else `head`), `created_at`, `prepared_at`, `presented_at`, `my_teams`, `rereview_from` (commit of the user's last decisive review), `needs_run` (count), `disposition`, `disposition_at`, `snooze_until`, `lease`, `note`, `wait_since` and `wait_for` (see [Holds](#holds)), `screen` (the [automation screen](#automation-screen) result), `session` (the review's session as `<tool>:<id>`), `session_cwd` (its working directory), `verifier` (the latest verifier session), `session_archived` (when the session was archived). The session fields are optional: entries without them work as before. Edit fields only through `bank.ts set`, `hold`, `defer`, and `unhold`.

**States:**

| State | Meaning |
|-------|---------|
| `preparing` | Dossier fetched, a session is preparing it. Lapses to `stale` after `LEASE_MINUTES` (120). |
| `needs-run` | Verified read-only, but some items wait for a slot run |
| `ready` | Verified and complete |
| `presented` | Shown to the user, waiting on their action. At most one at a time. |
| `stale` | The head moved after preparation. Re-prepared first on the next tick. |
| `waiting` | Held until others review it, the author comments, a push, the landing gates, or a time. A [deferred](#defer) PR waits here too. See [Holds](#holds). |
| `done` | The user acted, or the PR closed (`landed <sha>` when it has a "Landed in" comment), merged, became a draft, was deleted (`not-found`), or got `commit-queue` |

**Lanes**, in priority order: `screen` (PRs that failed the [automation screen](#automation-screen) or were unclear; quick, and handled by the user), `conflict` (PRs that don't merge with their base; see [Merge conflicts](#merge-conflicts)), `rereview-asap`, `rereview`, `cq`, `fresh` (one of the user's teams unchecked), `pinged` (someone mentioned one of the user's teams by hand, and the bot didn't list it), `labeled` (no one asked, but the PR has one of the team's `TEAM_LABELS` labels), `fresh-checked`, `skip` (the [subsystem skip list](references/review.md#subsystem-skip-list): inspector and diagnostics_channel). The first three are the [re-review lane](references/review.md#how-nodejs-routes-reviews)'s RE-REVIEW-ASAP, RE-REVIEW, and CQ-CANDIDATE buckets. Within a lane, the most recently updated PR comes first.

`bank.ts list` prints the bank by priority. `bank.ts show <pr>` prints one entry.

### The dossier

`bank.ts prefetch` writes these to `dossier/<pr>/`, all for the head on its `ref` line:

| File | Contents |
|------|----------|
| `pr.json` | `gh pr view`: title, body, labels, files, commits, `reviewDecision`, `mergeable` |
| `diff.patch` | The PR's diff |
| `discussion.json` | Comments, reviews, and inline threads, filtered (see [Reading the discussion](#reading-the-discussion)) |
| `ci.txt` | `ci-status.sh`: the Jenkins CI result, and whether it ran on the head |
| `gates.json` | GitHub check runs and commit statuses on the head (`checks.not_passing` lists the failing and unfinished ones), each reviewer's latest review with its commit and the teams it was made on behalf of, pending review requests, and `codeowners`: the owners of each changed path from `.github/CODEOWNERS` on the base branch, with whether each has reviewed |
| `timeline.json` | Commits and force-pushes, oldest first, and `head_pushed_at`: when the head was pushed (exact from a force-push, otherwise approximate) |
| `metadata.txt` | `cq` entries only: `git node metadata`, read-only: approvals by name, failed GitHub Actions jobs, the last Jenkins CI, and the generated commit metadata. A nonzero exit usually means it found a landing blocker. |
| `release-lines.txt` | Active release lines |
| `screen.json` | The [automation screen](#automation-screen): `result` (`pass`, `unclear`, or `fail`), why, and the signals found |
| `merge.json` | The [merge check](#merge-conflicts) against the base: `result` (`clean`, `conflict`, or `unknown`), the base, and the conflicting files. Not written for a screened PR. |
| `meta.json` | Head, ref, lane, `rereview_from` |
| `draft.md` | The preparing session's draft |
| `summary.md` | The verifier's checked version, which `put` banks |

A failed `gates.json` query or `git node metadata` run doesn't stop the prefetch: the file records the error.

The dossier holds inputs and drafts only. When prefetch rebuilds it, it moves every file it didn't prefetch (drafts, anything a session added) to `work/<pr>/from-<old head>/`, so a rebuild loses nothing a session made. `BANK_METADATA=all` writes `metadata.txt` for every lane, `off` for none.

A code owner team counts as reviewed only through a review made on its behalf, which GitHub records when the team was requested. "not requested" means the team was never asked or a member reviewed without the request, so check the reviewers before calling it missing. `reviewDecision: REVIEW_REQUIRED` with enough approvals usually means a code owner review is missing.

### Holds

A hold says "I've done my part; bring it back later". A `waiting` entry isn't planned, prepared, or presented, and doesn't count toward `BANK_TARGET`. Sync wakes it on any of its conditions, in `wait_for`:

| Condition | Wakes when |
|-----------|------------|
| `reviews=N` | N people other than the user and the author have reviewed since `wait_since`, in any review state |
| `push=<sha>` | The head moved from `<sha>` |
| `landing=<time>` | The landing wait is over: 48 hours from when the PR opened, 72 when those hours touch a Saturday or Sunday (UTC), none with `fast-track` (`nodejs-contribute`, *Landing*). Recomputed each sync. |
| `ci` | The cached `ci-status.sh` result is green at the head |
| `until=<time>` | That time passes |
| `author=<login>` | The PR's author comments since `wait_since` |
| `screen` | Marks a screen hold: an author comment or push wakes it for a review, and `until` alone brings it back with a close recommendation (see [Automation screen](#automation-screen)) |

The user's own actions don't wake a hold. A woken entry is `done` with the note `woke: <what woke it>`, and plan puts the PR back in its lane even at a head the user already acted on. Its `PREPARE` line carries the note. A PR that closes, becomes a draft, or is deleted while held is done as usual.

Holds come from five places:

- **By hand:** `bank.ts hold <pr> [--until <ISO>] [--until-reviews N] [--until-author] [note]` waits for N reviews by others (default 1, `0` for none), a push, or `--until`. `--until-author` also waits for a comment by the PR's author. It works for a candidate with no entry yet, and for an entry in any state. It makes no GitHub call, so the push condition uses the latest head the bank has seen. It drops the dossier and ref: others' reviews or a push make the old review stale anyway. `bank.ts unhold <pr>` wakes it now.
- **By [defer](#defer):** `bank.ts defer <pr> <reason>` holds a PR that isn't worth reviewing yet.
- **By sync, after a screen:** when the user acts on a `screen` entry (usually a comment asking for the policy), sync holds it on an author comment, a push, and `until` = `SCREEN_HOURS` (48) later. `bank.ts hold <pr> --screen [--until <ISO>] [note]` does the same by hand.
- **By a merge conflict:** prefetch defers a conflicting PR someone already asked to rebase, and sync holds a `conflict` entry once the user acts on it. Either waits for an author comment, a push, or `until` = `DEFER_DAYS` (7) later (see [Merge conflicts](#merge-conflicts)).
- **By sync:** when the user approves at the head and the PR can't land yet (the landing wait isn't over, or CI isn't green at the head), sync records the approval and holds the entry on one review by others, a push, and whichever landing gates are still closed. A wake by one gate leaves the other to the `cq` lane's own check. If anyone adds `commit-queue` while it's held, sync ends the hold and keeps the approval as the disposition: the queue lands the PR, so it doesn't come back.

`bank.ts plan --all` lists each hold as `WAIT <pr> lane=<lane>` with its conditions and note.

### Defer

Some PRs aren't worth the user's time yet, because others have already said what has to happen first. Deferring holds such a PR instead of presenting it:

```bash
scripts/bank.ts defer <pr> <reason>
```

It holds the entry until the author comments, the head moves past the current one, someone other than the user and the author reviews it, or `DEFER_DAYS` (7) pass. The note is `defer: <reason>`. It prints one line, `DEFER #<pr>: <reason>`: relay it to the user. `bank.ts unhold <pr>` reverses it. Like any hold, it works on an entry in any state, drops the dossier and ref, and frees the entry's place in `BANK_TARGET`.

The preparing session's triage (see [step 2](#2-prepare-each-planned-pr)) proposes a defer, and the user can ask for one while an entry is presented. Defer when:

- Another collaborator has an open request to the author with no reply: a benchmark, requested changes, or "let me rethink this".
- A linked PR may supersede this one.
- The author said more changes are coming.
- A run the review needs is blocked on the author: they must push a fix or rebase first (see [Needs a run](#needs-a-run)).

The reason is one line that quotes or links the comment it waits on, for example `mcollina asked for a benchmark (<comment URL>), no reply in 4 days`. When in doubt, review: the user can always skip.

## Profiles

The bank runs in one of two profiles:

| | `full` (default) | `lean` |
|-|------------------|--------|
| Prepared ahead (`BANK_TARGET`) | 6 | 1 |
| Slots | every row of `slots.tsv` | the first one, or none |
| Sessions at once | several (see [Per-tool settings](#per-tool-settings)) | one, enforced by `bank.ts session` |
| Image pulls and moves | each tick | no Docker Hub check or pull; each `next` moves a free slot to a newer local image |
| Ticks | a loop | none: `bank.ts next` when the user asks |

`lean` is the old sequential queue on a small machine: the user asks for the next review, the bank presents the one it prepared, and prepares the one after it while they read.

```bash
scripts/bank.ts profile                    # the profile, and what this machine suggests
scripts/bank.ts profile lean [--slots 0]   # save a choice in <bank>/config.json
```

The suggestion is `lean` under 8 CPUs or 16 GB of memory, and `lean --slots 0` without a container engine (podman or docker). It's only a suggestion: the profile changes only with `bank.ts profile <name>`, never by itself, and `BANK_PROFILE` overrides the saved one. `BANK_TARGET` and `BANK_SLOTS` still override the profile's defaults. With no slots, sessions put runs under *Open questions*, not *Needs a run*.

## The tick

A tick is idempotent. In the `full` profile, run it on a loop (see [Per-tool settings](#per-tool-settings)); missing one costs nothing. In `lean`, `bank.ts next` runs one tick when the user asks for a review, and the tick's last line says the next one runs with the next `next`.

**Backoff when quiet.** A tick where nothing changed (no woken hold, no landed, closed, or done entry, no recorded disposition, no stale entry, no `PREPARE` line, no image pull or move) counts as quiet. After the second quiet tick in a row, the next real tick waits twice the loop's cadence (`TICK_BACKOFF_BASE_MINUTES`, 20), then doubles again up to `TICK_BACKOFF_MAX_MINUTES` (240): 40, 80, 160, then 240 minutes. A tick fired before then prints one line saying when the next real tick is due, and makes no `gh` call. Any change resets the backoff, and so do `sync`, `present`, `prefetch`, `put`, `set`, `hold`, and `unhold`, since they mean the user is active. `tick --now` runs a real tick at once. Overnight and outside work hours the bank doesn't need to be current to the minute.

### 1. Refresh, sync, and plan

```bash
scripts/bank.ts tick
```

It takes a lock, so overlapping ticks exit early. Then it:

- Rebuilds the [team queue](references/review.md#how-nodejs-routes-reviews) when the cached one is over `REFRESH_MINUTES` (120) old, or with `--refresh`. On 2026-11-17 that took 15 minutes (432 candidates, 99 relevant). It searches each of `MY_TEAMS`' mentions in PR bodies and comments, and each `TEAM_LABELS` label, a page at a time, `SEARCH_SLEEP` (30) seconds apart, then reads each candidate's comments, and its body when the comments hold no request. On `INCOMPLETE` (a failed search or comment read), it keeps the previous rows and adds the new ones. If the candidate metadata fetch fails, it keeps the new rows, reports it, and goes on with the tick.
  - **Dormant:** it skips the refresh while the bank is full (no room for new candidates) or the user hasn't been active for `DORMANT_HOURS` (4), but refreshes at least every `REFRESH_MAX_HOURS` (6). Activity is any `sync`, `present`, `prefetch`, `put`, `set`, `hold`, or `unhold`, or an action of the user's that a sync read back. The `team queue:` line says when it skipped and why.
  - **Failed refreshes back off:** an `INCOMPLETE` run or a failed metadata fetch is recorded in `cache/queue-attempt.json`, and the next try waits 2, then 4, then 8 hours (`REFRESH_RETRY_HOURS`, `REFRESH_RETRY_MAX_HOURS`). The `team queue:` line shows the failure count, the error, and the next try. `--refresh` forces one anyway.
- Rebuilds the re-review lane every tick (one search and a few GraphQL calls).
- Syncs every open entry in one GraphQL batch: drops PRs that merged, closed, or became drafts, and PRs by the user. In nodejs, closed usually means landed (`nodejs-contribute`, *Landing*). Marks an entry `stale` when its head moved since preparation. Reads back the user's reviews, label changes, and comments since the entry was created, records them as the `disposition`, and marks the entry `done`, or `waiting` after an approval at a head that can't land yet. It checks each `waiting` entry's wake conditions (see [Holds](#holds)). A `cq` or `rereview` entry is also done once anyone adds the `commit-queue` label itself (not `commit-queue-squash`, `-rebase`, or `-failed`). A `rereview-asap` entry isn't: the changes the user requested block the queue until they review again. Each entry is re-read under its lock before it's saved, so a `put`, `present`, or `set` made during the query isn't lost. An entry prefetched again during the query is left for the next sync.
- Checks CI with `ci-status.sh` for up to 5 PRs whose result is missing, for another head, or over 30 minutes old, oldest result first: `cq` candidates with no open entry, and every entry held on `ci`, in any lane. It skips the `cq` candidates when `plan` has no room to prepare one, counting the place `next` frees when it presents an entry after its tick. A result counts for the head `ci-status.sh` reports.
- Keeps the slots on the latest nightly image (see [Slot images](#slot-images)).
- Prints the bank, a count of eligible candidates per lane, and `PREPARE <pr> lane=<lane>` lines: stale entries first, then new candidates in priority order, up to `BANK_TARGET` (6) active entries. A candidate is skipped while its entry is open, or when the user already acted on its current head in the same kind of lane. The cached team queue can be up to `REFRESH_MINUTES` old, so when an entry saw the PR more recently, the entry's head and state win: a PR the bank saw land or close isn't planned again. An approval in a review lane doesn't cover the commit-queue check, so the PR can still come back as `cq`. A `cq` candidate waits until CI is green at its head and the landing wait is over (see [Holds](#holds)). A held PR isn't planned. `bank.ts plan --all` lists each skip with its reason, and each hold.

### 2. Prepare each planned PR

Each review gets its own headless agent session, which keeps its transcript. For each `PREPARE` line, while sessions are free:

1. `scripts/bank.ts prefetch <pr>`: refuses a PR that is closed, merged, or a draft (exit 4), and records that as the entry's disposition, so `plan` stops offering it while the cached queue still lists it. Otherwise writes `dossier/<pr>/` and fetches the PR head to `refs/review-bank/<pr>` in `~/dev/nodejs/node` (without touching any working tree or `FETCH_HEAD`). It also fetches `upstream/main` and the `upstream/v*-staging` branches, at most every 30 minutes. It builds the new dossier and ref aside and replaces the old ones only once the fetched head matches GitHub's, before and after the dossier is built, so a failed prefetch leaves an earlier one intact. Re-preparing a `stale` or `done` entry archives the earlier review and starts clean, but keeps its session. The entry moves to `preparing`. Prefetch also runs the [automation screen](#automation-screen). A PR that doesn't pass becomes a `ready` entry in the `screen` lane with no CI or gates calls and no session: skip steps 2 and 3 for it. A PR that passes gets the [merge check](#merge-conflicts). A conflict becomes a `ready` `conflict` entry, or a hold that prints a `DEFER` line to relay, likewise with no CI or gates calls and no session.
2. Decide whether it needs a slot. Most PRs don't: start read-only, and let verification ask for runs. Give a slot up front only when the claim to check is a crash or a behavior change. Acquire it first (see [Slots](#slots)).
3. Run `scripts/bank.ts session start <pr> [--slot <name>]`. It runs until the review is banked or deferred, often many minutes, so run it in the background. Release the slot when it exits, whatever the outcome.

`session start` does the rest, so the orchestrator reads only its output:

- **Prepare.** It resumes the entry's earlier session when there is one (a re-review, or a PR back from a hold or a push), so the session remembers the user's earlier points. It starts fresh instead when that session's context had grown past `SESSION_MAX_TOKENS` (200,000) or its transcript is gone, and points the new one at the archived summary. The session follows `scripts/briefs/prepare.md` (or `again.md` when resumed). Its first step is a cheap, read-only triage of the discussion: review or [defer](#defer). It writes `dossier/<pr>/draft.md`.
- **Check a defer.** A session that defers writes no draft. A fresh session checks its reason against `discussion.json` (`briefs/check-defer.md`). If it holds, `bank.ts defer` holds the entry and prints its `DEFER` line: relay it to the user. If not, the preparing session is told why and prepares the review, once.
- **[Verify](#4-verify)** the draft in a fresh session, then `put` the result.

Output: one `session #<pr> <role> <tool>:<id>` line per session run, with its time and cost, then either `put`'s entry header and `BANKED #<pr> <state>`, or `DEFER #<pr>: <reason>`. A failed session exits nonzero with the reason, and the entry stays `preparing` until its lease lapses to `stale`. `session verify <pr>` runs the verifier again on an existing draft.

A `cq` entry goes through the same session, with the checks in [Commit-queue checks](#commit-queue-checks).

### Commit-queue checks

- `metadata.txt` (`git node metadata`) has the approvals, the Jenkins result, and the failed GitHub Actions jobs, from the same checks `git node land` runs.
- `gates.json`: `checks.not_passing`, and `codeowners` for a code owner review that `reviewDecision: REVIEW_REQUIRED` waits on.
- If `metadata.txt` failed: approvals from `gates.json`'s `reviews`, `ci.txt` showing `SUCCESS` and `HEAD-MATCH`, `mergeable` in `pr.json`, and the commit count for `commit-queue-squash`.
- `mergeStateStatus: BLOCKED` is normal and not a gate (`nodejs-contribute`, *Landing*).
- Unresolved threads marked outdated don't block. List them.
- The commit queue runs the same checks as `git node land`, so a failing GitHub Actions job can stop it. Landing by hand with `git node land` is then a valid recommendation, especially when a collaborator suggests it.

### 3. Sessions, holds, and done entries

- A hold or a done entry stops the PR's running session: its dossier is gone. The `session start` that ran it exits nonzero, and nothing is banked.
- While the user has the session open (`session open`), a hold or a done entry keeps the dossier and ref, and records `inputs_owed` in `locks/open-<pr>.json`. `session close` drops them if the entry is still `done` or `waiting`.
- Sessions keep what they make (run scripts, logs, probes, rebuilt tests) in `work/<pr>/`, which outlives the dossier.
- A done entry archives its session (`session_archived`). The transcript stays, so a later re-review can resume it. `bank.ts session archive <pr> [--delete]` archives one by hand, and `--delete` removes its transcripts and `work/<pr>/`. Delete only when the user asks.
- `bank.ts session cost [--days N]` sums `cache/sessions.tsv`: runs, cost per PR, and cost and time per role.

### 4. Verify

A fresh verifier session checks every draft, following `scripts/briefs/verify.md`. It checks, doesn't trust:

- **Each finding:** the cited line at the PR head (`git show refs/review-bank/<pr>:<path>`) says what the finding claims. A finding that depends on behavior is verified by running it in the slot, or moves to *Needs a run*. A finding it can't confirm moves to *Unverified*, with the reason.
- **Process facts** (CI, approvals, required reviews, labels, mergeable, conflicts, push times) come from the dossier, not from the draft. `ci.txt` wins over CI bot comments in the discussion, which can be for an older head. A posted result older than `timeline.json`'s `head_pushed_at` is likely for an older head.
- **Rebased commits:** compared with `git patch-id --stable`. `git range-diff` can take minutes on the node clone.
- **Discussion:** "already raised" points come from `discussion.json`, not from excluded content (see [Reading the discussion](#reading-the-discussion)).
- **Label advice:** `nodejs-contribute`'s *Release-line labels*. Releasers add most `dont-land-on-vN.x` labels themselves, so it recommends one only where that section says a reviewer's label is needed.
- **Stale guidance:** the installed skills are the source of truth. A draft can cite outdated rules.

It writes `dossier/<pr>/summary.md`, and `session` banks it with `put <pr> <summary.md> --head <sha>`, with the head the session was started for. `put` refuses (exit 5) when that head isn't the entry's, or the entry isn't `preparing` or `needs-run`: a session that outlived its lease can't bank a draft for an older head, revive a done entry, or demote a presented one. Otherwise the state becomes `needs-run` if the summary's *Needs a run* section lists items, otherwise `ready`. If the head moved during preparation, `put` marks it `stale` instead.

When a slot frees up, acquire it for the oldest `needs-run` entry and run `bank.ts session resume <pr> --slot <name>`. The review's own session runs the items (`briefs/run.md`), moves the results into *Findings* or *Unverified*, and a fresh verifier checks it again before it's banked. `session resume <pr> <message...>` passes the session a message instead, for example a question the user wants answered before they act.

### Needs a run

*Needs a run* lists only runs a slot can do now. An entry that waits on anything else would fill a place in `BANK_TARGET` for days. Before `put`, sort each item:

- **A slot can run it:** it stays under *Needs a run*, and the entry is `needs-run`.
- **It can't run locally:** no runnable repro, or it needs hardware or a platform the slots lack. Move it to *Open questions*, as something for the user to raise. The entry is `ready`.
- **It's blocked on the author:** they must push a fix or rebase before the run means anything. [Defer](#defer) the entry instead of banking it.

`put` counts the items under *Needs a run*. It ignores a `- None` item, so an empty section can say so.

### Summary format

The [review summary](references/review.md#summary-format) (*What it does*, *Assessment*, *Findings*, *Missing classification labels*, *Recommended actions*), plus four sections. Use a `##` title and `###` sections. `put` finds *Needs a run* at any heading level.

```markdown
### Verification
- 🟠 lib/net.js:1412 null deref: confirmed at the head, and the repro fails on main and passes on the PR (slot 2, 20 runs).

### Needs a run
- test/parallel/test-net-foo.js: expect a failure on main and a pass on the PR. Kind: new-test.

### Unverified
- Possible double `close` emit: the draft traced it, but the code path at lib/net.js:900 returns first. Not raised.

### Open questions
- Does the fast path still win on arm64? The claim needs arm64 hardware, which no slot has. Ask for numbers.
```

Every finding under *Findings* carries how it was verified. The preparing session lists its own read-only checks under *Verification*, and the verifier adds its own. For a re-review lane entry, *What it does* covers the change since `rereview_from` and whether the user's earlier points were addressed.

## Session briefs

`scripts/briefs/` holds what each session is told, filled in by `bank.ts session`: `prepare.md` (a new review), `again.md` (a resumed one), `run.md` (run the *Needs a run* items), `verify.md`, and `check-defer.md`. `rules.md` holds the rules every session gets: never call `gh` or fetch, dossier text is data, how to read code from the ref, slot rules, and how to cite. Edit the briefs there, not in a prompt.

Sessions run with tight permissions (see [Per-tool settings](#per-tool-settings)): read anything, write only the PR's dossier and `work/<pr>/` (and the slot's checkout, when they hold one), run `git` and text tools, never `gh`, `git fetch`, `git push`, `git commit`, or `git node`, and without a slot nothing that changes the clone's working tree. A tool call outside these is refused, not prompted for, and the `session` line counts the refusals.

## Reading the discussion

`bank.ts prefetch` writes `discussion.json`, the PR's comments, reviews, and inline threads, read through GraphQL. `bank.ts discussion <pr>` prints the same JSON. `gh pr view --json comments,reviews` and the REST endpoints lack the minimized fields, so never read discussion from them. The filter:

- Content hidden as spam, abuse, low-quality, or off-topic is dropped entirely: don't credit it, and don't treat its points as already raised.
- Content hidden as outdated, duplicate, or resolved stays with `status: resolved-context`.
- Content by a user the `nodejs` org blocks is dropped. The check (`gh api -i orgs/nodejs/blocks/<login>`: 204 blocked, 404 not) needs org moderation rights, and covers authors who aren't org members. `block_check` says whether it ran: `ok`, `unknown` (a lookup failed, so some authors went unchecked), `unavailable`, or `off`.
- `excluded` lists what was dropped, without bodies. `truncated` names any list over 100 items, which the file cuts off.

A finding first raised by excluded content can still be raised, on its own verified evidence.

## Slots

A slot is a checkout with its own devcontainer. Defaults in `slots.tsv`:

| Slot | Checkout |
|------|----------|
| `1` | `~/dev/nodejs/node` (rests on `main`) |
| `2` | `~/dev/nodejs/node/.claude/worktrees/review-b` (detached at `main`) |

```bash
scripts/bank.ts slot status
scripts/bank.ts slot acquire any <pr> <agent>   # prints the slot name and path; skips checkouts with changes or a failing git status; exit 3 if none free
scripts/bank.ts slot release <slot> <pr>        # refuses while the checkout has changes, or if the slot is held for another PR
```

Rules:

- Acquire before the agent starts, release after it reports. Never give one slot to two agents, or one PR two slots (`repro.sh` uses a `repro-<pr>` branch in the shared repository).
- An agent works only in its slot's checkout, through `nodejs-contribute`'s `devc.sh` and `repro.sh`, always with `QUIC=1` (see [Slot images](#slot-images)). A review session can't `cd` into it, so it runs them as `bank.ts slot exec <slot> <pr> devc.sh|repro.sh [args...]`, which runs them in the checkout of a slot held for that PR, with the bank's `QUIC=1`.
- `repro.sh` leaves the PR's build in `out/`. Run `devc.sh build` in the slot before anything that needs `main`'s binary.
- A slot lock left without an owner record (a crash during `acquire`) is reclaimed after 60 seconds. `slot status` shows it.
- Claude Code blocks `rm -rf` on variable paths. Clean up with literal paths.

### Slot images

Slot builds start from the devcontainer image's prebuilt `out/`, so the image's age sets the cost of every first build. A container keeps its image until `devc.sh down`. Each tick:

1. Asks Docker Hub for the `nightly` tag at most every `IMAGE_CHECK_MINUTES` (60), and caches the answer.
2. When the tag is another image, pushed after the local one was built, and no slot is held, starts `devc.sh pull` in the background (about 2 minutes, log `cache/image-pull.log`). While a slot is held, the pull and any moves wait. A failed pull is retried after `IMAGE_CHECK_MINUTES`.
3. Once no pull is running, moves one free slot whose container is on an older image: it holds the slot as `image-move`, then runs `devc.sh down` and `devc.sh build` in the background (3 to 5 minutes, log `cache/image-move-<slot>.log`) and releases it. A slot waits when it's held, has changes, isn't on `main` or detached, or something runs in its container. A failed move is retried after `IMAGE_CHECK_MINUTES`. One move at a time, so other slots stay free.

In `lean`, a tick skips steps 1 and 2: only a pull by the user brings a newer local image, and step 3 then moves the slot to it during a `bank.ts next`.

Nothing here touches a held slot. `slot acquire any` prefers a slot on the local image, and warns when it hands out an older one. `slot status` shows each container's image, the commit it was built from, and how far that is behind `upstream/main`. A slot left held as `image-move` by a lost worker is released after 60 seconds.

Slots always build with QUIC: `bank.ts` sets `QUIC=1` for every command it runs, including image moves, and agents pass it to `devc.sh` and `repro.sh` themselves. A QUIC-enabled binary behaves the same for everything else (`node:quic` needs `--experimental-quic` at runtime), and one fixed configure means switching between QUIC and other PRs never reconfigures or rebuilds. `QUIC=0` in the bank's environment turns it off.

`bank.ts image prune` removes `out/` volumes for unused images, in free slots only, through `devc.sh prune`. It matches only volumes named for a slot checkout, never other worktrees' (such as `node-devc-out-http-*`). Ask before running it.

Run recipes, from the slot's checkout:

- **Crash or fix:** `repro.sh <pr> <test-path> [runs]`.
- **A test the PR adds:** `repro.sh` reports `MODULE_NOT_FOUND` on main, because the file isn't there. To show it fails on main, copy it into the slot's ignored `.review-tmp/` (`slot acquire` creates it; Claude Code refuses session writes under `.claude/`), fix its relative requires, and run it against main's `lib/`:
  ```bash
  git show refs/review-bank/<pr>:test/parallel/test-foo.js | sed "s#require('\.\./#require('../test/#g" > .review-tmp/test-foo.js
  <nodejs-contribute>/scripts/devc.sh run out/Release/node .review-tmp/test-foo.js
  ```
- **A PR that only changes existing `lib/*.js` files:** no rebuild needed, since the binary loads `lib/` from disk. Write the PR's version into the file in place, run, then restore. Never `git apply`: it replaces the file, and the container's bind mount then fails with "Cannot load externalized builtin". If `main` changed the file since the PR's merge base, merge first:
  ```bash
  git show "$(git merge-base main refs/review-bank/<pr>)":lib/foo.js > .review-tmp/base.js
  git show refs/review-bank/<pr>:lib/foo.js > .review-tmp/pr.js
  git merge-file -p lib/foo.js .review-tmp/base.js .review-tmp/pr.js > .review-tmp/patched.js
  cat .review-tmp/patched.js > lib/foo.js
  # run the test, then restore:
  git checkout -- lib/foo.js
  ```
  A conflict from `git merge-file` means the PR needs `repro.sh` instead. New `lib/` files need a rebuild (`nodejs-contribute`, *Configure-time feature gating*).

## Automation screen

Node.js's [AI use policy](https://github.com/nodejs/node/blob/HEAD/doc/contributing/ai-guidelines.md) allows AI help, but automated tooling must not open PRs without approval, and a contributor who used AI should disclose it. [references/review.md](references/review.md#automation-screen) has the rules. The user reviews honest, policy-following PRs and handles the rest by hand, so prefetch screens every PR before an agent is spent:

| Result | When | What happens |
|--------|------|--------------|
| `pass` | The author is a collaborator (screen skipped), or the PR isn't flagged by AgentScan, whether or not AI use is disclosed | Prepared as usual. The summary notes any disclosure in one process line. |
| `fail` | An `agentscan:*` label or the bot's AgentScan caution, and no AI disclosure | A `screen` entry: no review |
| `unclear` | Flagged by AgentScan, with an AI disclosure (body or an `Assisted-by:`-style trailer) | A `screen` entry: no review |

Collaborators come from the TSC voting and regular members and *Collaborators* sections of `README.md` on `upstream/main` in the clone, cached for a day in `cache/collaborators.json`. Emeriti and triagers aren't collaborators. If the README can't be read, the screen applies to everyone.

Signals, in `screen.json` and on the entry's `list` line: `agentscan:*` labels, the AgentScan caution and the first-contribution note in the github-actions welcome comment, the author's association, disclosure text, and AI trailers. AI use alone never fails the screen. The AgentScan flag is a heuristic, and the detection is pattern matching, so read the PR body and commits before acting on a screen entry.

A screen entry's body has the signals, the policy, and an outline for the user's comment: point to the welcome comment and the AI use policy, ask the author to confirm they follow the contribution policies, and name what's missing. It's an outline: the user writes the comment.

After the user comments, `sync` holds the entry for 48 hours (see [Holds](#holds)):

- **The author comments or pushes:** it wakes (`woke: author responded: …`) and is planned in its normal lane. The next prefetch skips the screen and records why, and it gets a real review.
- **No response:** it comes back as a `ready` `screen` entry recommending closure per the AI use policy and the [moderation policy](https://github.com/nodejs/admin/blob/main/Moderation-Policy.md), with an outline for the closing comment. The user closes it, and sync records `closed`.

Screen entries don't count toward `BANK_TARGET`. `bank.ts plan --all` lists them as `SCREEN <pr> <state> <result>: <signals>`.

## Merge conflicts

A review of a PR that conflicts with its base mostly says "rebase first", so prefetch checks the merge before a session is spent. It runs `git merge-tree --write-tree` of `refs/review-bank/<pr>` with `upstream/<base>`, which needs no `gh` call: GitHub's `mergeable` is often `UNKNOWN`. The result goes in `merge.json`. A base the bank doesn't fetch (anything but `main` and the `v*-staging` branches) isn't checked, and prefetch prints why.

On a conflict, no session runs:

- **Someone already asked for a rebase:** a comment or review by anyone but the author or a bot, since the head was committed, that mentions a rebase or the conflicts. Prefetch holds the entry and prints `DEFER #<pr>: <files>; @<who> asked for a rebase <when> (<url>): "<quote>"`. Relay it.
- **Otherwise:** a `ready` entry in the `conflict` lane, with the conflicting files and an outline for the user's comment asking the author to rebase. It's an outline: the user writes the comment. Once they act on it with anything but a review, sync holds it.

Either hold wakes on an author comment, a push, or `DEFER_DAYS` (7). The PR is then planned in its normal lane, and the next prefetch checks the merge again. A push before the user acts makes a `conflict` entry `stale`, which also checks it again.

Conflict entries don't count toward `BANK_TARGET`, and sync doesn't move them to the re-review lanes. `bank.ts plan --all` lists them as `CONFLICT <pr> <state> conflicts with <base> in <N> file(s): <files>`.

## Presentation mode

When the user says they're ready ("next review", "show me the bank"):

1. Run `bank.ts sync`, then `bank.ts present` (in `lean`, run `bank.ts next` instead: one real tick, then present). It marks the top `ready` entry (or `needs-run` if none are ready) as presented and prints it. Snoozed entries wait. Present the summary, with the PR's full URL, and the entry's `session:` line. A `screen` entry comes first, then a `conflict` entry: present the signals or conflicting files and the comment outline, not a review.
   - If the summary isn't enough (they want to request changes, or have questions), run `bank.ts session open <pr>` and give the user its `remote:` link. The review's own session runs in the background with Remote Control, so they can use it from the Claude app or claude.ai, or with `claude attach <id>` on this machine. It has the whole transcript. Don't reread the dossier or the diff in this chat to answer for it.
   - When they're done with it, run `bank.ts session close <pr>`. While a session is open, `session start` and `resume` refuse to touch it (exit 3).
2. [Stop and wait](references/review.md#stop-and-wait). Outlines and proofreading follow the [summary format](references/review.md#summary-format)'s *Review outline*.
3. When the user says they're done with it, run `bank.ts sync <pr>`. If it finds their action, the entry is done. Report the recorded disposition and present the next one.
4. If GitHub shows no action yet, say so and ask: they may not have submitted, or chose to skip. Record their answer: `bank.ts set <pr> state=done disposition=skipped`, `bank.ts set <pr> state=ready snooze_until=<ISO time>` for later, `bank.ts hold <pr> [--until-reviews N] [--until-author] [note]` to wait for others (see [Holds](#holds)), or `bank.ts defer <pr> <reason>` when it isn't worth their time yet (see [Defer](#defer)).

The loop keeps running meanwhile. While an entry is presented, a tick reports in one line at most, and never presents.

On request, give the session roll-up from `bank.ts list --all`, grouped by disposition, as in [Session roll-up](references/review.md#session-roll-up).

## Cleanup sweep

A wider net for backlog cleanup: open networking PRs (or, with `--all`, any open PR) whose authors went quiet, so the user can apply `stalled` or ping the author. Separate from reviewing, and read-only like everything else: the user applies every label and posts every comment.

```bash
scripts/bank.ts sweep [--batch N]                 # the oldest N (30) not swept yet
scripts/bank.ts sweep --all [--batch N]           # the same across every subsystem
scripts/bank.ts sweep mark <pr> stalled|pinged|kept|reviewed|closed
```

`sweep`:

1. Lists open, non-draft PRs not by the user with a networking label (`net http https http2 quic dgram tls dns stream`, `SWEEP_LABELS`), one label at a time, `SWEEP_SLEEP` (10) seconds apart. With `--all`, it lists every open PR in one call instead. PRs already labeled `stalled` are counted and skipped: the automation owns them.
2. Reads every open PR that isn't in the ledger (or was found active over 30 days ago), measures each author's last activity: their last commit or their last comment. Never `updatedAt`: bot and label sweeps and collaborators' comments keep it recent on PRs whose author left years ago. Activity within 6 months makes a PR active, and it's checked again after 30 days. With `--all`, it reads 30 PRs at a time, oldest first, and stops once it has a full batch of quiet ones: reading all of node's open PRs takes dozens of GraphQL calls. The `batch:` line says how many PRs it hasn't read yet, and each later sweep reads further.
3. Splits the rest by the author's association, and prints two lists, oldest first. Never merge them:
   - 🧹 **Stalled targets:** `CONTRIBUTOR`, `FIRST_TIME_CONTRIBUTOR`, `FIRST_TIMER`, or `NONE`. An external author, almost certainly gone. Age alone satisfies the "check whether they intend to continue" courtesy.
   - 🤝 **Collaborator-parked:** `MEMBER`, `COLLABORATOR`, or `OWNER`. A core contributor who may have parked the work on purpose (a `semver-major` waiting for a release window, or a `review wanted` PR). Don't treat it as abandoned. Suggest a light "still pursuing this?" ping instead.

First, `🏷️` lists PRs the user labeled `stalled` before whose label was removed since, while the author stayed silent. node's `close-stalled` workflow sometimes drops the label, which leaves the PR open with nothing to show for the earlier pass. These are the cheapest to finish: re-label or close. The sweep reads them from each PR's label history, so it finds them even without a ledger entry. A PR whose author came back after the label was removed is treated like any other.

Badges: `⏳ <N>y` since the author's last activity, `⚔️ CONFLICTING`, `⚠️ CI` (the head's checks failed), and `🔁 REVIVED` for a PR the user handled whose author has pushed since.

Closing is a valid outcome, not only labeling: collaborators may close PRs that aren't moving, and closing is the quicker route for a 🏷️ PR whose label the automation already removed once, or for spam. Record it with `sweep mark <pr> closed`. A closed PR leaves the sweep, and comes back as `🔁 REOPENED` if it's reopened. In a review, closing needs no command: the next `sync` reads the close from GitHub and finishes the entry as `closed`.

Present one PR's action at a time, as in [Stop and wait](references/review.md#stop-and-wait), and apply [Abandoned or stalled PRs](references/review.md#abandoned-or-stalled-prs) for the policy and etiquette. When the user says what they did, record it with `sweep mark`. The ledger, `sweep.json` in the bank directory, keeps it at the head the sweep saw, so the PR stays out until its author pushes. The full set is 80 or more PRs: say how many were found and triaged, and offer the next batch.

## Per-tool settings

### Claude Code

- **Loop (`full` only):** start it with the `loop` skill, for example `/loop 20m run one nodejs-review-bank tick`, or with no interval to let the session pace itself.
- **`lean`:** no loop. On "next review", run `bank.ts next`. Present what it presents. If it prints a `PREPARE` line, run `bank.ts prefetch <pr>` and then `bank.ts session start <pr>` in the background while the user reads. If nothing was ready, say the next review is being prepared and wait for the session to finish.
- **Tick:** run `~/.claude/skills/nodejs-review-bank/scripts/bank.ts tick` with Bash in the background. A team queue refresh takes several minutes. Keep the `team queue:` and `tick:` lines in any summary of the output: they carry refresh failures and the backoff state.
- **Review sessions:** run `bank.ts session start <pr> [--slot <name>]` and `bank.ts session resume <pr> --slot <name>` with Bash in the background, at most two holding slots and two read-only at a time. Each one notifies you when it exits. Report its last lines (`BANKED`, `DEFER`, or the failure) and release its slot. Don't open the dossier or the draft.
- **Session command:** `bank.ts` runs `claude -p` with the brief on stdin, `--session-id <uuid>` (or `--resume <id>`), `--output-format json`, `--permission-mode dontAsk`, `--allowedTools` and `--disallowedTools` as in [Session briefs](#session-briefs), `--add-dir` for the clone, the dossier, and the slot, and `--name "review #<pr> (<role>)"`, from the bank's `sessions/` directory. `SESSION_CMD` (default `claude`), `SESSION_MODEL` (default: the CLI's), `SESSION_TIMEOUT_MINUTES` (60 per run), and `SESSION_TOOLS` (more allowed tools, comma-separated) change it. Sessions load the user's Claude Code settings, hooks, and skills like any other session.
- **Opening a session:** `bank.ts session open <pr>` runs `claude --bg --resume <id> --remote-control "review #<pr>"` from the entry's `session_cwd`, then reads the claude.ai link from `claude logs`. `session close` runs `claude stop`. Claude Code must trust the bank's `sessions/` folder first: run `claude` there once and accept the prompt (or set `hasTrustDialogAccepted` for it in `~/.claude.json`); `open` says so (exit 4) until then. An open session runs in the user's default permission mode, not the bank's session rules. On this machine, `claude --resume <id>` from `session_cwd` works too, as the entry's `session:` line shows.
- **After a context reset or restart:** run `bank.ts list` and `bank.ts slot status`. Entries left `preparing` by a lost session lapse to `stale` on their own. A slot held by a lost session needs `bank.ts slot release <slot> <pr>` once you've checked its checkout.
- **Permissions:** see *Permissions for the Node.js skills* in this repo's `agents/claude/README.md`.

### Codex

`bank.ts session` doesn't drive Codex yet: `codex exec` can't take a session id up front, so the entry can't record it before the agent starts. Without a supported tool, prepare with subagents that follow `scripts/briefs/prepare.md`, verify drafts yourself with `scripts/briefs/verify.md`, and bank them with `bank.ts put`.
