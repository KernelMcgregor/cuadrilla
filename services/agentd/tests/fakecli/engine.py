"""The fake CLI's engine: `python engine.py <dialect> <the CLI's arguments>` (see __init__).

A dialect module defines `Dialect(argv)` with:
- `record(seen)`: notes the private files of its options in `seen`;
- `before_input()`: what the CLI does before it reads stdin (Claude: its SessionStart hooks);
- `prompt(raw)`: the prompt in stdin;
- `session()`, `compaction(trigger, pre, post)`, `result(text, error, usage)`: the CLI's
  output lines (dicts) for these events; `usage` has the keys of TOKENS (see __init__).
Optional: `command()`, the exit code of a call that is no turn (it has answered it; None: a
turn), `exit_code`, the turn's (default 0), `scenario(words)`, output lines and the answer
of a scenario of its own (None: none), and the agent's actions of a turn (see __init__):
`call_tool(name, arguments)` and `edit(path)`, each returning one line of outcome, and
`finish()`, called after them.
"""

import importlib
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # the fakecli package


def emit(lines: list[dict]) -> None:
    for line in lines:
        print(json.dumps(line), flush=True)


ACTIONS = ("CALL ", "EDIT ")


def act(cli, line: str) -> str:
    """Do what one action line of the prompt says; its outcome, `<line head> -> <outcome>`."""
    word, rest = line.split(" ", 1)
    if word == "CALL":
        name, _, arguments = rest.strip().partition(" ")
        handler = getattr(cli, "call_tool", None)
        outcome = handler(name, json.loads(arguments or "{}")) if handler else "no tool calls"
        return f"CALL {name} -> {outcome}"
    handler = getattr(cli, "edit", None)
    return f"EDIT {rest.strip()} -> {handler(rest.strip()) if handler else 'no edits'}"


def main() -> None:
    name, argv = sys.argv[1], sys.argv[2:]
    cli = importlib.import_module(f"fakecli.{name}").Dialect(argv)
    command = getattr(cli, "command", None)
    code = command() if command else None
    if code is not None:
        sys.exit(code)
    seen: dict = {"argv": argv}
    cli.record(seen)
    names = [n for n in os.environ.get(f"FAKE_{name.upper()}_ENV", "").split(",") if n]
    seen["env"] = {n: os.environ.get(n) for n in names}
    cli.before_input()
    prompt = seen["prompt"] = cli.prompt(sys.stdin.read())
    with open(os.environ[f"FAKE_{name.upper()}_LOG"], "a") as log:
        log.write(json.dumps(seen) + "\n")
    emit(cli.session())
    lines = prompt.splitlines()
    outcomes = [act(cli, line) for line in lines if line.startswith(ACTIONS)]
    if finish := getattr(cli, "finish", None):  # e.g. stops the MCP servers it started
        finish()
    # A CALL line's arguments are no scenario words (a task sent to another agent).
    words = " ".join(line for line in lines if not line.startswith("CALL ")).split()
    usage = None
    for flag, value in zip(words, words[1:], strict=False):
        if flag == "SLEEP":
            time.sleep(float(value))
        if flag == "TOKENS":
            n = int(value)
            usage = {
                "input_tokens": n,
                "output_tokens": n // 10,
                "cache_read_tokens": 2 * n,
                "cache_creation_tokens": n // 2,
                "cost_usd": n / 100000,
            }
    played = cli.scenario(words) if hasattr(cli, "scenario") else None
    if played is not None:
        lines, answer = played
        emit(lines)
        emit(cli.result(answer, "FAIL" in words, usage))
    elif prompt.startswith("/compact"):
        emit(cli.compaction("manual", 48450, 901))
        emit(cli.result("", False, usage))
    elif "FAIL" in words:
        emit(cli.result("boom", True, usage))
    else:
        emit(cli.result("\n".join([f"done: {prompt}", *outcomes]), False, usage))
    sys.exit(getattr(cli, "exit_code", 0))


if __name__ == "__main__":
    main()
