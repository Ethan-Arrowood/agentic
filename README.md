# agentic

Agentic skills, rules, and hooks for my ([@Ethan-Arrowood](https://github.com/Ethan-Arrowood)) development workflows.

> 🌟 Human First and Upholding Community
>
> Before reading any further, please know that I believe in a human-first agentic development workflow. Open source community is built on personal connection. Adopting agentic tools should not impact human interaction in community spaces.
> 
> I've personally adopted the [Human Voice](https://ai-policy.dev/policies/human-voice/1.0.0) AI policy. By default (and particularly in any open governance project that accepts agentic assistance) all messages are coming directly from me. I may use AI to help understand and write code. I may use AI to help outline or draft a comment/message, but they are always handwritten by myself.
>
> In some projects where more agentic development procedures are accepted (such as HarperFast or random personal projects), I may have more agent-authored messages. At a minimum, they are always at least manually reviewed before being posted.
>
> I'm not perfect, and these tools are evolving so rapidly. Sometimes I may make a mistake. I try really hard to configure my agentic tools appropriately. If you ever see something that doesn't seem right, please bring it to my attention. GitHub notifications are particularly swamped these days. I recommend emailing me at ethan@arrowood.dev or DM'ing me on [LinkedIn](https://www.linkedin.com/in/ethan-arrowood/) or [Bluesky](https://bsky.app/profile/arrowood.dev).

### Human Voice footer

The footer I add when a project's AI policy asks for disclosure, such as Node.js PR descriptions. I don't add it anywhere else. Other platforms and the strict-tier draft footer are in the [Posting rules](rules/posting.md#footer).

```md
<sub>Assisted by AI. Words are my own per the [Human Voice](https://ai-policy.dev/policies/human-voice/1.0.0) policy.</sub>
```

## Skills

Each directory in [`skills/`](skills/) is a self-contained skill: a `SKILL.md` with YAML frontmatter, plus any supporting files (usually a `scripts/` toolkit with its own README).

| Skill | What it does |
|-------|--------------|
| [`nodejs-contribute`](skills/nodejs-contribute/) | Build, test, commit, and land your own changes in a local [`nodejs/node`](https://github.com/nodejs/node) clone. Builds and tests in the official `nodejs/devcontainer` nightly image (local ccache build as fallback), configure-time feature gating (QUIC/DTLS), native-addon tests, DCO commit trailers, authoritative CI status via `ncu-ci`, and the landing/label policy. Ships the shared `devc.sh`, `build-node.sh`, `ci-status.sh`, and `repro.sh` tools. |
| [`nodejs-review-bank`](skills/nodejs-review-bank/) | Keeps a bank of prepared, verified `nodejs/node` reviews on disk so you can work through them one at a time. It finds the PRs `nodejs-github-bot` routed to your teams (not individual assignments) and a re-review lane for PRs you already reviewed, prunes landed or already-reviewed PRs, prepares each review in its own headless agent session, verifies it in a fresh one, and reads your dispositions back from GitHub. The `full` profile runs a loop of ticks with parallel devcontainer slots; `lean` prepares one PR ahead on request, for a small machine. Also runs a cleanup sweep for stalled networking PRs. Screens each PR against the Node.js AI use policy before spending an agent on it, and filters hidden and blocked-user discussion. **Read-only. Requires `nodejs-contribute`.** |
| [`open-in-vscode`](skills/open-in-vscode/) | Opens work in progress in VS Code for review: the repo or worktree plus its changed files, or a specific line. Runs `code` itself when I'm on the agent's machine. Over Remote-SSH, gives me `code --remote ssh-remote+<host> <paths>` to run on my machine. Asks whether I'm local or remote and for the host alias, and saves them in the [machine settings](rules/machine.md) file. |

The Node.js skills are tuned to my setup: they hardcode my GitHub login, nodejs team memberships, and clone location (`~/dev/nodejs/node`). Adjust those before using them yourself. They work in any agent that reads `SKILL.md` skills. Claude Code permission rules for them are in [`agents/claude/README.md`](agents/claude/README.md#permissions-for-the-nodejs-skills).

## Rules

[`rules/`](rules/) holds rule files: instructions the agent loads automatically, not invoked like a skill. They are written for any agent. Each agent's tooling in [`agents/`](#agents) installs them the way that agent expects.

| Rule | What it covers | Scope |
|------|----------------|-------|
| [`git.md`](rules/git.md) | Repo layout, scratch-file locations, session-start checks, worktree-first workflow, default `Assisted-by` commit trailer, Claude Code cloud session exceptions. | Every session |
| [`posting.md`](rules/posting.md) | Two tiers. Relaxed (orgs whose org rule opts in): agents write and post commits, PRs, and issues without asking. Strict (everything else, Slack, email): explicit permission per post, Human Voice (outline, I write, agent proofreads), and what an agent may amend in my commits. First person, and an AI disclosure footer only where a project's AI policy asks for one. No generated images or likeness in posts. | Every session |
| [`writing.md`](rules/writing.md) | Prose style for anything written: project style guide first, then brevity, no filler, short sentences, no em dashes, sparing semicolons, correctness. | Every session |
| [`machine.md`](rules/machine.md) | Facts about the machine, not a project, go in `~/.config/agentic/machine.json`, where every agent and working directory can read them. Lists the keys in use. | Every session |
| [`agent-files.md`](rules/agent-files.md) | Prefer `AGENTS.md` over agent-specific instruction files, and keep agent setup tool-agnostic. | Agent config work |
| [`markdown.md`](rules/markdown.md) | Markdown style defaults, links, and what not to add. Defers to a repo's lint config. | Markdown files |
| [`lang/node.md`](rules/lang/node.md) | Node.js version resolution and use via fnm, and keeping global CLIs across Node versions. | JS/TS code and `package.json` projects |
| [`orgs/harperfast.md`](rules/orgs/harperfast.md) | `HarperFast` org: relaxed posting tier. | Repos owned by `HarperFast` |
| [`orgs/ethan-arrowood.md`](rules/orgs/ethan-arrowood.md) | My personal repos: relaxed posting tier. | Repos owned by `Ethan-Arrowood` |
| [`orgs/nodejs.md`](rules/orgs/nodejs.md) | `nodejs` org: `Assisted-by` + DCO trailers (built from the per-tool trailer in `git.md`), build, test, and run in the `nodejs/devcontainer` image (not on the host or with fnm), defer to each repo's docs. | Repos owned by `nodejs` |

### Layout

- **`rules/*.md`:** global rules.
- **`rules/lang/<language>.md`:** one per language.
- **`rules/orgs/<org>.md`:** one per GitHub org or account. Every agent loads all of them in every session, and each applies by the repo's GitHub owner, so org preferences hold wherever a session starts. Locally, repos clone to `~/dev/<org>/<repo>`.
- **Harper org rules:** `orgs/harperfast.md` holds what's safe to publish. Anything private about Harper's work belongs in a private repo.

How much of this an agent loads, and when, depends on the agent. Some can load a lang rule only for matching files. Others load everything. So every lang and org rule states its scope in its first line, and works correctly when loaded in every session.

Where other instructions belong:

- **Machine facts** (how I reach the machine, what it's for): `machine.json`, per the [machine settings](rules/machine.md) rule. Any agent reads it.
- **Machine-specific instructions:** the agent's own untracked file. See each agent's README in [`agents/`](#agents). Don't repeat rule content there, or it loads twice.
- **Work-specific (Harper):** a rule file in a private repo, not this public one.
- **Procedures used only sometimes** (build/land workflows, review checklists): a skill. Only its description stays in context until it's needed.
- **Things that must never happen:** a hook or permission rule. Rules are guidance, not enforcement.

### Conventions for rule files

Every always-loaded rule costs context in every session, and longer instruction sets are followed less reliably. To keep them in check:

- **One topic per file**, named for the topic (`git.md`, `markdown.md`). Splitting by topic also lets a machine install only the rules it needs (e.g. work rules only on a work machine).
- **Under 200 lines per file.** Past that, split it, move procedural detail into a skill, or keep it long deliberately and say why at the top of the file.
- **Write for the agent, not for people.** Rules load verbatim; notes about the file itself belong in this README.
- **Agent-neutral content.** Put tool-specific values in a per-tool section, like *Per-tool settings* in [`git.md`](rules/git.md).
- **Lang and org rules state their scope in the first line** ("Applies to repos in the `nodejs` GitHub org"). A rule may also carry `paths:` frontmatter to narrow loading in agents that support it. Tooling for agents that don't strips it.
- **No contradictions between rules.** Nothing gives one rule priority over another; when two conflict the agent may follow either. Write narrower rules as explicit exceptions ("In `nodejs/node`, instead of X, do Y").

## Agents

[`agents/`](agents/) holds one directory per agent, with the tooling that installs and syncs the rules and skills the way that agent expects. Each has a `sync.sh` meant to run as the agent's session-start hook, sharing helpers from [`agents/lib.sh`](agents/lib.sh), and a README with install steps.

| Agent | Rules go to | Skills go to | Org rules |
|-------|-------------|--------------|-----------|
| [Claude Code](agents/claude/) | Symlinks in `~/.claude/rules/` | Symlinks in `~/.claude/skills/` | `~/.claude/rules/orgs` symlink, loaded everywhere |
| [Codex](agents/codex/) | One generated `~/.codex/AGENTS.md` | Symlinks in `~/.agents/skills/` | Included in the generated file, loaded everywhere |

Every hook fast-forwards this clone (`git pull --ff-only`), creates an empty `machine.json` when `~/.config` has none, never overwrites anything it didn't create, stays silent on a no-op, and always exits 0. A rule pulled at session start loads in the next session, so updates reach a machine one session late. The hooks only pull; push from the machine where you edit.

Claude Code mods live in [`agents/claude/mods/`](agents/claude/mods/), since they're Claude Code plugins. [`highkeep`](agents/claude/mods/highkeep/) is my look for the desktop and mobile apps: a castle in the mountains that follows the seasons, with plan usage drawn into the scene.

To add an agent, create `agents/<agent>/sync.sh` and a README covering where that agent reads global instructions and skills.

My [dotfiles](https://github.com/Ethan-Arrowood/dotfiles) do the install with `repo Ethan-Arrowood/agentic` (skills), `rules Ethan-Arrowood/agentic` (rules), and `hook <agent> Ethan-Arrowood/agentic#agents/<agent>/sync.sh SessionStart` (hooks) lines in a Skillfile.

## Usage

Invoke a skill by name (in Claude Code, `/<name>`, e.g. `/nodejs-review-bank`), or describe the task. Agents match on each skill's `description`. Rules need no invocation.
