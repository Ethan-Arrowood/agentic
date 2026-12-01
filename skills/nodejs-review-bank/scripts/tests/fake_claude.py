#!/usr/bin/env python3
"""A stand-in for the Claude Code CLI (`claude -p`), for the bank's session
tests. Installed as SESSION_CMD.

Turns come from $FAKE_CLAUDE_DIR/turns.json: {role: [turn, ...]}, where role is
the one in --name ("review #5 (prepare)"). Each call takes the role's next
turn, and the last one repeats. A turn has:
  write    {file: text} written into the dossier (the second --add-dir)
  result   the final message (default "DRAFT")
  rc       exit status (default 0), is_error, cost, context (tokens)
  sleep    seconds to wait before answering
A resume of a session with no transcript fails like the real CLI. Every call
is appended to $FAKE_CLAUDE_DIR/calls.log as {argv, cwd, prompt, role}.
"""
import json, os, re, sys, time
from pathlib import Path

d = Path(os.environ["FAKE_CLAUDE_DIR"])
argv = sys.argv[1:]

# Background sessions (session open/close): `--bg`, `logs`, and `stop`.
if argv[:1] in (["logs"], ["stop"]) or "--bg" in argv:
    with open(d / "bg.log", "a") as log:
        log.write(json.dumps({"argv": argv, "cwd": os.getcwd()}) + "\n")
    if os.environ.get("FAKE_UNTRUSTED"):
        print("Workspace not trusted. Run `claude` in this directory once and accept the trust prompt, then retry.")
    elif argv[0] == "logs":
        print("\x1b[2m/remote-control is active \u00b7 Continue at https://claude.ai/code/session_01Fake\x1b[0m")
    elif "--bg" in argv:
        print(f"backgrounded \u00b7 {argv[argv.index('--resume') + 1][:8]} (idle)")
    sys.exit(0)

prompt = sys.stdin.read()

def opt(flag):
    return argv[argv.index(flag) + 1] if flag in argv else None

name = opt("--name") or ""
role = (re.search(r"\((.+)\)", name) or [None, "?"])[1]
add_dirs = [argv[i + 1] for i, a in enumerate(argv) if a == "--add-dir"]
with open(d / "calls.log", "a") as log:
    log.write(json.dumps({"argv": argv, "cwd": os.getcwd(), "prompt": prompt, "role": role}) + "\n")

sid = opt("--resume") or opt("--session-id")
home = Path(os.environ.get("CLAUDE_CONFIG_DIR", str(Path.home() / ".claude")))
transcript = home / "projects" / re.sub(r"[^A-Za-z0-9]", "-", os.getcwd()) / f"{sid}.jsonl"
if opt("--resume") and not transcript.exists():
    print(json.dumps({"type": "result", "is_error": True, "result": f"No conversation found with session ID: {sid}",
                      "session_id": sid}))
    sys.exit(1)

state_path = d / "turns.json"
turns = json.loads(state_path.read_text()) if state_path.exists() else {}
queue = turns.get(role) or [{}]
turn = queue.pop(0) if len(queue) > 1 else queue[0]
turns[role] = queue
state_path.write_text(json.dumps(turns))

time.sleep(turn.get("sleep", 0))
for f, text in turn.get("write", {}).items():
    Path(add_dirs[1], f).write_text(text)
transcript.parent.mkdir(parents=True, exist_ok=True)
with open(transcript, "a") as t:
    t.write(json.dumps({"prompt": prompt}) + "\n")
ctx = turn.get("context", 1000)
print(json.dumps({
    "type": "result", "is_error": turn.get("is_error", False), "result": turn.get("result", "DRAFT"),
    "session_id": sid, "total_cost_usd": turn.get("cost", 0.5), "num_turns": 3,
    "usage": {"iterations": [{"input_tokens": 1, "cache_read_input_tokens": ctx - 1}]},
    "permission_denials": [],
}))
sys.exit(turn.get("rc", 0))
