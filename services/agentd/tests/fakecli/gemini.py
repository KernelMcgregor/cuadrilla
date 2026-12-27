"""Gemini CLI's dialect: `gemini --output-format stream-json` (providers/gemini.py), in the
event shapes of the published package 0.74.1 (read there, not recorded from a run).

- Calls that are no turn answer at once: `--version` (FAKE_GEMINI_VERSION changes it) and
  `models --output-format json`.
- FAKE_GEMINI_NO_LOGIN=1: no way to log in is set: the turn ends before it starts, with
  NO_LOGIN on stderr, nothing on stdout and exit 41.
- FAKE_GEMINI_LOST=1: `--resume` finds no session: LOST on stderr, nothing on stdout, exit 42.
- Records the settings file of GEMINI_CLI_SYSTEM_DEFAULTS_PATH as `settings` (parsed) and its
  `mode`, and the policies it names as `policies` (file name -> text).
- The session is the one of `--resume <id>`, else a new one (SESSION). A turn is the init line,
  the prompt echoed as a `user` message, a text before a tool call with TOOL, the answer in two
  pieces and the result with the stats of the turn; the result line has no text, as the CLI's.
- `RUN <command>` goes through the `commandRegex` rules of its policies, the highest priority
  first, then through its approval mode, as the package's policy engine does: with neither, it
  would ask, and headless mode refuses it.
- FAIL ends with a result line with `status` error and the message, and exit 1.
"""

from __future__ import annotations

import json
import os
import re
import sys
import tomllib
from pathlib import Path

VERSION = "0.74.1"
SESSION = "6e1f0b1c-0000-4000-8000-000000000001"
MODEL = "gemini-2.5-pro"
MODELS = [{"modelId": "auto", "id": "auto", "name": "Auto"}, {"id": MODEL, "name": MODEL}]
NO_LOGIN = (
    "Please set an Auth method in your settings.json or specify one of the following"
    " environment variables before running: GEMINI_API_KEY"
)

LOST = (
    'Error resuming session: Invalid session identifier "{session}".\n'
    "  Searched for sessions in chats.\n  Use --list-sessions to see available sessions."
)


class Dialect:
    def __init__(self, argv: list[str]) -> None:
        self.argv = argv
        self.exit_code = 0
        self.words: list[str] = []

    def option(self, name: str) -> str | None:
        return self.argv[self.argv.index(name) + 1] if name in self.argv else None

    def command(self) -> int | None:
        if self.argv[:1] == ["--version"]:
            print(os.environ.get("FAKE_GEMINI_VERSION") or VERSION)
            return 0
        if self.argv == ["models", "--output-format", "json"]:
            print(json.dumps(MODELS, indent=2))
            return 0
        if self.option("--output-format") != "stream-json":
            print(f"fakecli gemini: no such command {self.argv}", file=sys.stderr)
            return 1
        if os.environ.get("FAKE_GEMINI_NO_LOGIN") == "1":
            print(NO_LOGIN, file=sys.stderr)
            return 41
        if self.option("--resume") and os.environ.get("FAKE_GEMINI_LOST") == "1":
            print(LOST.format(session=self.option("--resume")), file=sys.stderr)
            return 42
        return None

    def record(self, seen: dict) -> None:
        file = Path(os.environ["GEMINI_CLI_SYSTEM_DEFAULTS_PATH"])
        seen["settings"] = json.loads(file.read_text())
        seen["mode"] = oct(file.stat().st_mode & 0o777)
        named = [Path(path) for path in seen["settings"].get("policyPaths", [])]
        seen["policies"] = {path.name: path.read_text() for path in named if path.is_file()}

    def before_input(self) -> None:
        pass

    def prompt(self, raw: str) -> str:
        self.words = raw.split()
        self.sent = raw
        return raw

    @staticmethod
    def line(kind: str, **fields) -> dict:
        return {"type": kind, "timestamp": "2026-01-01T00:00:00.000Z", **fields}

    def say(self, text: str) -> dict:
        return self.line("message", role="assistant", content=text, delta=True)

    def session(self) -> list[dict]:
        session = self.option("--resume") or SESSION
        model = self.option("--model") or "auto"
        return [
            self.line("init", session_id=session, model=model),
            self.line("message", role="user", content=self.sent),
        ]

    @staticmethod
    def compaction(trigger: str, pre: int, post: int) -> list[dict]:
        return []

    def call(self, call_id: str, name: str, parameters: dict, output: str | None):
        done = {} if output is None else {"output": output}
        return (
            [self.line("tool_use", tool_name=name, tool_id=call_id, parameters=parameters)],
            [self.line("tool_result", tool_id=call_id, status="success", **done)],
        )

    def wrote(self, call_id: str, path: str, before: str | None, after: str | None):
        """No diff: the CLI prints a tool's output only when it is a text."""
        if before is None:
            return self.call(call_id, "write_file", {"file_path": path, "content": after}, None)
        given = {"file_path": path, "old_string": before, "new_string": after}
        return self.call(call_id, "replace", given, None)

    def permit(self, call_id: str, command: str):
        file = Path(os.environ["GEMINI_CLI_SYSTEM_DEFAULTS_PATH"])
        rules = []
        for path in json.loads(file.read_text()).get("policyPaths", []):
            rules += tomllib.loads(Path(path).read_text())["rule"]
        text = json.dumps({"command": command}, separators=(",", ":"))
        mode = self.option("--approval-mode")
        decision = "allow" if mode == "yolo" else "ask"
        for each in sorted(rules, key=lambda rule: -rule["priority"]):
            shell = "run_shell_command" in each.get("toolName", ())
            regex = each.get("commandRegex")
            if shell or (regex and re.search(r'"command":"' + regex, text)):
                decision = each["decision"]
                break
        if decision == "allow":
            return None
        message = "Tool execution denied by policy."
        if decision == "ask":
            message = (
                'Tool execution for "Shell" requires user confirmation, which is not supported in'
                " non-interactive mode."
            )
        error = {"type": "policy_violation", "message": message}
        return [self.line("tool_result", tool_id=call_id, status="error", error=error)], decision

    def ran(self, call_id: str, command: str, code: int, output: str):
        shown = output or (f"Command exited with code: {code}" if code else "(empty)")
        return self.call(call_id, "run_shell_command", {"command": command}, shown)

    def result(self, text: str, error: bool, usage: dict | None) -> list[dict]:
        stats = self.stats(usage)
        if error:
            self.exit_code = 1
            said = {"type": "Error", "message": text}
            return [self.line("result", status="error", error=said, stats=stats)]
        before = []
        if "TOOL" in self.words:
            call = {"tool_name": "read_file", "tool_id": "t1"}
            before = [
                self.say("Looking."),
                self.line("tool_use", **call, parameters={"file_path": "README.md"}),
                self.line("tool_result", tool_id="t1", status="success", output="text"),
            ]
        half = len(text) // 2
        pieces = [self.say(text[:half]), self.say(text[half:])]
        return [*before, *pieces, self.line("result", status="success", stats=stats)]

    @staticmethod
    def stats(usage: dict | None) -> dict:
        """The CLI's own terms: `input_tokens` is the whole prompt, `input` its uncached part;
        the total also counts the thinking (10 tokens here), which no other figure does. It
        knows no cache writes: they count as uncached input."""
        found = usage or {}
        cached = found.get("cache_read_tokens", 0)
        fresh = found.get("input_tokens", 0) + found.get("cache_creation_tokens", 0)
        output = found.get("output_tokens", 0)
        counts = {
            "total_tokens": cached + fresh + output + (10 if usage else 0),
            "input_tokens": cached + fresh,
            "output_tokens": output,
            "cached": cached,
            "input": fresh,
        }
        models = {MODEL: dict(counts)} if usage else {}
        return {**counts, "duration_ms": 5, "tool_calls": 0, "models": models}
