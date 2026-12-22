# Claude Code

How this repo installs into [Claude Code](https://code.claude.com/docs/en/memory).

## How each kind loads

- **`rules/*.md`:** symlinked into `~/.claude/rules/`. Loaded in every session, like a global `~/.claude/CLAUDE.md`.
- **`rules/lang/`:** the directory is symlinked into `~/.claude/rules/lang`. Each file's `paths:` frontmatter makes it load only once Claude reads or edits a matching file. For user-level rules the patterns match against the session's working directory.
- **`rules/orgs/`:** the directory is symlinked into `~/.claude/rules/orgs`, with no `paths:` frontmatter, so every org rule loads in every session, the same as in Codex. Each states its scope (the repo's GitHub owner) in its first line. That way org preferences apply in project repos, worktrees, and cloud sessions, wherever the session starts.
- **Repos' own `AGENTS.md`:** by default, any `CLAUDE.md` or `CLAUDE.local.md` in or above the working directory makes Claude Code skip `AGENTS.md`. Set **Project instructions** to `claude-md-and-agents-md`: run `/config`, or set `pluginConfigs` → `cc-plugin-agents-md@builtin` → `options.instructionFiles` in `~/.claude/settings.json`. The hook warns each session while it's unset.
- **`skills/*`:** each skill directory is symlinked into `~/.claude/skills/`.
- **Machine-specific instructions:** `~/.claude/CLAUDE.md` (untracked). Don't repeat rule content there, or it loads twice.

## Sync hook

[`sync.sh`](sync.sh) runs at `SessionStart`. It:

1. Fast-forwards this clone.
2. Removes broken symlinks in `~/.claude/rules/` and `~/.claude/skills/` that point into this repo, left by deleted or renamed items.
3. Symlinks any new `rules/*.md`, `rules/lang`, `rules/orgs`, or `skills/*` directory, but only if `~/.claude/rules/` or `~/.claude/skills/` already exists and the target name is free.
4. Removes `~/dev/<org>/AGENTS.md` symlinks into this repo's `rules/orgs/`, left by older versions of the hook. Any other `AGENTS.md` is left alone.
5. Creates an empty [machine settings](../../rules/machine.md) file, `~/.config/agentic/machine.json`, if there is none and `~/.config` exists.
6. Warns if **Project instructions** isn't `claude-md-and-agents-md` (needs `jq`).

It never overwrites. `CLAUDE_CONFIG_DIR` overrides `~/.claude`, `AGENTIC_DEV_DIR` overrides `~/dev`, and `XDG_CONFIG_HOME` overrides `~/.config`.

## Install

From the clone's root:

```bash
mkdir -p ~/.claude/skills ~/.claude/rules
```

```bash
agents/claude/sync.sh
```

The first run links everything. Then register the hook in `~/.claude/settings.json` so it runs every session (use the clone's absolute path):

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          { "type": "command", "command": "~/dev/ethan-arrowood/agentic/agents/claude/sync.sh", "timeout": 15 }
        ]
      }
    ]
  }
}
```

Finally, add the required setting to `~/.claude/settings.json` (see [How each kind loads](#how-each-kind-loads)):

```json
{
  "pluginConfigs": {
    "cc-plugin-agents-md@builtin": {
      "options": { "instructionFiles": "claude-md-and-agents-md" }
    }
  }
}
```

## Cloud sessions

Claude Code cloud sessions (claude.ai/code) start each session in a fresh container, so the install runs from the cloud environment's setup script instead of a hook. Add this as the environment's setup script (cloud environment menu, then Edit):

```bash
# Load Ethan's agentic rules and skills (github.com/Ethan-Arrowood/agentic).
d=/root/dev/ethan-arrowood/agentic
if [ ! -d "$d/.git" ]; then
  git clone -q --depth 1 https://github.com/Ethan-Arrowood/agentic "$d" || echo "agentic: clone failed"
fi
# Load AGENTS.md files even in repos that also have a CLAUDE.md.
s=/root/.claude/settings.json
mkdir -p /root/.claude/rules /root/.claude/skills
[ -s "$s" ] || echo '{}' > "$s"
jq '.pluginConfigs["cc-plugin-agents-md@builtin"].options.instructionFiles = "claude-md-and-agents-md"' "$s" > "$s.tmp" && mv "$s.tmp" "$s"
if [ -x "$d/agents/claude/sync.sh" ]; then
  "$d/agents/claude/sync.sh"
fi
```

Each container clones the latest `main`, so rule changes reach the next cloud session without a pull. A failed clone prints a note and the session starts without the rules. Repos are cloned to `/home/user/<repo>`, not `~/dev/<org>/<repo>`. Org rules still load, since they match on the repo's GitHub owner. *Cloud sessions* in [`git.md`](../../rules/git.md#cloud-sessions) covers how the rules change there.

## Posting permissions

Rules say what an agent may post, but Claude Code still prompts, or auto mode's classifier blocks, unless settings allow it. These settings match the tiers in the [Posting rules](../../rules/posting.md#which-tier): allowed by default, locked down per repo where the strict tier applies.

Merge this into `~/.claude/settings.json`:

```json
{
  "permissions": {
    "allow": [
      "Bash(git commit *)", "Bash(git push *)",
      "Bash(gh pr create *)", "Bash(gh pr edit *)", "Bash(gh issue create *)"
    ],
    "ask": [
      "Bash(git push --force *)", "Bash(git push -f *)", "Bash(git push --force-with-lease *)",
      "Bash(gh pr merge *)"
    ]
  },
  "autoMode": {
    "allow": [
      "$defaults",
      "In repos whose GitHub owner (upstream remote, else origin) is HarperFast or Ethan-Arrowood, the user has approved committing, pushing non-default branches, opening and editing PRs, and filing issues without asking. This includes compound commands such as git add followed by git commit and git push."
    ]
  },
  "attribution": { "commit": "", "pr": "" }
}
```

- `ask` beats `allow`, so force-pushes and merges still prompt everywhere.
- The `autoMode.allow` entry covers chained commands that the prefix rules don't match as one call. It counts only in `~/.claude/settings.json`, not in a project's `.claude/` files.
- `attribution` turns off Claude Code's own `Co-Authored-By` trailer and PR footer. The `Assisted-by` trailer comes from the Git rules instead.

For each repo in the strict tier, such as every clone under `~/dev/nodejs/`, add this to its `.claude/settings.local.json`, and make sure git ignores that file (add it to `.git/info/exclude` if `git check-ignore` fails):

```json
{ "permissions": { "ask": [
  "Bash(git commit *)", "Bash(git push *)",
  "Bash(gh pr create *)", "Bash(gh pr edit *)", "Bash(gh issue create *)",
  "Bash(gh pr comment *)", "Bash(gh pr review *)", "Bash(gh issue comment *)"
] } }
```

## Mods

[`mods/`](mods/) holds Claude Code mods: plugins of function hooks that change Claude Code's own interface. `sync.sh` doesn't install them. Load one for a session with `claude --plugin-dir agents/claude/mods/<mod>`, or name its absolute path in `CLAUDE_CODE_PLUGIN_DIRS` in the `env` block of `~/.claude/settings.json` so desktop sessions load it too.

| Mod | What it does |
|-----|--------------|
| [`highkeep`](mods/highkeep/) | Dark look with an animated castle-in-the-mountains backdrop that follows the seasons. The moon wanes with the seven-day limit and a candle burns down with the five-hour one. Shows a compact review row when review-monitor (Harper's cross-model review pane) runs a cross-model review. |

## Permissions for the Node.js skills

A skill can't grant tool approval, so the `nodejs-contribute` and `nodejs-review-bank` scripts prompt on every run until you allow them. Add these once to `~/dev/nodejs/node/.claude/settings.local.json`, which is git-ignored. Merge with what's there; don't replace it.

```json
{ "permissions": { "allow": [
  "Bash(~/.claude/skills/nodejs-contribute/scripts/*)",
  "Bash(~/.claude/skills/nodejs-review-bank/scripts/*)",
  "Bash(zsh ~/.claude/skills/*)", "Bash(./.claude/tmp/*)",
  "Bash(ninja:*)", "Bash(ncu-ci:*)",
  "Bash(git fetch:*)", "Bash(git checkout:*)", "Bash(git pull:*)", "Bash(git log:*)",
  "Bash(git show:*)", "Bash(git rev-parse:*)", "Bash(git branch:*)", "Bash(git status:*)", "Bash(git diff:*)",
  "Bash(gh pr view:*)", "Bash(gh pr checks:*)", "Bash(gh pr diff:*)", "Bash(gh pr list:*)", "Bash(gh run view:*)", "Bash(gh api:*)",
  "Bash(python3:*)", "Bash(grep:*)", "Bash(awk:*)", "Bash(sort:*)", "Bash(uniq:*)", "Bash(jq:*)", "Bash(wc:*)", "Bash(comm:*)", "Bash(head:*)", "Bash(tail:*)"
] } }
```

- Claude Code matches Bash rules against the command as typed. The script rules only match when Claude types the path as `~/.claude/skills/…`, not the expanded home directory. If a script still prompts, check how the command was written.
- Commands prefixed with env vars (`CC="ccache cc" ./configure`) and pipelines need every part allowed, which is why the skills route that work through their scripts.
- Deliberately not allowed, so they still prompt: `reset`, `rebase`, `rm`, `mv`. `git commit`, `git push`, `gh pr review`, and `gh pr comment` prompt through the `ask` rules in [Posting permissions](#posting-permissions). Merge both lists into the same file.

To keep an independent snapshot of a skill instead of a link, copy it: `cp -R skills/nodejs-contribute ~/.claude/skills/`.
