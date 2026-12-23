"""Grok Build's dialect: `grok --prompt-file <file> --output-format streaming-json`
(providers/grok.py), in the event shapes of the reference the published binary 2.0.25 carries
(read there, not recorded from a run).

- Calls that are no turn answer at once: `--version` (FAKE_GROK_VERSION changes it) and
  `models` (MODELS: the heading is the binary's; the lines under it are a guess, as no
  documentation shows them).
- FAKE_GROK_HEADLESS_OFF=1: a team admin turned headless mode off: an `error` line with
  HEADLESS_OFF, the same on stderr, and exit 1, before the prompt is sent.
- FAKE_GROK_LOST=1: `--resume` finds no session: an `error` line with LOST and exit 1.
- The prompt is the file of `--prompt-file`; records its `prompt_mode`.
- Records the `config.toml` of GROK_HOME as `config` (parsed) and its `mode`, and what the
  home's links lead to as `links` (name -> target).
- The session is the one of `--resume <id>`, else the new one of `--session-id <uuid>`; a turn
  with neither, or with both, is refused as the CLI refuses it. A turn is an
  `available_commands` line, a text before a tool call with TOOL, the answer in two pieces,
  a `usage` line and the `end` line with the TOKENS usage and cost; it has no line that names
  the session but `end`.
- WRITE and RUN (engine.py) are the calls `write`, `search_replace` and `run_terminal_command`,
  whose output has the `exit_code`: names and fields read in the published binary 2.0.25.
- FAIL ends with an `error` line with the message and exit 1, as the CLI does.
"""

from __future__ import annotations

import json
import os
import sys
import tomllib
from pathlib import Path

VERSION = "grok 2.0.25 (d45bc0d81417, public 1.0.116)"
MODEL = "grok-build"
MODELS = "Default model: grok-build\n\nAvailable models:\n  grok-build - Grok Build\n  grok-4.6\n"
HEADLESS_OFF = (
    "Your team administrator has disabled headless mode. Run grok without -p to use it"
    " interactively, or ask your administrator to enable it."
)
LOST = "Couldn't start session: no session {session}"


class Dialect:
    def __init__(self, argv: list[str]) -> None:
        self.argv = argv
        self.exit_code = 0
        self.words: list[str] = []
        self.session_id = self.option("--resume") or self.option("--session-id")

    def option(self, name: str) -> str | None:
        return self.argv[self.argv.index(name) + 1] if name in self.argv else None

    def fail(self, message: str) -> int:
        print(json.dumps({"type": "error", "message": message}), flush=True)
        return 1

    def command(self) -> int | None:
        if self.argv[:1] == ["--version"]:
            print(os.environ.get("FAKE_GROK_VERSION") or VERSION)
            return 0
        if self.argv[:1] == ["models"]:
            print(MODELS)
            return 0
        if self.option("--output-format") != "streaming-json" or "--prompt-file" not in self.argv:
            print(f"fakecli grok: no such command {self.argv}", file=sys.stderr)
            return 1
        if ("--resume" in self.argv) == ("--session-id" in self.argv):
            print("error: give one of --resume or --session-id", file=sys.stderr)
            return 1
        if os.environ.get("FAKE_GROK_HEADLESS_OFF") == "1":
            print(f"Error: {HEADLESS_OFF}", file=sys.stderr)
            return self.fail(HEADLESS_OFF)
        if self.option("--resume") and os.environ.get("FAKE_GROK_LOST") == "1":
            return self.fail(LOST.format(session=self.option("--resume")))
        return None

    def record(self, seen: dict) -> None:
        home = Path(os.environ["GROK_HOME"])
        file = home / "config.toml"
        seen["config"] = tomllib.loads(file.read_text())
        seen["mode"] = oct(file.stat().st_mode & 0o777)
        seen["links"] = {
            path.name: os.readlink(path) for path in sorted(home.iterdir()) if path.is_symlink()
        }
        prompt = Path(self.option("--prompt-file"))
        seen["prompt_mode"] = oct(prompt.stat().st_mode & 0o777)

    def before_input(self) -> None:
        pass

    def prompt(self, raw: str) -> str:
        prompt = Path(self.option("--prompt-file")).read_text()
        self.words = prompt.split()
        return prompt

    @staticmethod
    def text(data: str) -> dict:
        return {"type": "text", "data": data}

    def session(self) -> list[dict]:
        return [{"type": "available_commands", "tools": ["read_file"], "commands": []}]

    @staticmethod
    def compaction(trigger: str, pre: int, post: int) -> list[dict]:
        return []

    @staticmethod
    def call(call_id: str, name: str, kind: str, given: dict, output: dict):
        begin = {
            "type": "tool_call",
            "toolCallId": call_id,
            "title": name,
            "kind": kind,
            "status": "in_progress",
            "toolName": name,
            "rawInput": given,
            "content": [],
            "locations": [],
        }
        end = {
            "type": "tool_call_update",
            "toolCallId": call_id,
            "status": "completed",
            "content": [],
            "rawOutput": output,
            "locations": [],
        }
        return [begin], [end]

    def wrote(self, call_id: str, path: str, before: str | None, after: str | None):
        if before is None:
            given = {"file_path": path, "content": after}
            return self.call(call_id, "write", "edit", given, {})
        given = {"file_path": path, "old_string": before, "new_string": after}
        return self.call(call_id, "search_replace", "edit", given, {})

    def ran(self, call_id: str, command: str, code: int, output: str):
        done = {"output_for_prompt": output, "exit_code": code}
        given = {"command": command}
        return self.call(call_id, "run_terminal_command", "execute", given, done)

    def result(self, text: str, error: bool, usage: dict | None) -> list[dict]:
        if error:
            self.exit_code = 1
            return [{"type": "error", "message": text, "cwd": os.getcwd()}]
        before = []
        if "TOOL" in self.words:
            call = {"toolCallId": "call_1", "title": "Read", "kind": "read"}
            before = [
                self.text("Looking."),
                {
                    **call,
                    "type": "tool_call",
                    "status": "in_progress",
                    "toolName": "read_file",
                    "rawInput": {"path": "README.md"},
                    "content": [],
                    "locations": [],
                },
                {
                    "type": "tool_call_update",
                    "toolCallId": "call_1",
                    "status": "completed",
                    "rawOutput": {"lines": 42},
                },
            ]
        half = len(text) // 2
        pieces = [self.text(text[:half]), self.text(text[half:])]
        boundary = {"type": "usage", "messageId": "resp_1", "stopReason": "end_turn"}
        return [*before, *pieces, boundary, self.end(usage)]

    def end(self, usage: dict | None) -> dict:
        """The `end` line, with the spend in the CLI's own terms (snake_case, the uncached
        input apart) when the turn reported any."""
        end = {
            "type": "end",
            "stopReason": "end_turn",
            "sessionId": self.session_id,
            "requestId": "req-1",
            "cwd": os.getcwd(),
        }
        if usage:
            end["usage"] = {
                "input_tokens": usage["input_tokens"],
                "output_tokens": usage["output_tokens"],
                "cache_read_input_tokens": usage["cache_read_tokens"],
                "cache_creation_input_tokens": usage["cache_creation_tokens"],
            }
            end["modelUsage"] = {MODEL: {"outputTokens": usage["output_tokens"]}}
            end["total_cost_usd"] = usage["cost_usd"]
            end["num_turns"] = 1
        return end
