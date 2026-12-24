"""Antigravity CLI's dialect: `agy --input-format stream-json --output-format stream-json`
(providers/agy.py), in the event shapes of its documentation for 1.6 (read there, not recorded
from a run).

- Calls that are no turn answer at once: `--version` (FAKE_AGY_VERSION changes it), `models`
  (MODELS) and `login --status` (exit 0; FAKE_AGY_NO_LOGIN=1: exit 1).
- FAKE_AGY_NO_LOGIN=1: the turn ends before it starts, with NO_LOGIN on stderr, nothing on
  stdout and exit 1.
- FAKE_AGY_LOST=1: `--conversation` names none the CLI has: LOST on stderr, nothing on stdout,
  exit 1.
- The prompt is the content of the one `user` event on stdin.
- The conversation is the one of `--conversation <id>`, else a new one (SESSION). A turn is the
  init line, the user's step, a text before a tool step with TOOL (its call while ACTIVE, its
  output when DONE), the answer in two text deltas and the result with the answer as its
  `response` and the TOKENS usage of this process (`num_turns` 1).
- WRITE and RUN (engine.py) are tool steps: `write_file` and `edit_file` (`Path`), read in the
  published binary 1.6.3 and the documentation of its hooks, and `run_command`, whose exit code
  is not reported.
- FAIL ends with a result line with status ERROR and the message, and exit 1.
"""

from __future__ import annotations

import json
import os
import sys

VERSION = "1.6.1"
SESSION = "055a398f-0000-4000-8000-000000000001"
MODELS = "Available models\n  gemini-3.1-pro-high  Gemini 3.1 Pro (High)\n  gemini-3.8-flash-high\n"
NO_LOGIN = "Error: authentication required. Run `agy login` to sign in."
LOST = "Error: conversation {conversation} not found"


class Dialect:
    def __init__(self, argv: list[str]) -> None:
        self.argv = argv
        self.exit_code = 0
        self.words: list[str] = []
        self.step = 0
        self.steps: dict[str, int] = {}  # call id -> its step

    def option(self, name: str) -> str | None:
        return self.argv[self.argv.index(name) + 1] if name in self.argv else None

    def command(self) -> int | None:
        if self.argv[:1] == ["--version"]:
            print(os.environ.get("FAKE_AGY_VERSION") or VERSION)
            return 0
        if self.argv == ["models"]:
            print(MODELS)
            return 0
        no_login = os.environ.get("FAKE_AGY_NO_LOGIN") == "1"
        if self.argv == ["login", "--status"]:
            print("Not signed in." if no_login else "Signed in.")
            return 1 if no_login else 0
        streamed = ("--input-format", "--output-format")
        if any(self.option(name) != "stream-json" for name in streamed):
            print(f"fakecli agy: no such command {self.argv}", file=sys.stderr)
            return 1
        if no_login:
            print(NO_LOGIN, file=sys.stderr)
            return 1
        if self.option("--conversation") and os.environ.get("FAKE_AGY_LOST") == "1":
            print(LOST.format(conversation=self.option("--conversation")), file=sys.stderr)
            return 1
        return None

    def record(self, seen: dict) -> None:
        pass

    def before_input(self) -> None:
        pass

    def prompt(self, raw: str) -> str:
        event = json.loads(raw.splitlines()[0])
        assert event["event"] == "user", event
        self.sent = event["message"]["content"]
        self.words = self.sent.split()
        return self.sent

    def conversation(self) -> str:
        return self.option("--conversation") or SESSION

    def update(self, step_type: str, state: str = "DONE", **fields) -> dict:
        step = {
            "conversation_id": self.conversation(),
            "step_index": self.step,
            "state": state,
            "step_type": step_type,
            **fields,
        }
        if state == "DONE":
            self.step += 1
        return {"event": "step_update", "step_update": step}

    def session(self) -> list[dict]:
        init = {"cwd": os.getcwd(), "tools": ["run_command"], "permission_mode": "request-review"}
        if self.option("--model"):
            init["model"] = self.option("--model")
        return [
            {"event": "init", "conversation_id": self.conversation(), "init": init},
            self.update("user_input"),
        ]

    @staticmethod
    def compaction(trigger: str, pre: int, post: int) -> list[dict]:
        return []

    def call(self, call_id: str, name: str, parameters: dict, output: str) -> tuple:
        if call_id not in self.steps:  # `ran` is asked for twice: before the command and after
            self.steps[call_id] = self.step
            self.step += 1
        info = {"name": name, "parameters": parameters}
        begin = self.update("tool", "ACTIVE", tool_name=name, tool_info=info)["step_update"]
        begin["step_index"] = self.steps[call_id]
        end = {**begin, "state": "DONE", "tool_info": {**info, "output": output}}
        return tuple([{"event": "step_update", "step_update": step}] for step in (begin, end))

    def wrote(self, call_id: str, path: str, before: str | None, after: str | None):
        if before is None:
            return self.call(call_id, "write_file", {"Path": path, "Content": after}, "Created")
        given = {"Path": path, "Target": before, "Replacement": after}
        return self.call(call_id, "edit_file", given, "Edited")

    def ran(self, call_id: str, command: str, code: int, output: str):
        return self.call(call_id, "run_command", {"CommandLine": command}, output)

    def result(self, text: str, error: bool, usage: dict | None) -> list[dict]:
        end = {
            "conversation_id": self.conversation(),
            "status": "ERROR" if error else "SUCCESS",
            "response": "" if error else text,
            "duration_seconds": 0.5,
            "num_turns": 1,
            "usage": self.usage(usage),
        }
        if error:
            self.exit_code = 1
            return [{"event": "result", "result": {**end, "error": text}}]
        before = []
        if "TOOL" in self.words:
            call = {"name": "view_file", "parameters": {"AbsolutePath": "README.md"}}
            before = [
                self.update("agent_response", text_delta="Looking."),
                self.update("tool", "ACTIVE", tool_name="view_file", tool_info=call),
                self.update("tool", tool_name="view_file", tool_info={**call, "output": "text"}),
            ]
        half = len(text) // 2
        pieces = [
            self.update("agent_response", "ACTIVE", text_delta=text[:half]),
            self.update("agent_response", text_delta=text[half:]),
        ]
        return [*before, *pieces, {"event": "result", "result": end}]

    @staticmethod
    def usage(usage: dict | None) -> dict:
        """The CLI's own terms: `input_tokens` is the whole prompt, cache reads included; the
        total is input and output. It knows no cache writes: they count as input."""
        found = usage or {}
        cached = found.get("cache_read_tokens", 0)
        prompt = cached + found.get("input_tokens", 0) + found.get("cache_creation_tokens", 0)
        output = found.get("output_tokens", 0)
        return {
            "input_tokens": prompt,
            "output_tokens": output,
            "thinking_tokens": 10 if usage else 0,
            "cache_read_tokens": cached,
            "total_tokens": prompt + output,
        }
