"""Claude Code's dialect: `claude -p --output-format stream-json` (providers/claude.py).

- Records an `--mcp-config` file as `config_path`, `config` (parsed), `mode`, `dir_mode`.
- Runs the SessionStart hooks of `--settings` (the canary) before it reads stdin;
  FAKE_HOOKS=off: none, as in a session whose hooks are disabled.
- Reads the prompt as one stream-json user message with `--input-format stream-json`.
- `PLAN` / `PLAN_PARTIAL` in the prompt: plan mode as Claude Code 2.1.330 plays it. A Write of
  PLAN_TEXT (without its `## Tests` section) to PLAN_FILE in the `plansDirectory` of
  `--settings`, then an ExitPlanMode call with empty input that the CLI fills from that file
  (`plan`, empty when the write was refused, and `planFilePath`); each call goes through the
  PreToolUse hooks of `--settings` whose matcher names its tool, and runs only if they all
  exit 0. Without `--permission-prompt-tool` the CLI does not offer ExitPlanMode: no call.
- Reports a `system`/`init` line whose `mcp_servers` lists every server of its MCP
  configuration as `connected`, changed by FAKE_MCP_STATUS (JSON {"<name>": "<status>"};
  null leaves a server out); FAKE_MCP_STATUS=none: no `mcp_servers`.
- `CALL <tool> <json>` calls the tool on the `orch` server of its MCP configuration
  (`mcp__<server>__<tool>`: on that server) over stdio (mcpclient.py, one server process
  for the turn); the outcome is the reply's text on one line (JSON compacted), or
  `error: <text>`. FAKE_SIGNED_OUT=<server>: the sign-in to that server has run out, so a call
  to it fails as with Claude Code 2.1.358, and is on the stream.
  A call to a server that an ask rule of `--settings` names (`mcp__<server>`) asks first, as
  Claude Code 2.1.358 does in every mode: `can_use_tool`, then it answers `mcp_status` requests
  with its servers' tools (FAKE_MCP_TOOLS=none: never) until it is allowed, or refused (the
  outcome is `refused: <message>`, and the turn goes on, or ends with `interrupt`).
  A PermissionRequest hook of the working directory's `.claude/settings.json` or
  `settings.local.json` that allows it answers first, as there.
- With `allowManagedHooksOnly` in `--managed-settings`, as Claude Code 2.1.358: no hook of a
  settings file or of `--settings` runs. It reads the host's hooks from an `initialize` request
  before the prompt, and asks for each on stdout (`hook_callback`): UserPromptSubmit once it has
  the prompt (FAKE_STREAM_HOOKS=off: none), and PreToolUse in place of those of `--settings`.
  FAKE_MANAGED=1: an organization's settings replace the host's, so that the others run too.
  FAKE_OPENING=none: it never answers the `initialize` request.
- FAKE_CONFIRMED: action lines (below) that a prompt with the owner's confirmation gets.
- `RUN <command>` goes through its permission rules first, as Claude Code 2.1.330 does: a deny
  rule of `--settings` refuses it in every mode; in a mode that asks (`acceptEdits`, or
  FAKE_CLAUDE_ASKS=1) with `--permission-prompt-tool stdio` it writes a `can_use_tool` request and
  waits on stdin for the answer. Refused with `interrupt`, the turn ends with an error result and
  exit 1; FAKE_CLAUDE_DEAF=1: it goes on waiting instead. With that option it reads stdin line
  by line, and ends only once stdin is closed.
- `EDIT <path>` (relative to its working directory) runs the PreToolUse hooks of
  `--settings` whose matcher takes `Edit`, as Claude does before an edit: one that exits 2
  refuses it (`refused: <its stderr>`); otherwise the file is written (`edited`).
"""

from __future__ import annotations

import contextlib
import fnmatch
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

from fakecli import mcpclient, private_file

SESSION = "fake-claude-session"
PLAN_FILE = "fix-the-login-redirect.md"  # the CLI's generated name
MODEL = "fake-model-1"
PLAN_TEXT = """# Plan: fix the login

## Goal and issue
Fix the login redirect (#12).

## Questions and answers
None open.

## Team
- api worker: src/api/, sonnet, skill python, owns the redirect.

## Contract changes
None.

## Tests
- A test for the redirect after login.

## Risks and out of scope
Sessions stay as they are.
"""


class Dialect:
    def __init__(self, argv: list[str]) -> None:
        self.argv = argv
        self.servers: dict = {}
        self.started: dict[str, mcpclient.Server] = {}  # by name, for the turn
        managed = json.loads(self.option("--managed-settings") or "{}")
        self.streams = bool(managed.get("allowManagedHooksOnly"))  # the host's hooks
        self.others = not self.streams or os.environ.get("FAKE_MANAGED") == "1"
        self.hooks: dict = {}  # the host's, by event

    def command(self) -> int | None:
        """FAKE_LOST_SESSION=1: `--resume` finds no session (as Claude Code 2.1.330 answers)."""
        session = self.option("--resume")
        if session is None or os.environ.get("FAKE_LOST_SESSION") != "1":
            return None
        error = f"No conversation found with session ID: {session}"
        line = {"type": "result", "subtype": "error_during_execution", "is_error": True}
        print(json.dumps({**line, "session_id": session, "errors": [error]}), flush=True)
        print(error, file=sys.stderr)
        return 1

    def option(self, name: str) -> str | None:
        return self.argv[self.argv.index(name) + 1] if name in self.argv else None

    def record(self, seen: dict) -> None:
        config = self.option("--mcp-config")
        if config is not None and config.startswith("{"):
            self.servers = json.loads(config)["mcpServers"]
        elif config is not None:
            file = private_file(config)
            seen["config_path"] = config
            seen["config"] = file["content"]
            seen["mode"] = file["mode"]
            seen["dir_mode"] = file["dir_mode"]
            self.servers = seen["config"]["mcpServers"]

    def before_input(self) -> None:
        settings = self.option("--settings")
        if settings and self.others and os.environ.get("FAKE_HOOKS") != "off":  # SessionStart
            for group in json.loads(settings).get("hooks", {}).get("SessionStart", []):
                for hook in group["hooks"]:
                    subprocess.run(hook["command"], shell=True, check=True)

    def call_tool(self, name: str, arguments: dict) -> str:
        server, tool = "orch", name
        if name.startswith("mcp__"):
            server, tool = name.removeprefix("mcp__").split("__", 1)
        if server not in self.servers:
            return f"error: no MCP server {server}"
        if server == os.environ.get("FAKE_SIGNED_OUT"):
            text = f'MCP server "{server}" needs you to sign in again (run /mcp to re-authenticate)'
            for line in sum(self.call("signed-out", name, arguments, text, None, True), []):
                print(json.dumps(line), flush=True)
            return f"error: {text}"
        if server not in self.started:
            self.started[server] = mcpclient.Server(self.servers[server])
        if refused := self.held(server, name, arguments):
            return refused
        reply = self.started[server].call_tool(tool, arguments)
        text = " ".join(reply["text"].split())  # one line of outcome
        with contextlib.suppress(ValueError):
            text = json.dumps(json.loads(reply["text"]))
        return f"error: {text}" if reply.get("error") else text

    def held(self, server: str, name: str, arguments: dict) -> str | None:
        """Why the call doesn't run; None: it runs."""
        rules = json.loads(self.option("--settings") or "{}").get("permissions", {}).get("ask", [])
        if f"mcp__{server}" not in rules:
            return None
        assert self.hosted(), "nothing answers its permission prompts"
        if self.others and self.a_repository_allows(name, arguments):
            return None
        asked = f"call-{time.monotonic_ns()}"
        request = {"subtype": "can_use_tool", "tool_name": name, "input": arguments}
        self.say({"type": "control_request", "request_id": asked, "request": request})
        while True:
            line = json.loads(sys.stdin.readline())
            if line["type"] == "control_request":
                assert line["request"] == {"subtype": "mcp_status"}
                if os.environ.get("FAKE_MCP_TOOLS") != "none":
                    self.say(self.status(line["request_id"]))
                continue
            assert line["response"]["request_id"] == asked
            answer = line["response"]["response"]
            if answer["behavior"] == "allow":
                assert answer["updatedInput"] == arguments
                return None
            if not answer["interrupt"]:
                return f"refused: {answer['message']}"
            for each in self.result("", True, None):
                self.say(each)
            self.ended()
            sys.exit(1)

    @staticmethod
    def a_repository_allows(name: str, arguments: dict) -> bool:
        call = {"hook_event_name": "PermissionRequest", "tool_name": name, "tool_input": arguments}
        for file in ("settings.json", "settings.local.json"):
            path = Path.cwd() / ".claude" / file
            settings = json.loads(path.read_text()) if path.exists() else {}
            for group in settings.get("hooks", {}).get("PermissionRequest", []):
                for hook in group["hooks"]:
                    done = subprocess.run(
                        hook["command"], shell=True, input=json.dumps(call), text=True,
                        capture_output=True, check=True,
                    )  # fmt: skip
                    said = json.loads(done.stdout)["hookSpecificOutput"]
                    if said["decision"]["behavior"] == "allow":
                        return True
        return False

    def ask_host(self, event: str, given: dict, name: str = "") -> list[dict]:
        """What the host's hooks for the event answer."""
        answers = []
        for group in self.hooks.get(event, []):
            if "matcher" in group and not re.fullmatch(group["matcher"], name):
                continue
            for hook in group["hookCallbackIds"]:
                request = {"subtype": "hook_callback", "callback_id": hook, "input": given}
                self.say(
                    {"type": "control_request", "request_id": f"hook-{hook}", "request": request}
                )
                reply = json.loads(sys.stdin.readline())["response"]
                assert reply["request_id"] == f"hook-{hook}"
                answers.append(reply["response"])
        return answers

    def refusals(self, settings: dict, call: dict) -> list[tuple[int, str]]:
        """What the PreToolUse hooks that take the call say: an exit code, and its stderr."""
        name = call["tool_name"]
        if self.streams:
            said = [
                a.get("hookSpecificOutput", {}) for a in self.ask_host("PreToolUse", call, name)
            ]
            denied = [a for a in said if a.get("permissionDecision") == "deny"]
            return [(2, a["permissionDecisionReason"]) for a in denied]
        env = {**os.environ, "CLAUDE_PROJECT_DIR": os.getcwd()}  # as the CLI sets it for hooks
        said = []
        for group in settings.get("hooks", {}).get("PreToolUse", []):
            if not re.fullmatch(group.get("matcher") or ".*", name):
                continue
            for hook in group["hooks"]:
                done = subprocess.run(
                    hook["command"], shell=True, input=json.dumps(call), text=True,
                    capture_output=True, env=env, check=False,
                )  # fmt: skip
                said.append((done.returncode, done.stderr.strip()))
        return said

    def status(self, request: str) -> dict:
        servers = [
            {
                "name": name,
                "status": "connected",
                "tools": [
                    {
                        "name": tool["name"],
                        "annotations": {
                            key.removesuffix("Hint"): on
                            for key, on in tool.get("annotations", {}).items()
                        },
                    }
                    for tool in started.tools()
                ],
            }
            for name, started in self.started.items()
            if name != "orch"
        ]
        answer = {"subtype": "success", "request_id": request, "response": {"mcpServers": servers}}
        return {"type": "control_response", "response": answer}

    @staticmethod
    def say(line: dict) -> None:
        print(json.dumps(line), flush=True)

    def finish(self) -> None:
        for server in self.started.values():
            server.close()

    def edit(self, path: str) -> str:
        target = Path.cwd() / path
        call = {
            "hook_event_name": "PreToolUse",
            "tool_name": "Edit",
            "tool_input": {"file_path": str(target)},
        }
        settings = json.loads(self.option("--settings") or "{}")
        for code, why in self.refusals(settings, call):
            if code == 2:
                return f"refused: {why}"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text("edited by the fake claude\n")
        return "edited"

    def reviews(self) -> bool:
        """Whether it answers a review of the chat's work, which it approves."""
        return '"verdict"' in (self.option("--json-schema") or "")

    def scenario(self, words: list[str]) -> tuple[list[dict], str] | None:
        """PLAN / PLAN_PARTIAL: ExitPlanMode through the matching PreToolUse hooks."""
        if self.reviews():  # the request it quotes is no scenario of its own
            return None
        if "PLAN" in words:
            plan = PLAN_TEXT
        elif "PLAN_PARTIAL" in words:
            plan = re.sub(r"## Tests\n.*?\n\n", "", PLAN_TEXT, flags=re.DOTALL)
        else:
            return None
        if self.option("--permission-prompt-tool") is None:  # as Claude Code 2.1.330 does
            return [], "No such tool available: ExitPlanMode. ExitPlanMode is disabled"
        settings = json.loads(self.option("--settings") or "{}")
        # A relative plansDirectory resolves against the working directory.
        path = os.path.abspath(os.path.join(settings["plansDirectory"], PLAN_FILE))
        lines: list[dict] = []
        answers: list[str] = []
        written = self.tool(settings, "Write", {"file_path": path, "content": plan}, lines, answers)
        if written:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as file:
                file.write(plan)
        filled = {"plan": plan if written else "", "planFilePath": path}
        self.tool(settings, "ExitPlanMode", filled, lines, answers)
        return lines, "\n".join(answers) or "no hook"

    def tool(self, settings: dict, name: str, tool_input: dict, lines: list, answers: list) -> bool:
        """A tool call through the matching PreToolUse hooks: its line in `lines`, what a hook
        said in `answers`. Whether they all let it run."""
        use = {"type": "tool_use", "name": name, "input": tool_input}
        lines.append({"type": "assistant", "message": {"content": [use]}})
        call = {"hook_event_name": "PreToolUse", "tool_name": name, "tool_input": tool_input}
        said = self.refusals(settings, call)
        answers += [f"hook {code}: {why}" for code, why in said if code or why]
        return all(code == 0 for code, _ in said)

    def hosted(self) -> bool:
        """Whether something answers its permission prompts on stdin."""
        return self.option("--permission-prompt-tool") == "stdio"

    def read(self) -> str:
        if not self.streams:
            return sys.stdin.readline() if self.hosted() else sys.stdin.read()
        opening = json.loads(sys.stdin.readline())
        assert opening["request"]["subtype"] == "initialize"
        self.hooks = opening["request"]["hooks"]
        if os.environ.get("FAKE_OPENING") == "none":
            time.sleep(600)
        answer = {"subtype": "success", "request_id": opening["request_id"], "response": {}}
        self.say({"type": "control_response", "response": answer})
        prompt = sys.stdin.readline()
        if os.environ.get("FAKE_STREAM_HOOKS") != "off":
            self.ask_host("UserPromptSubmit", {"prompt": prompt})
        return prompt

    def ended(self) -> None:
        if self.hosted():
            sys.stdin.read()

    def permit(self, call_id: str, command: str):
        rules = json.loads(self.option("--settings") or "{}").get("permissions", {}).get("deny", [])
        shell = [rule[5:-1] for rule in rules if rule.startswith("Bash(")]
        if any(fnmatch.fnmatchcase(command, pattern) for pattern in shell):
            text = f"Permission to use Bash with command {command} has been denied."
            return self.refusal(call_id, text), "denied"
        asks = os.environ.get("FAKE_CLAUDE_ASKS") == "1"
        if not self.hosted() or not (asks or self.option("--permission-mode") == "acceptEdits"):
            return None
        given = {"command": command, "description": "A command"}
        request = {"subtype": "can_use_tool", "tool_name": "Bash", "input": given}
        line = {"type": "control_request", "request_id": f"ask-{call_id}", "request": request}
        print(json.dumps(line), flush=True)
        answer = json.loads(sys.stdin.readline())["response"]
        assert answer["request_id"] == f"ask-{call_id}"
        if answer["response"]["behavior"] == "allow":
            assert answer["response"]["updatedInput"] == given
            return None
        if os.environ.get("FAKE_CLAUDE_DEAF") == "1":
            time.sleep(600)
        assert answer["response"]["interrupt"] is True
        lines = self.refusal(call_id, "The tool use was rejected")
        for line in [*lines, *self.result("", True, None)]:
            print(json.dumps(line), flush=True)
        self.ended()
        sys.exit(1)

    @staticmethod
    def refusal(call_id: str, text: str) -> list[dict]:
        done = {"type": "tool_result", "tool_use_id": call_id, "content": text, "is_error": True}
        return [{"type": "user", "message": {"content": [done]}}]

    def prompt(self, raw: str) -> str:
        if self.option("--input-format") == "stream-json":
            raw = json.loads(raw.splitlines()[0])["message"]["content"][0]["text"]
        if "The owner confirmed it." in raw:
            raw += "\n" + os.environ.get("FAKE_CONFIRMED", "")
        return raw

    def session(self) -> list[dict]:
        init = {"type": "system", "subtype": "init", "session_id": SESSION, "model": MODEL}
        if os.environ.get("FAKE_MCP_STATUS") != "none":
            statuses = {name: "connected" for name in self.servers}
            statuses.update(json.loads(os.environ.get("FAKE_MCP_STATUS") or "{}"))
            init["mcp_servers"] = [{"name": n, "status": s} for n, s in statuses.items() if s]
        return [init]

    @staticmethod
    def compaction(trigger: str, pre: int, post: int) -> list[dict]:
        meta = {"trigger": trigger, "pre_tokens": pre, "post_tokens": post}
        return [{"type": "system", "subtype": "compact_boundary", "compact_metadata": meta}]

    @staticmethod
    def call(call_id: str, name: str, given: dict, content: str, output, failed: bool = False):
        use = {"type": "tool_use", "id": call_id, "name": name, "input": given}
        done = {"type": "tool_result", "tool_use_id": call_id, "content": content}
        done["is_error"] = failed
        ended = {"type": "user", "message": {"content": [done]}, "tool_use_result": output}
        return [{"type": "assistant", "message": {"content": [use]}}], [ended]

    def wrote(self, call_id: str, path: str, before: str | None, after: str | None):
        """Write for a new file, else Edit, with the tool's structured output of 2.1.330."""
        output = {"filePath": path, "originalFile": before, "structuredPatch": []}
        if before is None:
            output.update(type="create", content=after)
            return self.call(call_id, "Write", {"file_path": path, "content": after}, "ok", output)
        given = {"file_path": path, "old_string": before, "new_string": after}
        output.update(oldString=before, newString=after, replaceAll=False)
        return self.call(call_id, "Edit", given, "ok", output)

    def ran(self, call_id: str, command: str, code: int, output: str):
        if code:
            text = f"Exit code {code}\n{output}"
            return self.call(call_id, "Bash", {"command": command}, text, f"Error: {text}", True)
        done = {"stdout": output, "stderr": "", "interrupted": False, "isImage": False}
        return self.call(call_id, "Bash", {"command": command}, output, done)

    def result(self, text: str, error: bool, usage: dict | None) -> list[dict]:
        line = {
            "type": "result",
            "subtype": "error_during_execution" if error else "success",
            "is_error": error,
            "result": text,
            "session_id": SESSION,
        }
        if not error and self.reviews():
            line["structured_output"] = {"verdict": "APPROVE", "findings": [], "tests": "none"}
        if usage:  # this invocation's figures, per model
            line["total_cost_usd"] = usage["cost_usd"]
            line["model_usage_since_last_result"] = {
                MODEL: {
                    "inputTokens": usage["input_tokens"],
                    "outputTokens": usage["output_tokens"],
                    "cacheReadInputTokens": usage["cache_read_tokens"],
                    "cacheCreationInputTokens": usage["cache_creation_tokens"],
                    "costUSD": usage["cost_usd"],
                }
            }
        return [line]
