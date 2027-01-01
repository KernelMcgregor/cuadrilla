"""Factory Droid's dialect: `droid exec -f <file> -o stream-json` (providers/droid.py), in the event
names of Droid's documentation and the fields read from the published binary 1.42.0 (not recorded
from a run).

- `--version` answers at once (FAKE_DROID_VERSION changes it).
- The prompt is the file of `-f`; records its `prompt_mode`, the role file of
  `--append-system-prompt-file` as `role`, the rules of `--settings` as `rules`, the `mcp.json` of
  FACTORY_HOME_OVERRIDE as `mcp` (parsed) and its `mode`, and what the home's links lead to as
  `links` (name -> target).
- The session is the one of `-s <id>`, else a new one; every line names it (`session_id`). A turn
  is a `system` line, the answer as an assistant `message` and a `completion` line with the
  TOKENS usage (Factory credits, no cost).
- WRITE and RUN (engine.py) are the calls `Create`, `Edit` and `Execute`, each a `tool_call` and a
  `tool_result`. A command that starts with the words of a `block` rule is refused in its result
  and the turn goes on. At `--auto low` a command that no `allow` rule covers stops the turn as
  `droid exec` does: the words of REFUSED on stderr, exit 1, no `completion`.
- FAIL ends with a `completion` that is an error, and exit 1.
"""

from __future__ import annotations

import json
import os
import shlex
import sys
import uuid
from pathlib import Path

VERSION = "1.42.0"
MODEL = "claude-opus-5-5"
REFUSED = (
    "Exec ended early: insufficient permission to proceed. Re-run with --auto low|medium|high"
    " (to enable execution), or use --skip-permissions-unsafe for dangerous commands."
)


class Dialect:
    def __init__(self, argv: list[str]) -> None:
        self.argv = argv
        self.exit_code = 0
        self.words: list[str] = []
        self.session_id = self.option("-s") or str(uuid.uuid4())

    def option(self, name: str) -> str | None:
        return self.argv[self.argv.index(name) + 1] if name in self.argv else None

    def line(self, **fields) -> dict:
        return {**fields, "session_id": self.session_id}

    def command(self) -> int | None:
        if self.argv[:1] == ["--version"]:
            print(os.environ.get("FAKE_DROID_VERSION") or VERSION)
            return 0
        if self.argv[:1] != ["exec"] or self.option("-o") != "stream-json" or "-f" not in self.argv:
            print(f"fakecli droid: no such command {self.argv}", file=sys.stderr)
            return 1
        if self.option("--auto") not in ("low", "medium", "high"):
            print("error: --auto takes low, medium or high", file=sys.stderr)
            return 2
        return None

    def rules(self, decision: str) -> list[list[str]]:
        settings = self.option("--settings")
        if not settings:
            return []
        found = json.loads(Path(settings).read_text())["permissionRules"]["rules"]
        return [each["match"]["prefix"] for each in found if each["decision"] == decision]

    def record(self, seen: dict) -> None:
        home = Path(os.environ["FACTORY_HOME_OVERRIDE"])
        file = home / "mcp.json"
        seen["mcp"] = json.loads(file.read_text())
        seen["mode"] = oct(file.stat().st_mode & 0o777)
        seen["links"] = {
            path.name: os.readlink(path) for path in sorted(home.iterdir()) if path.is_symlink()
        }
        prompt = Path(self.option("-f"))
        seen["prompt_mode"] = oct(prompt.stat().st_mode & 0o777)
        role = self.option("--append-system-prompt-file")
        seen["role"] = Path(role).read_text() if role else None
        settings = self.option("--settings")
        seen["rules"] = json.loads(Path(settings).read_text()) if settings else None

    def before_input(self) -> None:
        pass

    def prompt(self, raw: str) -> str:
        prompt = Path(self.option("-f")).read_text()
        self.words = prompt.split()
        return prompt

    def session(self) -> list[dict]:
        model = self.option("-m") or MODEL
        return [self.line(type="system", subtype="init", cwd=os.getcwd(), model=model, tools=[])]

    @staticmethod
    def compaction(trigger: str, pre: int, post: int) -> list[dict]:
        return []

    def call(self, call_id: str, name: str, given: dict, value: str, error: bool = False):
        begin = self.line(type="tool_call", id=call_id, toolId=call_id, toolName=name)
        begin["parameters"] = given
        end = self.line(type="tool_result", id=call_id, toolId=call_id, isError=error, value=value)
        return [begin], [end]

    def wrote(self, call_id: str, path: str, before: str | None, after: str | None):
        if before is None:
            return self.call(call_id, "Create", {"file_path": path, "content": after}, "created")
        given = {"file_path": path, "old_str": before, "new_str": after}
        return self.call(call_id, "Edit", given, "edited")

    def ran(self, call_id: str, command: str, code: int, output: str):
        return self.call(call_id, "Execute", {"command": command}, output)

    def permit(self, call_id: str, command: str):
        """A blocked command's refusal; at `--auto low`, a command that no rule allows ends
        the process."""
        words = shlex.split(command)
        if any(words[: len(each)] == each for each in self.rules("block")):
            return self.call(call_id, "Execute", {"command": command}, "blocked", True)[1], "denied"
        allowed = any(words[: len(each)] == each for each in self.rules("allow"))
        if self.option("--auto") == "low" and not allowed:
            print(REFUSED, file=sys.stderr, flush=True)
            sys.exit(1)
        return None

    def result(self, text: str, error: bool, usage: dict | None) -> list[dict]:
        completion = self.line(type="completion", finalText=text, numTurns=1, durationMs=10)
        if error:
            self.exit_code = 1
            return [{**completion, "is_error": True, "subtype": "failure"}]
        if usage:
            completion["usage"] = {
                "input_tokens": usage["input_tokens"],
                "output_tokens": usage["output_tokens"],
                "cache_read_input_tokens": usage["cache_read_tokens"],
                "cache_creation_input_tokens": usage["cache_creation_tokens"],
                "factory_credits": usage["cost_usd"],
            }
        return [self.line(type="message", role="assistant", id="m1", text=text), completion]
