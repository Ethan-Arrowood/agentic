# Machine settings

Applies to facts about the machine a session runs on, not about a project: how I reach it, what it has installed, what it's for.

Keep them in `${XDG_CONFIG_HOME:-$HOME/.config}/agentic/machine.json`, one top-level key per topic. Any agent can read it from any working directory, unlike per-project memory.

- Read the file before asking me a machine fact. A value there is a best guess: name it when you use it, so I can correct it.
- When I answer or correct one, write it to the file. Keep the other keys, and create the file and its directory if they're missing.
- Don't save machine facts to agent memory instead. Memory is per project and per agent, so other sessions can't find them.
- No secrets. The file is plain text.

Keys in use:

| Key | Set by | Example |
|-----|--------|---------|
| `vscode` | `open-in-vscode` skill | `{ "mode": "remote", "host": "agent-dev" }`, or `{ "mode": "local" }` |
