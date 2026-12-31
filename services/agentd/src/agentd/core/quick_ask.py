"""A small question of cuadrilla's own, such as a chat's title (chat_titles.py) or a pull request's
description (new_pull.py), answered by the cheap model of a program you use (`quick_turn` of its
provider). It is asked once, without tools, in a folder with nothing in it.
"""

from __future__ import annotations

import dataclasses
import os
import sys
import tempfile
from pathlib import Path

from .. import config, loadout, owner, preview, providers, roles
from ..models import Agent, Project
from ..providers.base import QuickTurn, RunContext, turn_stream
from ..providers.locate import run_cli
from ..redact import redact


def turn_of(provider: str) -> QuickTurn | None:
    """How the program answers one; None: it names no cheap model."""
    return getattr(providers.get(provider), "quick_turn", None)


def ask(
    provider_name: str,
    role: str,
    project: Project | None,
    prompt: str,
    *,
    what: str,
    about: str,
    seconds: float,
) -> str:
    """The answer; "" when the program can't, or its turn failed (the log says why). `what`: the
    kind of answer (`title`), which names its folder; `about`: whose it is. Raises
    subprocess.TimeoutExpired."""
    quick = turn_of(provider_name)
    if quick is None:
        return ""
    provider = providers.get(provider_name)
    path = project.path if project else None
    # The user's own settings of what an agent loads (how it logs in may be among them), with
    # nothing that acts.
    loads = dataclasses.replace(
        loadout.resolve(roles.load(role, path), path),
        tools=(),
        strict_mcp=True,
        slash_commands=False,
        memory=False,
    )
    folder = config.private_work_dir(f"{what}s")
    asker = Agent(
        id=f"{what}-{about}",
        project=None,
        name=what,
        role=role,
        provider=provider_name,
        cwd=str(folder),
        permission=quick.permission,
    )
    with tempfile.TemporaryDirectory(prefix=f"orch-{what}-") as scratch:
        invocation = provider.invocation(
            RunContext(
                agent=asker,
                prompt=prompt,
                system_prompt="",
                scratch=Path(scratch),
                model=quick.model,
                effort=quick.effort,
                loadout=loads,
            )
        )
        dropped = {*invocation.unset_env, preview.SECRET_ENV, owner.ENV}
        env = {key: value for key, value in os.environ.items() if key not in dropped}
        env |= {**invocation.env, **config.turn_env()}
        code, out, err = run_cli(invocation.argv, seconds, invocation.stdin, env, folder)
    stream = turn_stream(provider)
    events = [event for line in out.splitlines() if line.strip() for event in stream.feed(line)]
    events += stream.finish(code)
    results = [event for event in events if event.kind == "result"]
    if code or not results or any(event.is_error for event in events):
        said = next((event.text for event in events if event.is_error and event.text), err)
        print(f"no {what} for {about}: exit {code}: {redact(said)[-500:]}", file=sys.stderr)
        return ""
    texts = [event.text for event in events if event.kind == "text"]
    return results[-1].text or (texts[-1] if texts else "")
