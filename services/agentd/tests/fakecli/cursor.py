"""Cursor's dialect: `cursor-agent -p --output-format stream-json` (providers/cursor.py), in the
event shapes of the published package 2026.12.15 (read there, not recorded from a run).

- Calls that are no turn answer at once: `--version` (FAKE_CURSOR_VERSION changes it),
  `models` (`id - Name` lines) and `status --format json` (FAKE_CURSOR_STATUS: the JSON it
  prints; default: logged in).
- FAKE_CURSOR_HEADLESS_OFF=1: a team admin turned headless mode off: the turn ends before the
  prompt is sent, with HEADLESS_OFF on stderr, nothing on stdout and exit 1.
- The prompt is the argument after `--`, else stdin.
- Records the `cli-config.json` of CURSOR_CONFIG_DIR as `config` (parsed) and its `mode`, where
  that directory's `chats` leads as `chats`, and the MCP servers of `--plugin-dir` as `servers`.
- The chat is the one of `--resume <id>`, else a new one (SESSION). A turn is the init line, the
  prompt echoed as a `user` line, a `text` before a tool call with TOOL, the answer and the
  result with the TOKENS usage; its `result` is all the turn's text run together, as the CLI's.
- FAIL writes the message to stderr and exits 1 without a result line, as the CLI does.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

VERSION = "2026.12.15-99da7c2"
SESSION = "5d0c7a52-0000-4000-8000-000000000001"
MODELS = "Available models\n\nauto - Auto (default)\ngpt-5 - GPT-5\n\nTip: use --model <id>\n"
STATUS = {"status": "authenticated", "isAuthenticated": True}
HEADLESS_OFF = (
    "Error: Your team administrator has disabled headless Cursor CLI usage.\n"
    "Please run without '--print' or '-p' to use Cursor Agent interactively, or contact your"
    " administrator to enable this feature."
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
            print(os.environ.get("FAKE_CURSOR_VERSION") or VERSION)
            return 0
        if self.argv[:1] == ["models"]:
            print(MODELS)
            return 0
        if self.argv[:1] == ["status"]:
            print(os.environ.get("FAKE_CURSOR_STATUS") or json.dumps(STATUS))
            return 0
        if "-p" not in self.argv:
            print(f"fakecli cursor: no such command {self.argv}", file=sys.stderr)
            return 1
        if os.environ.get("FAKE_CURSOR_HEADLESS_OFF") == "1":
            print(HEADLESS_OFF, file=sys.stderr)
            return 1
        return None

    def record(self, seen: dict) -> None:
        home = Path(os.environ["CURSOR_CONFIG_DIR"])
        file = home / "cli-config.json"
        seen["config"] = json.loads(file.read_text())
        seen["mode"] = oct(file.stat().st_mode & 0o777)
        seen["chats"] = str((home / "chats").resolve())
        plugin = self.option("--plugin-dir")
        seen["servers"] = (
            json.loads((Path(plugin) / ".mcp.json").read_text())["mcpServers"] if plugin else {}
        )

    def before_input(self) -> None:
        pass

    def prompt(self, raw: str) -> str:
        prompt = self.argv[self.argv.index("--") + 1] if "--" in self.argv else raw
        self.words = prompt.split()
        self.sent = prompt
        return prompt

    def line(self, kind: str, **fields) -> dict:
        return {"type": kind, **fields, "session_id": self.option("--resume") or SESSION}

    def message(self, role: str, text: str) -> dict:
        return self.line(role, message={"role": role, "content": [{"type": "text", "text": text}]})

    def session(self) -> list[dict]:
        init = self.line("system", subtype="init", model="Auto", permissionMode="default")
        return [init, self.message("user", self.sent)]

    @staticmethod
    def compaction(trigger: str, pre: int, post: int) -> list[dict]:
        return []

    def call(self, call_id: str, name: str, args: dict, result: dict):
        """A call's lines; as the CLI's, without the fields that have their default."""
        [(outcome, fields)] = result.items()
        result = {outcome: {key: value for key, value in fields.items() if value not in (0, "")}}
        line = {"call_id": call_id}
        done = {name: {"args": args, "result": result}}
        return (
            [self.line("tool_call", subtype="started", **line, tool_call={name: {"args": args}})],
            [self.line("tool_call", subtype="completed", **line, tool_call=done)],
        )

    def wrote(self, call_id: str, path: str, before: str | None, after: str | None):
        if after is None:
            gone = {"path": path, "deletedFile": path, "prevContent": before}
            return self.call(call_id, "deleteToolCall", {"path": path}, {"success": gone})
        done = {"path": path, "afterFullFileContent": after, "message": "written"}
        if before is not None:
            done["beforeFullFileContent"] = before
        return self.call(call_id, "editToolCall", {"path": path}, {"success": done})

    def ran(self, call_id: str, command: str, code: int, output: str):
        ended = {"command": command, "exitCode": code, "stdout": output, "executionTime": 5}
        result = {"failure" if code else "success": ended}
        return self.call(call_id, "shellToolCall", {"command": command}, result)

    def result(self, text: str, error: bool, usage: dict | None) -> list[dict]:
        if error:
            print(text, file=sys.stderr)
            self.exit_code = 1
            return []
        before = []
        said = ""
        if "TOOL" in self.words:
            said = "Looking."
            call = {"readToolCall": {"args": {"path": "README.md"}}}
            before = [
                self.message("assistant", said),
                self.line("tool_call", subtype="started", call_id="c1", tool_call=call),
                self.line("tool_call", subtype="completed", call_id="c1", tool_call=call),
            ]
        end = self.line("result", subtype="success", is_error=False, result=said + text)
        if usage:
            end["usage"] = {
                "inputTokens": usage["input_tokens"],
                "outputTokens": usage["output_tokens"],
                "cacheReadTokens": usage["cache_read_tokens"],
                "cacheWriteTokens": usage["cache_creation_tokens"],
            }
        return [*before, self.message("assistant", text), end]
