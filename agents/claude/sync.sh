#!/usr/bin/env bash
# Claude Code SessionStart hook: fast-forward this repo, link rules and skills
# into ~/.claude.
# See agents/claude/README.md.

source "$(dirname "${BASH_SOURCE[0]}")/../lib.sh"

claude_dir="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"

pull_repo || finish claude

# Rules: global files and the lang directory, only where ~/.claude/rules exists.
if [ -d "$claude_dir/rules" ]; then
  prune_broken "$claude_dir/rules"
  for f in "$repo"/rules/*.md; do
    [ -e "$f" ] && link_missing "$f" "$claude_dir/rules"
  done
  [ -d "$repo/rules/lang" ] && link_missing "$repo/rules/lang" "$claude_dir/rules"
  [ -d "$repo/rules/orgs" ] && link_missing "$repo/rules/orgs" "$claude_dir/rules"
fi

link_skills "$claude_dir/skills"
ensure_machine_settings

# Org rules load in every session, like Codex's, so an agent sees every org's
# preferences wherever it runs. Each org rule states its scope. Remove the
# ~/dev/<org>/AGENTS.md links older versions of this hook made, or they'd load
# twice.
unlink_org_agents_md

# Without claude-md-and-agents-md, any CLAUDE.md in or above a repo makes
# Claude Code skip that repo's AGENTS.md.
settings="$claude_dir/settings.json"
if command -v jq >/dev/null 2>&1 && [ -f "$settings" ]; then
  mode="$(jq -r '.pluginConfigs["cc-plugin-agents-md@builtin"].options.instructionFiles // empty' "$settings" 2>/dev/null)"
  [ "$mode" = "claude-md-and-agents-md" ] ||
    note "Project instructions isn't claude-md-and-agents-md in $settings, so repos with a CLAUDE.md skip their AGENTS.md. See agents/claude/README.md."
fi

finish claude
