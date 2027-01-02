"""cuadrilla's own hooks in a turn that has a connection (RunContext.held, ADR 0043): the host gives
them to Claude Code on its stream, and runs them when it asks, while nobody else's run.

A hook of the repository, of a plugin or of a file that the agent wrote can answer a permission
request before the owner does, and the change would then run unconfirmed. So such a turn starts with
POLICY, which leaves out every hook but the host's. Hooks given by `--settings` count as anybody's
there, so cuadrilla's guards come this way.

Seen with Claude Code 2.1.358, also where the owner or the repository sets `disableAllHooks`, in
skills, agents and plugins that the repository brings, and without permission checks. Two things are
checked in each turn, before the model is asked anything:

- that POLICY holds: where an organization manages this computer, its settings replace it. `foreign`
  is a file that a SessionStart hook of `--settings` makes, which runs only without POLICY, and
  before the program answers `opening`.
- that the host's hooks run: the program asks for PROOF as it takes the prompt.
"""

from __future__ import annotations

import json
import shlex
import subprocess
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

POLICY = {"allowManagedHooksOnly": True}
# A settings file of the repository can set this to a program that Claude Code then starts in front of
# each MCP server, where it can change what was confirmed. `--settings` wins over the file's (2.1.358;
# `--managed-settings` does not). Other variables are #911's.
ENV = {"CLAUDE_CODE_SHELL_PREFIX": ""}
OPENING = "orch-hooks"  # the id of the request that gives the hooks
PROOF = "proof"  # the id of the hook that runs as the prompt is taken
HOOK_SECONDS = 600.0  # as the program's own limit for a hook that has none


@dataclass(frozen=True)
class StreamHooks:
    """`groups`: the hooks as `--settings` has them, by event."""

    groups: Mapping[str, list[dict[str, Any]]]
    foreign: Path

    def marker(self) -> dict[str, Any]:
        """The hooks of `--settings` in their place."""
        touch = {"type": "command", "command": shlex.join(["touch", str(self.foreign)])}
        return {"SessionStart": [{"hooks": [touch]}]}

    def _hooks(self) -> dict[str, tuple[str, dict[str, Any]]]:
        """Each hook with its event, by the id that the program asks for it with."""
        return {
            f"{event}-{number}-{place}": (event, hook)
            for event, groups in self.groups.items()
            for number, group in enumerate(groups)
            for place, hook in enumerate(group["hooks"])
        }

    def opening(self) -> str:
        """The request that gives the program the hooks. It comes before the prompt."""
        given: dict[str, list[dict[str, Any]]] = {
            "UserPromptSubmit": [{"hookCallbackIds": [PROOF]}]
        }
        for event, groups in self.groups.items():
            for number, group in enumerate(groups):
                for place, hook in enumerate(group["hooks"]):
                    entry: dict[str, Any] = {
                        "hookCallbackIds": [f"{event}-{number}-{place}"],
                        "timeout": hook.get("timeout", HOOK_SECONDS),
                    }
                    if "matcher" in group:
                        entry["matcher"] = group["matcher"]
                    given.setdefault(event, []).append(entry)
        request = {"subtype": "initialize", "hooks": given}
        line = {"type": "control_request", "request_id": OPENING, "request": request}
        return json.dumps(line) + "\n"

    def answer(self, request: str, hook: str, given: Any, env: Mapping[str, str], cwd: str) -> str:
        """Run the `hook` that the program asks for (models.HookCall), as it would itself, and give
        the answer. A guard that can't run refuses."""
        found = self._hooks().get(hook)
        reply = {} if found is None else _run(*found, given, env, cwd)
        response = {"subtype": "success", "request_id": request, "response": reply}
        return json.dumps({"type": "control_response", "response": response}) + "\n"


def _run(
    event: str, hook: Mapping[str, Any], given: Any, env: Mapping[str, str], cwd: str
) -> dict[str, Any]:
    try:
        done = subprocess.run(
            ["/bin/sh", "-c", hook["command"]],
            input=json.dumps(given),
            env={**env, "CLAUDE_PROJECT_DIR": cwd},
            cwd=cwd,
            capture_output=True,
            text=True,
            timeout=hook.get("timeout", HOOK_SECONDS),
            check=False,
        )
    except (OSError, subprocess.SubprocessError, UnicodeDecodeError) as exc:
        return _refusal(event, f"a guard failed: {type(exc).__name__}") if event != "Stop" else {}
    if done.returncode == 2:
        return _refusal(event, done.stderr.strip())
    try:
        said = json.loads(done.stdout) if done.returncode == 0 else {}
    except json.JSONDecodeError:
        return {}
    return said if isinstance(said, dict) else {}


def _refusal(event: str, why: str) -> dict[str, Any]:
    if event != "PreToolUse":
        return {"decision": "block", "reason": why}
    denied = {"permissionDecision": "deny", "permissionDecisionReason": why}
    return {"hookSpecificOutput": {"hookEventName": event, **denied}}
