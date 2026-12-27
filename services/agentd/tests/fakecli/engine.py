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
`finish()`, called after them. For WRITE and RUN: `wrote(call_id, path, before, after)` (texts,
None: no such file) and `ran(call_id, command, code, output)`, each the CLI's output lines before
and after the call; the first are also asked for before it is made, without an outcome.
`permit(call_id, command)`: before RUN runs it, None to let it run, else the output lines of its
refusal and the outcome (a dialect may instead end the process there, as its CLI does).
`read()`: the CLI's input, for one that reads on after the prompt (default: stdin to its end);
`ended()`: called after the result.
"""

import importlib
import json
import os
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # the fakecli package


def emit(lines: list[dict]) -> None:
    for line in lines:
        print(json.dumps(line), flush=True)


ACTIONS = ("CALL ", "EDIT ", "WRITE ", "RUN ")
AFTER_WRITE = 0.3  # seconds; a model takes longer than this to answer a tool's result


def write(cli, path: str, text: str | None) -> str:
    target = Path.cwd() / path
    before = target.read_text() if target.exists() else None
    call_id = f"write-{time.monotonic_ns()}"
    begin, end = cli.wrote(call_id, str(target), before, text)
    emit(begin)
    if text is None:
        target.unlink()
    else:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)
    emit(end)
    time.sleep(AFTER_WRITE)
    return "written"


def run(cli, command: str) -> str:
    call_id = f"run-{time.monotonic_ns()}"
    emit(cli.ran(call_id, command, 0, "")[0])
    if (permit := getattr(cli, "permit", None)) and (refused := permit(call_id, command)):
        emit(refused[0])
        return refused[1]
    done = subprocess.run(command, shell=True, capture_output=True, text=True, check=False)
    emit(cli.ran(call_id, command, done.returncode, done.stdout + done.stderr)[1])
    return f"exit {done.returncode}"


def act(cli, line: str) -> str:
    """Do what one action line of the prompt says; its outcome, `<line head> -> <outcome>`."""
    word, rest = line.split(" ", 1)
    if word == "CALL":
        name, _, arguments = rest.strip().partition(" ")
        handler = getattr(cli, "call_tool", None)
        outcome = handler(name, json.loads(arguments or "{}")) if handler else "no tool calls"
        return f"CALL {name} -> {outcome}"
    if word == "WRITE":
        path, _, text = rest.strip().partition(" ")
        return f"WRITE {path} -> {write(cli, path, json.loads(text))}"
    if word == "RUN":
        return f"RUN {rest} -> {run(cli, rest)}"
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
    prompt = seen["prompt"] = cli.prompt(getattr(cli, "read", sys.stdin.read)())
    with open(os.environ[f"FAKE_{name.upper()}_LOG"], "a") as log:
        log.write(json.dumps(seen) + "\n")
    emit(cli.session())
    lines = prompt.splitlines()
    outcomes = [act(cli, line) for line in lines if line.startswith(ACTIONS)]
    if finish := getattr(cli, "finish", None):  # e.g. stops the MCP servers it started
        finish()
    # What an action line is given is no scenario word (a task sent to another agent, a text).
    given = ("CALL ", "WRITE ", "RUN ")
    words = " ".join(line for line in lines if not line.startswith(given)).split()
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
    if ended := getattr(cli, "ended", None):
        ended()
    sys.exit(getattr(cli, "exit_code", 0))


if __name__ == "__main__":
    main()
