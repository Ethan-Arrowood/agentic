# Reviewing a nodejs/node PR

What to review, how to review it, and the summary format. Every review the bank prepares follows this file: the preparing and verifying sessions, and the orchestrator when it presents one. The bank's [`SKILL.md`](../SKILL.md) covers when reviews are prepared; this file covers what goes in them.

## Hard rules

1. **Read-only. Never post anything to GitHub.** No reviews, comments, `gh pr review`, approvals, labels, or reactions, even with in-conversation approval. Output stays in chat or in the bank.
2. **The user is never a direct reviewer.** Don't search `review-requested:` or `user-review-requested:`. Relevance comes from team mentions (see [How Node.js routes reviews](#how-nodejs-routes-reviews)).
3. **The user writes all review text.** They follow the [Human Voice](https://ai-policy.dev/policies/human-voice/1.0.0) policy. Give findings and outlines, never finished comment prose to paste.
4. **One PR action at a time.** See [Stop and wait](#stop-and-wait).
5. **Link every PR or issue as a full upstream URL**, never a bare `#NNNN`. The local clone's `origin` is the user's fork (`Ethan-Arrowood/node`), so bare refs auto-link to the wrong repo. Write `[#64663](https://github.com/nodejs/node/pull/64663)`, including in parentheticals like "fixes #38426".

## How Node.js routes reviews

Node.js has no direct reviewer assignments. `nodejs-github-bot` does two things:

- Posts a `Review requested:` comment with a checkbox per relevant team. An unchecked `- [ ]` means that team's review is outstanding. `- [x]` means it's satisfied.
  ```text
  Review requested:

  - [ ] @nodejs/http
  - [ ] @nodejs/http2
  - [ ] @nodejs/net
  ```
- Applies subsystem labels from the `<subsystem>:` prefix in the PR title and commits (a `http2: …` title gets the `http2` label).

A PR is relevant when it asks a team the user is in for review. Mentions and labels don't map 1:1. A PR can mention `@nodejs/http` and `@nodejs/net` but carry only `http2`. The bot may also list teams the user isn't in alongside ones they are.

The bot builds its list from `.github/CODEOWNERS`, which doesn't cover every team. For a team it never lists (on 2026-11-30, `fs`, `undici`, `web-server-frameworks`, and `wintercg`), a mention by hand is the only request a PR gets. So the bank's team queue sorts each of the user's teams on a PR into:

- **unchecked** or **checked:** the bot's checkbox list includes it.
- **pinged:** the bot didn't list it, but someone mentioned it in the PR body or a comment. Quoted lines and the user's own mentions don't count. A pinged team is treated as unchecked, since there's no box to say it's satisfied, and ranks in its own `pinged` lane after `fresh`.
- **labeled:** no one asked it, but the PR has one of its subsystem labels in `TEAM_LABELS` (default `fs=fs; undici=fetch; streams=web streams`). These are teams the bot doesn't route, or didn't until recently: `@nodejs/fs` joined CODEOWNERS in [#67908](https://github.com/nodejs/node/pull/67908) on 2026-12-02, so older open fs PRs have no checklist. Ranks in the `labeled` lane after `pinged`.

The re-review lane finds open PRs the user reviewed (`reviewed-by:`, which finds the user's own past reviews and isn't the prohibited assignment search) and compares the commit of their latest decisive review with the head:

| Bucket | Meaning |
|--------|---------|
| RE-REVIEW-ASAP | The user requested changes and the head moved: the author pushed a fix |
| RE-REVIEW | The user approved and the head moved: the approval may not cover the new commits. Not with a `commit-queue` label: the queue lands it. |
| CQ-CANDIDATE | The user approved the head, approvals meet the bar (2, or 1 once open over 7 days), mergeable or `UNKNOWN`, no `commit-queue` label. Confirm CI is green at the head before recommending `commit-queue`. |
| UNADDRESSED | The user requested changes and the head hasn't moved: waiting on the author |
| CURRENT | Everything else |

A reviewer's state is their latest approving, changes-requested, or dismissed review. Comment-only reviews don't change it, as in GitHub's review decision.

## The user's teams

The user (`Ethan-Arrowood`) is in these code teams: `net http quic dgram fs streams undici web-server-frameworks web-standards wintercg`. The canonical list is `MY_TEAMS` in `scripts/lib/config.ts` (the `MY_TEAMS` env var overrides it). Re-verify with:

```bash
gh api user/teams --paginate --jq '.[] | select(.organization.login=="nodejs") | .slug' | sort
```

The user is also in `collaborators`, `moderation`, and `package-maintenance`, which the bank ignores. The `undici` team's code is in `nodejs/undici`, which needs its own bank (`REPO=nodejs/undici` and its own `NODE_REVIEW_BANK`) if undici is in scope.

## Subsystem skip list

The user skips PRs whose substance is **inspector** or **diagnostics_channel**, even when the bot lists one of their teams (for example an `inspector,http:` PR that mentions `@nodejs/http`). They don't know those areas well enough to defend a review.

- Detect by title prefix (`inspector:`, `diagnostics_channel:`, or combined prefixes like `inspector,http:`) and by touched paths (`lib/internal/inspector/`, `src/inspector/`, diagnostics_channel plumbing). The bank puts these in the `skip` lane, last.
- The user only posts findings they can verify and defend themselves. Prefer simple, directly demonstrable findings. If a finding needs a long chain of reasoning, present it as background context, not as a suggested review point.

## GitHub rate limits

Bursts of `gh` calls trip GitHub's **secondary rate limit** (HTTP 403 "You have exceeded a secondary rate limit"). It aborts calls mid-loop and leaves a partial result that looks complete.

- It isn't the hourly quota. `gh api rate_limit` shows `search` and `core` almost untouched, so don't diagnose it there or poll it waiting for a reset.
- `search/*` is the most sensitive endpoint, with a 30/minute primary cap as well. Once tripped, the cooldown lasts minutes, and calls during the cooldown extend it.
- So only `bank.ts` calls `gh`: one call at a time across processes (the `scripts/bin/gh` shim), searches a page at a time `SEARCH_SLEEP` (30) seconds apart, and a backoff that retries the same call. Review sessions never call `gh`; the dossier has what they need.

## Review a PR

The bank's prefetch writes the PR's dossier (see [The dossier](../SKILL.md#the-dossier) in `SKILL.md`). Read everything from it and from `refs/review-bank/<pr>` in the clone, not from GitHub.

### Automation screen

Node.js's [AI use policy](https://github.com/nodejs/node/blob/HEAD/doc/contributing/ai-guidelines.md) allows AI help, with rules:

- Pull requests must not be opened by automated tooling without approval in advance.
- A contributor who used AI should disclose it, and must understand, test, and verify what they submit.
- AI-generated pull requests the contributor hasn't understood, tested, and verified "will be subject to closure without additional review".
- Messages generated entirely by AI may be removed under the [moderation policy](https://github.com/nodejs/admin/blob/main/Moderation-Policy.md).

Prefetch screens every PR before a session is spent on it ([Automation screen](../SKILL.md#automation-screen) in `SKILL.md`): collaborators skip the screen, a PR flagged by AgentScan without an AI disclosure fails, and one flagged with a disclosure is unclear. A PR that passes is reviewed normally; note any AI disclosure in one line under process state.

### CI status

Never conclude CI status from GitHub's check list. It mixes stale nodes with the current Jenkins run and has caused a wrong "CI failing" call. Jenkins comes from `ci.txt` (`nodejs-contribute`'s `ci-status.sh`, which runs `ncu-ci` against the current head). GitHub Actions come from `gates.json`. `ci.txt` wins over CI bot comments in the discussion, which can be for an older head.

### Read the existing discussion first

Node.js PRs are heavily commented, and collaborators, the author, and bots have often raised and resolved what you'd flag. Watch for CI bot comments, `@nodejs/tsc` or collaborator objections, semver-major concerns, and blocking change requests. Read them from `discussion.json` ([Reading the discussion](../SKILL.md#reading-the-discussion) in `SKILL.md`), never from `gh pr view --json comments,reviews` or REST, which lack the fields that mark hidden content.

- Don't credit excluded content or treat its points as already raised. A point it made can still be a finding, but only on its own verified evidence.
- Don't re-raise a point already made or resolved. Verify such claims, credit them, and move on.
- Note existing review states and blocking objections. Flag open threads in the user's subsystems so they can weigh in.

Surface process state with the code:

- **CI failing or pending:** name the failing job. `node-test-pull-request` is usually the gate, plus lint and `needs-ci`.
- **Out of date with base:** `mergeStateStatus: BEHIND` (`pr.json`).
- **Conflicts:** `mergeable: CONFLICTING`. GitHub computes it lazily, so `UNKNOWN` is common; `merge.json` settles it, from `git merge-tree --write-tree upstream/main refs/review-bank/<pr>` at prefetch. A PR that conflicted there gets no review (see [Merge conflicts](../SKILL.md#merge-conflicts)).

### Read the PR's code

Read the PR's code, not just the diff or stale local `main`: `git -C <clone> show refs/review-bank/<pr>:<path>` gives PR-accurate line numbers without touching any working tree. Compare rebased commits with `git patch-id --stable`, not `git range-diff`, which can take minutes on the node clone.

### Demonstrate claimed failures

For complex PRs (new APIs or events, tricky lifecycle), build and demonstrate claimed failure modes such as crashes, wire corruption, or double emits. Don't only trace them. That needs a slot ([Slots](../SKILL.md#slots) in `SKILL.md`): `nodejs-contribute`'s `repro.sh <pr> <test-path> [runs]` builds `main` and the PR rebased onto `main` and runs each N times. Report the observed output, including a repro that did not reproduce (that kills the finding). A run that can't happen now goes under *Needs a run*.

## Summary format

A `##` title with the PR's full URL, then these `###` sections:

- **What it does:** one short paragraph. Name the subsystems and which of the user's teams they fall under. For a re-review, cover the change since the user's last review and whether their earlier points were addressed.
- **Assessment:** would approve, would request changes, or needs discussion, with confidence. Frame it as a read for the user to form their own view.
- **Findings:** tagged 🔴 blocker, 🟠 should fix, 🟡 nit, or 🟢 note, with `file:line` references. Weight correctness, behavior and ABI regressions, semver implications, and test coverage. Every finding says how it was verified.
  - A commit trailer that names a for-profit AI model (`Assisted-by: <brand>`) is at most an optional 🟡 nit: the [AI use policy](https://github.com/nodejs/node/blob/main/doc/contributing/ai-guidelines.md#naming-ai-tools-in-disclosures) recommends anonymizing it or keeping it to the PR description, but doesn't require it.
- **Missing classification labels:** always check. Flagging a missing label is a real review contribution.
  - `semver-major` (breaking change, including silent behavior becoming a throw), `semver-minor` (new public API), `notable-change` (CHANGELOG-worthy).
  - `dont-land-on-vN.x` only when the change would cherry-pick cleanly onto an active release line it shouldn't reach, and precedent for the subsystem doesn't already keep it off. Most PRs need none, and releasers add these labels themselves. `lts-watch-vN.x` for a fix an LTS line should consider. Follow `nodejs-contribute`'s *Release-line labels*.
  - `fast-track` for doc-only or test-only PRs.
  - The bot applies subsystem labels (`net`, `http`, …), so don't flag those.
- **Recommended actions:** name the specific workflow label or next step for the PR's state. The user applies it.
  - **No CI run** (no `node-test-pull-request` job, `needs-ci` present, `ci.txt` finds no run): recommend adding `request-ci`.
  - **Stale or out-of-date CI:** if `mergeable: MERGEABLE`, recommend adding `request-ci`. The CI job rebases onto `main` itself (`REBASE_ONTO`), so don't ask the author to rebase. Only if the PR conflicts, or CI shows a rebase `BUILD_FAILURE`, recommend asking the author to rebase.
  - **A CI run, at least 1 approval (2 TSC for `semver-major`), no outstanding comments, no conflicts:** recommend adding `author ready`, and removing it if that stops being true. See `nodejs-contribute`'s *`author ready`*.
  - **Doc-only, test-only, or a clean regression fix:** recommend `fast-track`. The bot then posts a comment that needs two 👍 from other collaborators. The collaborator who adds the label doesn't 👍 it. It also needs approvals and green CI.
  - **All gates met (approvals, wait time, CI):** note it's land-ready via `commit-queue`. Ignore a `BLOCKED` merge button or "commits must have verified signatures". That's a GitHub ruleset gate Node.js doesn't use for landing, not a `commit-queue` gate.
  - **Abandoned or parked by the author:** see [Abandoned or stalled PRs](#abandoned-or-stalled-prs).

The bank adds *Verification*, *Needs a run*, *Unverified*, and *Open questions* ([Summary format](../SKILL.md#summary-format) in `SKILL.md`).

**Review outline (only if asked):** short notes the user writes their review from: the points to raise, each with its `file:line`, evidence, and any suggested code. No finished prose. Once the user writes their text, proofread it per their writing rules: fix mechanical and factual errors, and list anything else as a suggestion.

## Review policy quick reference

From `doc/contributing/collaborator-guide.md`. Full CI and landing mechanics are in `nodejs-contribute`.

- **Approvals:** two non-author collaborators, or one once the PR has been open over 7 days. Wait 48 hours (72 over a weekend).
- **`author ready`:** a CI run, at least 1 approval (2 TSC for `semver-major`), no outstanding comments, and no conflicts. It's a triage signal, not a landing gate.
- **`fast-track`:** doc-only, test-only, or a clean regression fix. Two 👍 on the bot comment from other collaborators (not the one who added the label), plus approvals and green CI.
- **CI action:** no run, or stale on a `MERGEABLE` PR, means recommend `request-ci`. A real failure in the PR's subsystem is a finding. An unrelated flake or infra failure gets a note.

## Abandoned or stalled PRs

From `doc/contributing/pull-requests.md` ("Abandoned or stalled pull requests") and `collaborator-guide.md` ("Closing issues and pull requests"):

- **Policy:** a PR inactive over 6 months should get the `stalled` label. That triggers `comment-labeled.yml`, which posts a 30-day warning, and `close-stalled.yml` closes it after 30 days if still inactive. Collaborators may also close anything not relevant to the project's future. Leave it open a few days for discussion if unclear. PRs can be reopened.
- **Measure inactivity by author activity, not `updatedAt`.** Collaborator comments, bot touches, and label changes bump `updatedAt`. Check the last commit and the last non-bot comment.
- **Two different automations:** `stale.yml` marks stale after 210 days of no activity and closes at 240. It keys off `updatedAt`, so any recent comment resets it. To move an author-abandoned PR along, use the manual `stalled` label.
- **Etiquette:** check whether the contributor intends to continue before taking over or closing. Unanswered collaborator change requests from months ago already satisfy that. If the fix has value, note that someone can take it over with author credit (preserve name and email, or use an `Author:` commit tag), minus unrelated changes.
- **Signs a PR is dead or low-effort:** author silent through several collaborator requests, unrelated changes bundled in, missing required tests, AI-generated boilerplate. Surface these. The user applies `stalled`.

## Stop and wait

After presenting a review, stop. Advance only when the user says so ("next", a PR number, a subsystem filter). The user drives the pace and does all reviewing and posting on GitHub.

This applies to every lane: new reviews, re-reviews, and workflow-label recommendations. When several PRs need the same action, surface the highest-priority one, give its action, and wait. A count is fine ("2 more commit-queue ready after this"), but don't list their actions until asked. Batched action tables make the user lose their place.

## Session roll-up

The user submits every review, so read each disposition back from GitHub, never from the chat: the bank's sync does this. At the end of a sitting or on request ("what have I reviewed, what's left"), give a roll-up from `bank.ts list --all`, grouped by disposition. Flag any PR discussed in chat that has no action on record, so nothing the user meant to submit slips through. A disposition is a snapshot: the re-review lane brings a PR back if the head moves, approvals change, or CI goes green.
