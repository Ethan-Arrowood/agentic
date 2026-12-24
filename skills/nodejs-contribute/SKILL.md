---
name: nodejs-contribute
description: Build, test, commit, and land your own changes in a local nodejs/node clone — builds and tests in the official nightly devcontainer (local ccache build as fallback), running tests (including node-api addon tests), DCO-signed commits, and driving a PR through CI to landing. Use when working on or finishing a nodejs/node PR or fix (building, testing, committing, pushing, or landing), NOT when reviewing others' PRs.
metadata:
  author: Ethan Arrowood
  tags: nodejs, github, contributing, build, testing, git, pull-requests
  version: 1.0.0
allowed-tools:
  - Bash
  - Read
  - Grep
  - Glob
  - Edit
  - Write
  - WebFetch
---

# Contributing to nodejs/node

Operational handbook for making changes to a local `nodejs/node` clone. This **distills** `BUILDING.md` and `doc/contributing/*` and captures the hard-won gotchas — always defer to those docs when they disagree; they're authoritative and they drift.

For **reviewing/triaging other people's** PRs (read-only), use the `nodejs-review-bank` skill instead. This skill is for **your own** changes (or a takeover you're finishing).

## Repo baseline (always true for this clone)

- Clone lives at `~/dev/nodejs/node`. Remotes: **`origin` = the user's fork** (`Ethan-Arrowood/node`), **`upstream` = `nodejs/node`**. PR refs live on `upstream`.
- Resting state is latest `main`: `git fetch upstream main && git checkout main && git pull --ff-only upstream main`. Reconfigure + rebuild after any pull that brings commits (see Building).
- ⚠️ **Fix branch tracking immediately after creating a work branch.** `git worktree add … -b <branch> upstream/main` sets the new branch to track **`upstream/main`**, not the fork. That is actively dangerous: any `git pull`, or VS Code's *Sync Changes* button, then merges `nodejs/node` main **into the PR branch**, producing a merge commit that nodejs rejects — and `git status` reports nonsense like *"Your branch and 'upstream/main' have diverged, and have 2 and 8 different commits"* (2 = your commits, 8 = upstream's since your base). After the first push, always:
  ```bash
  git push -u origin <branch>          # or, if already pushed:
  git branch --set-upstream-to=origin/<branch> <branch>
  ```
  Check with `git rev-parse --abbrev-ref <branch>@{upstream}` — it must print `origin/<branch>`. Only `main` should track `upstream/main`.
- **Keep `origin/main` current.** A stale fork main (it drifted 2281 commits once) is what makes GitHub's "Update branch" button offer bogus conflicts and tempt a merge commit. `git push origin main` whenever main is fast-forwarded.
- **Don't chase the tip when rebasing.** nodejs/node lands ~1 commit per 30 min, so any base is hours-old immediately; that is fine. Jenkins `node-test-pull-request` rebases onto current `origin/main` itself (`REBASE_ONTO`) before building. Rebase when the PR is genuinely `CONFLICTING`/far behind, not to match `upstream/main` exactly. Verify with `git merge-tree --write-tree upstream/main HEAD` rather than by comparing SHAs.
- **Commit trailers: `Assisted-by`, then the DCO `Signed-off-by`.** Every commit ends with:
  ```
  Assisted-by: <model> <model email>
  Signed-off-by: Ethan Arrowood <ethan@arrowood.dev>
  ```
  `<model>` and `<model email>` come from the Git rules' Per-tool settings for the running tool (for example, `Assisted-by: Claude Opus 5.5 <noreply@anthropic.com>`). nodejs requires the DCO sign-off. The `Assisted-by` trailer is in addition to it. Name the model: the AI use policy (`doc/contributing/ai-guidelines.md`, *Naming AI tools in disclosures*) recommends anonymizing it, but collaborators broadly keep the name for the record. Also disclose AI use in the PR description (the posting footer, plus how the change was verified).
- **Don't keep workflow notes in an untracked agent instruction file in the clone.** It won't travel across machines. This skill is the portable source of truth.

## One-time setup (per machine)

- **Container engine:** Podman (preferred) or Docker, with a VM large enough to compile (6 CPUs and 12 GiB works).
- **Devcontainer image:** `scripts/devc.sh pull` (about 10 GB, so ask first).
- **`@node-core/utils`** (`ncu-ci` + `git-node`) and `gh` on the host, for CI status and landing. Check with `scripts/ci-status.sh --check`. It finds `ncu-ci` on `PATH`, in the shared npm prefix (`~/.npm-global/bin`), or under fnm's default Node. It checks for ncu's config where ncu reads it: `$XDG_CONFIG_HOME/ncurc` when that's set, otherwise `~/.ncurc`.
  - If `ncu-ci` is missing, offer to install it, and run the install once the user agrees. With my dotfiles installed, that's `dotfiles install` (its mac-langs `Npmfile` lists `@node-core/utils`). Otherwise: `fnm exec --using=default -- npm install --global @node-core/utils`.
  - If the config is missing, the user sets it up: `dotfiles ncu` with my dotfiles (it opens the GitHub and Jenkins token pages and reads the tokens at a hidden prompt), otherwise `ncu-config set username <login>` and `ncu-config set token <token>`. Never handle the tokens yourself.

Only for the [local fallback build](#local-build-fallback-scriptsbuild-nodesh):

- **ccache** — the review/dev loop rebuilds C++ and switches branches constantly; ~2,000 of Node's ~3,300 targets are V8/deps identical across branches. Check `which ccache`; if missing (macOS): `brew install ccache`, add `export CC="ccache cc"` / `export CXX="ccache c++"` to `~/.zshrc`, and `ccache -M 25G` (V8 objects are large; the 5GB default thrashes). Linux: `apt install ccache mold` + `CC="ccache gcc"`/`CXX="ccache g++"`/`LDFLAGS="-fuse-ld=mold"`.
  - ⚠️ **gyp bakes the compiler command into the ninja graph at `./configure` time** — `CC`/`CXX` must be set *before* configure, and agent shells may not source `~/.zshrc`, so **export them inline** on the configure command.

## Building in the devcontainer (default): `scripts/devc.sh`

Build and test inside the official `nodejs/devcontainer:nightly` image through `scripts/devc.sh`. Use the [local build](#local-build-fallback-scriptsbuild-nodesh) only when the user asks, or the engine or image is unavailable.

```bash
scripts/devc.sh build              # configure if needed, then ninja node (background it)
QUIC=1 scripts/devc.sh build       # only when QUIC is in scope (see below)
scripts/devc.sh run out/Release/node test/parallel/test-foo.js
scripts/devc.sh run python3 tools/test.py --mode=release parallel/test-foo
scripts/devc.sh status             # image age, container, built binary, old volumes
scripts/devc.sh pull               # newer nightly image, about 10 GB: ask first
scripts/devc.sh image              # image and container state as key=value lines, for scripts
scripts/devc.sh prune              # remove this checkout's out/ volumes for unused images: ask first
```

- Run it from the checkout (the main clone or a worktree). Each checkout gets its own container.
- **In the container:** configure, build, tests, lint, and anything that runs `out/Release/node` (a Linux binary). **On the host:** editing, `git`, `gh`, `ncu-ci`.
- **Don't run `./configure` or `ninja` by hand in the container.** `devc.sh build` matches the image's flags and interpreter, which keeps its prebuilt cache valid. Anything else can rebuild all of V8. `RECONFIGURE=1` forces a configure.
- **To try a PR, use `repro.sh` in the main clone.** To run two at once, give the second one a detached review worktree with its own container (`git worktree add --detach .claude/worktrees/review-b main`, then `devc.sh build` there). In a linked worktree, `repro.sh` detaches at `main` instead of checking it out. Never `git checkout` an old PR head: one a few weeks behind `main` rebuilds all of V8. If it happens anyway, ask before recreating the `out/` volume (`devc.sh down`, remove the volume `devc.sh status` lists, `devc.sh build`). After it returns, `out/` holds the PR's build but the checkout is `main`, whose `lib/` the binary loads from disk. For a PR that changes `lib/`, check out the PR rebased onto `main` before testing it by hand.
- **A crash may be a `DCHECK` that CI never sees.** The image builds with `--debug-node`, which turns `DCHECK`s on, and CI's Release build compiles them out. Check `main` in the same container before blaming a PR (`repro.sh` does), and say when a finding depends on a `DCHECK`.
- A new container takes about 4 minutes to set up and build, so reuse the main clone's for reviews. Suggest `devc.sh pull` when `status` shows an image over a week old. A pull doesn't touch existing containers: a checkout moves to the new image after `devc.sh down`, then `build`. `devc.sh image` says whether the container is `outdated` or `busy`. Never remove containers or volumes without asking. `devc.sh prune` removes only this checkout's `out/` volumes for images that neither the local image nor its container uses. Other checkouts' volumes never match.
- **For code you haven't read, such as a stranger's PR, set `DEVC_COPY=1 DEVC_NETWORK=none`.** By default the checkout is mounted, so code in the container can write its `.git`, and the next `git status` on the host starts programs that config names. With `DEVC_COPY=1` the container has no host folder. `devc.sh` makes its copy match the checkout before each command, and nothing a run writes comes back. It uses a container and a compiler cache of its own, beside the mounted one's: an object that untrusted code cached would run in your next mounted build. `repro.sh` passes both settings on.

## Configure-time feature gating (both build paths)

⚠️ **Experimental subsystems are gated at CONFIGURE time, not just by a runtime flag.** `configure_quic()`/`configure_dtls()` in `configure.py` set `node_use_quic`/`node_use_dtls`, and without the configure flag the module is **compiled out entirely**:
- `import 'node:quic'` throws `ERR_UNKNOWN_BUILTIN_MODULE` — with nothing pointing at the build as the cause,
- `process.features.quic` is `false` and `process.versions.ngtcp2` is empty,
- every `test-quic-*` test silently **skips** via `hasQuic`, so a green test run proves nothing.

**Set `QUIC=1` only when QUIC is in scope:** a `quic:` PR or task, or changes to `lib/quic.js`, `lib/internal/quic/`, `src/quic/`, `deps/ngtcp2/`, or `test/parallel/test-quic-*`. `devc.sh build`, `repro.sh`, and `build-node.sh` leave it off otherwise. Every build prints a `features:` line so you can see what actually landed in the binary. `DTLS=1` adds `--experimental-dtls` (needed for `src/dtls` / `node:dtls` work, e.g. reviewing PRs that touch the shared `src/crypto` TLS/DTLS/QUIC code). Both flags still need their **runtime** flag too — `node --experimental-quic …`.

**`--node-builtin-modules-path` makes the binary load `lib/*.js` from disk.** Both build paths set it. So after one build:
- **Editing an existing `lib/*.js`** → no rebuild; just run `out/Release/node`.
- **Rebuild REQUIRED for:** any C++ change, AND **adding/removing a builtin module file** (e.g. a new `lib/net/promises.js`) — the builtin manifest is generated by `js2c` and compiled in, so a new module isn't `require`-able until you rebuild. Reconfigure first so the new file is picked up. Symptom if you forget: `Cannot find module` / missing from `require('node:module').builtinModules`. `devc.sh build` reconfigures when the `lib/**/*.js` list changes.

## Local build (fallback): `scripts/build-node.sh`

Use only when the user asks for a host build, or the devcontainer is unavailable.

```bash
CC="ccache cc" CXX="ccache c++" ./configure --ninja --node-builtin-modules-path "$(pwd)"   # add --experimental-quic only for QUIC work
ninja -C out/Release node
```
Run it in the **background**, stream output directly (never pipe through `tail` — it hides progress). Reconfigure after every pull that adds/removes files or changes gyp gating; an incremental `ninja` against a stale graph fails with confusing errors.

### 💾 Disk hygiene — a build is ~25 GB, and every worktree gets its own

**Check `df -h` before starting a build in a new worktree.** A Release build is **~25 GB** and each worktree has a separate `out/`, so three review worktrees will fill a disk. The out-of-space failure is misleading — the build dies deep in V8 with `libtool: error writing file 'libv8_base_without_compiler.a'` (that one archive is 4.7 GB) and says nothing about disk.

**Release vs Debug — Release is the dev default, not a "production" build.** `./configure` targets it, `tools/test.py --mode=release` is how tests run, and CI's gating `node-test-pull-request` builds it. Debug is a *diagnostic* build: unoptimized, with `CHECK`/`DCHECK` and V8 debug assertions live. It is **bigger** than Release (~27 GB vs ~25 GB; binary 286 MB vs 134 MB) and makes test runs far slower, so it is never the cheaper daily driver.

**Build Debug only when you actually need C++-level debugging** — chasing a crash or memory bug where debug assertions would fire, or stepping in a debugger — and **delete it when done**:
```bash
CC="ccache cc" CXX="ccache c++" ./configure --ninja --debug   # add --experimental-quic only for QUIC work
ninja -C out/Debug node
# ... debug ...
rm -rf out/Debug
```

Rules:
- **Remove a review worktree as soon as its review is done** — `git worktree remove --force <path>` then `git branch -D <branch>`. Re-fetching a PR ref later is cheap; 25 GB is not. Keep only worktrees with active work.
- **`out/Release/obj.target` is stale make-generator output and is safe to delete** (~11 GB). Ninja builds into `out/Release/obj/`; nothing in the ninja graph produces or consumes `obj.target`. Its only textual mention is a `-DMODULESDIR=` string constant in `openssl.ninja` pointing at a path that doesn't even exist. It is **not** recreated by a `--ninja` build — only by a `./configure` without `--ninja`. Confirm first: `find out/Release/obj.target -type f -newermt "<recent date>" | wc -l` should be `0` while the same check on `out/Release/obj` is large.
- **Don't trim ccache** (~9 GB, 25 GB cap). It lives outside `out/` (`~/Library/Caches/ccache` on macOS) and is exactly what makes deleting an `out/` cheap — rebuilds come back at ~45-65% cache hits instead of recompiling.

### 🧠 Memory — cap the job count or the machine swaps

Ninja defaults to `ncpu + 2`. A V8 translation unit peaks at roughly **0.5-2 GB**, so on a 16-18 GB machine that default drives the box deep into swap and makes everything else unusable — the build gets *slower*, because paging isn't compiling.

`build-node.sh` therefore computes a RAM-aware job count — `min(ncpu, RAM_GB / 3)` — and prints what it chose:
```
-j6 (ncpu=12, ram=18G, ninja default would be 14)
```
Measured on a 12-core / 18 GB machine, same build: `-j14` → 28 compilers, 4.9 GB RSS, 37% free, swap nearly exhausted. `-j6` → 12 compilers, 2.9 GB RSS, 45% free. Roughly half the memory, and no slower in wall-clock because it stops thrashing.

Overrides: `JOBS=N` for an explicit count; `NICE=1` additionally wraps ninja in `taskpolicy -b` (macOS background QoS — throttles CPU *and* I/O, maximum interactivity, noticeably slower build).

## Testing

With the devcontainer, prefix each command below with `devc.sh run` (the local fallback runs them as written).

- Run a test: `python3 tools/test.py --mode=release parallel/test-foo` (or a path). Run a single file directly: `out/Release/node test/parallel/test-foo.js`.
- **Native-addon tests need their addon compiled first** — `out/Release/node test/node-api/foo/test.js` alone fails with `Cannot find module`. Build the matching target:
  - `test/node-api/**` → `make build-node-api-tests`
  - `test/js-native-api/**` → `make build-js-native-api-tests`
  - `test/addons/**` → `make build-addons`
- **Demonstrate claimed failure modes, don't just trace them** — `scripts/repro.sh <pr> <test-path> [runs]` builds `main` then the PR's commits rebased onto `main` (as CI does; `REBASE=0` for the head as-is), runs the test N times on each, and reports pass/crash/fail (it auto-builds the right addon target for node-api/addons tests). Honestly report a repro that does NOT reproduce — that kills the finding.
- **Lint:** the bundled eslint, NOT `npx` (npx pulls a fresh eslint missing Node's bundled plugins). If `tools/eslint/node_modules` is incomplete (`Cannot find module '@babel/plugin-syntax-import-defer'`), run `npm install` in `tools/eslint` once. Then:
  ```bash
  out/Release/node tools/eslint/node_modules/eslint/bin/eslint.js --config eslint.config.mjs <files>
  ```
  (or `make lint-js` for everything). Lint is a CI gate — check changed files before pushing.
- **C++ formatting (`format-cpp`):** run it on the host, not in the devcontainer. CI's `format-cpp` job fails on any C++ hunk that clang-format would change.
  ```bash
  CLANG_FORMAT_START=$(git merge-base HEAD upstream/main) make format-cpp PYTHON=python3
  ```
  - The `clang-format` npm package in `tools/clang-format` has no `linux_arm64` binary, so in the devcontainer on Apple Silicon it fails with "doesn't bundle the clang-format executable for your platform". On the Mac host, its `darwin_x64` binary runs under Rosetta. Run `make format-cpp-build` once if `tools/clang-format/node_modules` is missing.
  - `PYTHON=python3` is needed because `./configure` ran in the container and wrote `config.mk` with the container's `/nix/store/…/python3`. Without the override, any host `make` target that calls Python fails with `python3: No such file or directory`.
  - It exits 1 whenever it reformats a file. Check `git diff` for the changes.

## Committing

- Subsystem-prefix the summary (`net: …`, `http: …`); follow `doc/contributing/pull-requests.md` commit-message guidelines.
- **Trailers: `Assisted-by:`, then `Signed-off-by:` (DCO).** Also disclose AI use in the PR description. See Repo baseline.
- Commits authored as the user (repo git config). Pushing a rebase/amend to your PR branch on `origin` needs `--force-with-lease`; adding a commit on top is a plain push.

## CI on your PR — `scripts/ci-status.sh <pr>`

- **Never conclude CI status from `gh pr checks`** — it mixes stale check-runs from different Jenkins runs. The gate is Jenkins `node-test-pull-request`. `ci-status.sh <pr>` runs `ncu-ci` and verifies the result is against the **current head** (SUCCESS/FAILURE/PENDING + HEAD-MATCH/STALE; NO-RUN → recommend `request-ci`, or rebase first when `CONFLICTING`). `CI=UNKNOWN` means `ncu-ci` itself failed or is missing, not that CI did; run `ci-status.sh --check`.
- Classify a real FAILURE: is it in the PR's own subsystem, or unrelated infra/flake? Rebase `BUILD_FAILURE` ("could not apply …"), `test-repl-user-error-handler`, `test-internet` ENODATA on a net/dns PR, etc. are usually not the diff.
- **`test-internet`** is a path-filtered (`lib/net.js`/`lib/dns.js`/`internal/dns/**`/`test/internet/**`), real-world-network workflow, frequently red from live-DNS drift, and is **not** the commit-queue gate.
- **`request-ci` triggers CI; it does not run on its own.** `auto-start-ci.yml` (every 5 min) picks up `request-ci`-labeled + approved PRs, starts Jenkins, and **removes the label** (one-shot, consumed). The Jenkins job rebases onto `origin/main` (`REBASE_ONTO`) before building — so a fresh run tests against current main **without a manual rebase**; only rebase manually when `mergeable: CONFLICTING`.
  - ⏳ **Open question (unconfirmed):** PRs sometimes show multiple CI runs over days with one `request-ci` cycle and no new commits — leading hypothesis is collaborators clicking Jenkins "Rebuild"/"Resume", i.e. not automatic. Confirm over time; don't assume auto-rerun.

## Landing (`doc/contributing/collaborator-guide.md` is authoritative)

- **Approvals:** two non-author collaborator approvals; **one suffices once open >7 days.** Allow 48h (72h over a weekend) for input.
- **`commit-queue`** label lands automatically (`git node land --autorebase`); the author may also `git-node land`. Requires **pre-existing green CI** (it does not start CI) → so `request-ci` → green → `commit-queue`.
  - Multi-commit PRs need a policy label or the queue fails them (default `--oneCommitMax` only lands single-commit PRs): **`commit-queue-squash`** (collapse all into one — the common case; norm is one-commit-per-logical-change) or **`commit-queue-rebase`** (keep the commits — only when each is self-contained and passes tests on its own).
- **Landing by hand:** `git node land --fixupAll <pr-url>` squashes into the first commit and adds the metadata. Check the commit, then `git node land --final` pushes. Once per machine, tell ncu where to land: `ncu-config set upstream upstream` and `ncu-config set branch main`. Without them it stops with `Failed to create new session`.
- **"Closed" = landed.** A PR landed via commit-queue/`git node land` shows as **closed with `mergedAt: null`** and a "Landed in <commit>" comment (commits are cherry-picked/rebased onto main, not merged via the button). Don't read `mergedAt: null` as "didn't land."
- **`mergeStateStatus: BLOCKED`** is normal for almost every nodejs PR (it reflects the merge-button/signed-commit ruleset nodejs doesn't use for landing — commit-queue re-signs). Not a commit-queue blocker; don't gate on it or build tooling around it.
- `commit-queue-failed` from a past attempt is often stale (e.g. CI that was red due to an unrelated main breakage since fixed) — re-check current state before assuming a real problem.

## Semver & labels

- No `semver-patch` label exists — **patch is the unlabeled default.** `semver-major` (breaking / silent→throw behavior change), `semver-minor` (new public API). `notable-change` for CHANGELOG-worthy.
- **Experimental surface** (Stability 1) → behavior changes are fine as **patch**, no `semver-major` (e.g. experimental quic/zlib-Zstd/iterable-streams).
- For which release lines a change reaches, see [Release-line labels](#release-line-labels).

### `author ready`

The *Author ready pull requests* section and the label list in `collaborator-guide.md` each give part of the definition. Require all of these:

- A CI run is in progress or completed.
- At least one collaborator approval. A `semver-major` PR needs two TSC approvals.
- No outstanding review comments.
- No conflicts with the base branch.

The label tells collaborators the author is done and the PR needs someone to land it. It puts the PR in the [PR action queue](https://github.com/nodejs/node/issues/views/15196) triage view, which lists `author ready` and `review wanted` PRs not yet in the commit queue.

- Recommend adding it when all four hold. When approving a PR that qualifies, add it in the same pass, plus `request-ci` if no Jenkins run has started.
- Recommend removing it once one stops holding, such as failed CI or a new unresolved review comment. `author-ready-conflicts.yml` removes it daily from PRs that conflict with their base, and posts a comment asking for a rebase and a fresh approval.
- On your own PR, add it when the PR qualifies but can't land yet, such as during the 48-hour wait.
- It isn't a landing gate. `commit-queue.yml` doesn't check it, so a PR can land without it. Adding it after `commit-queue` is harmless.

### Release-line labels

A change on `main` reaches a release line when a releaser cherry-picks it onto `vN.x-staging`. Releasers list candidates with `branch-diff`, which skips `semver-major` PRs and PRs labeled `dont-land-on-vN.x`, `backport-requested-vN.x`, `backport-blocked-vN.x`, `backport-open-vN.x`, or `backported-to-vN.x` (`doc/contributing/releases.md`). LTS lines also skip `baking-for-lts`. Releasers add `dont-land-on-vN.x` themselves, often days after a PR lands, when a change doesn't fit a line. A reviewer's label matters most when a cherry-pick would apply cleanly but the change shouldn't ship on that line.

**Active lines** are those in the Release WG schedule that have started and not reached `end`:

```bash
gh api repos/nodejs/Release/contents/schedule.json --jq .content | base64 -d | jq -r --arg t "$(date +%F)" 'to_entries[] | select(.value.start <= $t and .value.end >= $t) | .key'
```

On 2026-11-17 that printed v22, v24, and v26. The staging branch for the next major (`v27.x-staging` then) takes `semver-major` changes, so a `dont-land-on` label for it is rare.

**Check precedent first.** See how recent PRs in the same subsystem were labeled, and whether that subsystem's commits reach each staging branch:

```bash
gh pr list --repo nodejs/node --state closed --label <subsystem> --limit 80 --json number,labels --jq '[.[] | select(any(.labels[]; .name | startswith("dont-land")))] | length'
git log --oneline --since=<six months ago> upstream/vN.x-staging --grep='^<subsystem>' | wc -l
```

Experimental doesn't mean main-only. On 2026-11-17, 76 of the last 80 closed `quic` PRs had no release-line label. Since June, 82 quic commits had landed on `v24.x-staging` and 54 on `v26.x-staging`, while `v22.x-staging` had none since January 2025. So quic changes reach v24 and v26 by default, and releasers skip v22 without a label.

**Test the cherry-pick.** For a single-commit PR, `git merge-tree --write-tree --merge-base=<commit>^ upstream/vN.x-staging <commit>` exits 0 when the commit applies cleanly to that line. A clean result on a line the change shouldn't reach is the main case for a reviewer's label.

**Recommend `dont-land-on-vN.x`** for each active line the change doesn't apply to:

- It targets files or code that don't exist on the line, and the cherry-pick would still apply. Check paths with `git ls-tree upstream/vN.x-staging -- <path>`, which prints nothing for a missing path. A missing path isn't enough: what matters is whether the change applies. The code can exist on the line under an older path, such as `lib/_http_outgoing.js` on v24 for `lib/internal/http/outgoing.js` on `main`. Then the change applies (see *Don't recommend it*). Example: [#67529](https://github.com/nodejs/node/pull/67529) adds a `lib/internal/http/*.js` glob to a lint rule. That directory existed only on `main` and `v27.x-staging`, but the config file exists everywhere, so the commit applied cleanly to v22, v24, and v26. It got `dont-land-on-v22.x`, `-v24.x`, and `-v26.x`.
- It depends on something the line lacks: a `semver-major` change, a newer V8 or JavaScript feature ([#67451](https://github.com/nodejs/node/pull/67451) uses `Map.prototype.getOrInsert()`), or a toolchain bump ([#65742](https://github.com/nodejs/node/pull/65742) bumps rustc in CI).
- It reverts a change that never shipped on the line. Label both the revert and the original PR, and remove their `semver-*` and `notable-change` labels, unless the original was already backported (`collaborator-guide.md`, *Reverting commits*).
- It's provisional work that shouldn't ship yet (`doc/contributing/large-pull-requests.md`).
- Backporting it costs more than it's worth (`collaborator-guide.md`, *LTS/version labels*).

**Don't recommend it:**

- On a `semver-major` PR. `branch-diff` already skips those for existing lines.
- For a line the change applies to. A fix in code that exists on the line should reach it by default. If unsure, leave the label off and let the releaser decide.
- When precedent shows the line never takes the subsystem. Example: [#67531](https://github.com/nodejs/node/pull/67531) changes `src/quic/session.cc`, which exists on v22, but `node:quic` isn't public there and releasers skip quic on v22 without a label.
- When the code moved but still exists on the line. Example: [#67395](https://github.com/nodejs/node/pull/67395) changes `lib/internal/http/`, and the same code lives in `lib/_http_*.js` on v22, v24, and v26. The change applies there, and adapting the paths is the releaser's backport.
- Because a cherry-pick might conflict. The releaser handles that with `backport-requested-vN.x`.

**Leave to releasers:** `backport-requested-vN.x`, `backport-open-vN.x`, `backported-to-vN.x`, `land-on-vN.x`, and `baking-for-lts`. Any collaborator may add `lts-watch-vN.x` to flag a PR the Release WG should consider for an LTS line, such as a bug fix in code that line ships.

## Bundled tools (`scripts/`)

Paths are relative to this skill's directory. The `nodejs-review-bank` skill uses these too.

- `lib.sh` — shared config (`REPO`/`ME`/`MY_TEAMS`) + `gh_retry` (GitHub secondary-rate-limit backoff).
- `devc.sh <up|build|run|sh|status|pull|down|image|prune>`: the default build and test environment: the nightly devcontainer, one container per checkout (run from the checkout; background `build`). Env toggles: `QUIC=1` (off by default), `DTLS=1`, `DEVC_NETWORK=none` (no network in the container, for PR code you don't trust: it replaces a container that has one, and loopback still works), `DEVC_CCACHE=<volume>` (a compiler cache of its own), `DEVC_COPY=1` (a copy of the checkout, not a mount), `DEVC_COPY_EXTRA=<paths>` (ignored paths to copy too), `JOBS=N`, `RECONFIGURE=1`, `DEVC_ENGINE`, `DEVC_IMAGE`. See [Building in the devcontainer](#building-in-the-devcontainer-default-scriptsdevcsh).
- `build-node.sh`: local fallback, ccache reconfigure + `ninja` on the host (run from repo root; background it). Env toggles: `QUIC=1` (off by default), `DTLS=1`, `JOBS=N` (default `min(ncpu, RAM_GB/3)`), `NICE=1` (macOS background QoS). Prints the resolved configure args, the chosen `-j`, and a `features:` line on success.
- `ci-status.sh <pr>` — authoritative CI via `ncu-ci`, verified against current head. `--check` verifies `ncu-ci` and `~/.ncurc` are set up.
- `repro.sh <pr> <test-path> [runs]` — main-vs-PR failure/fix demonstration with the PR rebased onto main (`REBASE=0` for the head as-is); builds and runs in the devcontainer (`LOCAL=1` for the host); auto-builds native addons for node-api/addons tests; returns to `main` and cleans up.

Run build and CI work through these scripts, one command each. They set the environment themselves, so they work regardless of `~/.zshrc`, and a single command is easier for an agent's permission rules to allow than an env-prefixed or piped one.
