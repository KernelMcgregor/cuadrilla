"""Sets up a turn's worktrees before an agent may write in them (ADR 0043): runs the command the
owner confirmed for each repository (worktree_setup.py), with the chat's environment and a time
limit, and keeps what it printed.

The worktrees get their env files first (env_files.py), which a command may need.

The runner calls `before_turn` in front of every turn, whatever made the worktree: the first turn,
one that brought it back, a repository cloned in since. What tells that there is nothing to do is a
mark in the worktree's own git directory, which goes with the worktree, and holds what the setup
was for (worktree_setup.key_of): another command, or a lockfile that a merge changed, runs it again.

When it fails, the lead's turn starts all the same, told so, to find out why and ask the owner. Any
other agent's turn is refused: its error reaches the lead. The owner can have it tried again or
skipped; either is a message to the lead, whose next turn acts on it."""

from __future__ import annotations

import contextlib
import fcntl
import os
import re
import time
from collections.abc import Iterator
from dataclasses import replace
from pathlib import Path
from typing import Any, Protocol

from .. import (
    chat_ports,
    config,
    devserver,
    done_rounds,
    git,
    owner,
    preview,
    repo_trees,
    task_workflow,
)
from .. import worktree_setup as setups
from ..env_files import hide
from ..errors import OrchestratorError
from ..models import Agent, Project, Run
from ..providers import locate
from ..redact import redact
from ..store import Store, now
from ..worktree_setup import AGAIN, FAILED, READY, RUNNING, SKIPPED, STOPPED, Setup
from . import commands, env_files, steps

SETUP_SECONDS = 900.0
TAIL_LINES, TAIL_CHARS = 12, 2000
OUTPUT_CHARS = 200_000  # of a setup's output, the last ones, as the chat shows it
MARK, LOCK = "orch-setup", "orch-setup.lock"  # in the worktree's git directory
RETRY, SKIP = "retry", "skip"
_ANSI = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)")


class NotSetUp(Exception):
    """An agent's worktree could not be set up, so its turn must not start."""


class Facade(Protocol):
    """What these functions use of the facade (they are its methods)."""

    store: Store

    def project(self, name: str) -> Project: ...

    def chat_lead(self, project_name: str, chat_id: str) -> Agent: ...

    def send(self, agent_id: str, message: str) -> Run: ...


# -- before a turn ---------------------------------------------------------------------


def before_turn(
    store: Store,
    run: Run,
    agent: Agent,
    project: Project | None,
    trees: list[repo_trees.Tree],
    compact: bool = False,
) -> str:
    """Set up the worktrees the turn works in, where that is due. Returns what the agent is to be
    told of it, '' for nothing. Raises NotSetUp, and GitError."""
    if project is None or compact or agent.plan_state or steps.reads_only(store, agent):
        return ""  # it writes no files: the first turn that may sets them up
    for note in env_files.place(store, agent, project):
        store.add_event(run.id, agent.id, "info", note)
    secrets = env_files.files_in(store, agent, project)
    wanted = setups.confirmed(store, project.name)
    lead = task_workflow.lead_of(store, agent)
    leads = lead is None or lead.id == agent.id
    told, failed, known = [], [], []
    for number, (repo, path, owner_id) in enumerate(_places(store, agent, project, trees), 1):
        before = setups.of_tree(store, owner_id, repo)
        command = wanted.get(repo, "")
        setup = _ensure(store, run, agent, owner_id, repo, path, command, number, leads, secrets)
        if setup is None:
            continue
        if setup.state == FAILED:
            (failed if setup.run_id == run.id else known).append(setup)
        elif setup.state == READY and before and before.state in (FAILED, AGAIN):
            told.append(f"The setup of `{repo or project.name}` works now: `{setup.command}`.")
    if failed and not leads:
        raise NotSetUp(_refusal(project, failed))
    if failed:
        told.append(_told(project, failed))
    told += [_still(project, each) for each in known]
    return "\n\n".join(told)


def _places(
    store: Store, agent: Agent, project: Project, trees: list[repo_trees.Tree]
) -> list[tuple[str, Path, str]]:
    """The worktrees of the turn: (repository, path, the agent whose it is). Never the owner's own
    checkout."""
    if not project.git:
        return [(tree.name, tree.path, tree.agent_id) for tree in trees if tree.path.is_dir()]
    here = Path(agent.cwd)
    if here.resolve() == Path(project.path).resolve():  # which may be a worktree of the owner's
        return []
    try:
        if git.git_dir(here) == git.common_dir(here).resolve():
            return []
    except git.GitError, OSError:
        return []
    team = store.list_agents(project.name)
    owns = (each.id for each in team if each.owns_worktree and each.cwd == agent.cwd)
    return [("", here, next(owns, agent.id))]


@contextlib.contextmanager
def _alone(folder: Path) -> Iterator[None]:
    """One setup of a worktree at a time: agents that share it may start at once."""
    with open(folder / LOCK, "w") as file:
        fcntl.flock(file, fcntl.LOCK_EX)
        yield


def _ensure(
    store: Store,
    run: Run,
    agent: Agent,
    owner_id: str,
    repo: str,
    path: Path,
    command: str,
    number: int,
    leads: bool,
    secrets: list[Path],
) -> Setup | None:
    """The setup of the worktree, run now when it is due; None: there is no command for it.
    `leads`: no other agent would hear of a refusal; `secrets`: the env files, whose values it may
    print."""
    if not command:
        setups.forget(store, owner_id, repo)
        return None
    folder = git.git_dir(path)
    with _alone(folder):
        key = setups.key_of(path, command)
        last = setups.of_tree(store, owner_id, repo)
        mark = folder / MARK
        if last and last.key == key and _read(mark).strip() == key:
            if last.state in (READY, SKIPPED):
                return last
            # Tried again when the owner says so or something changed, not with every message. But
            # a lead that starts another agent here may have put it right.
            if last.state == FAILED and leads:
                return last
        chat = chat_ports.chat_id(store, agent.id) or agent.id
        log = config.run_dir(run.id) / f"setup-{number}.log"
        setup = Setup(
            owner_id, chat, repo, run.id, key, command, RUNNING, now(), None, None, "", str(log)
        )
        if setups.skipped(store, chat, repo, key):
            setup = replace(setup, state=SKIPPED, seconds=0.0)
        else:
            setup = _run(store, run, agent, setup, path, log, secrets)
        setups.put(store, setup)
        mark.write_text(key)
        return setup


def _run(
    store: Store, run: Run, agent: Agent, setup: Setup, path: Path, log: Path, secrets: list[Path]
) -> Setup:
    setups.put(store, setup)
    where = f" in {setup.repo}" if setup.repo else ""
    store.add_event(run.id, agent.id, "info", f"setting up the worktree{where}: {setup.command}")
    began = time.monotonic()
    try:
        code = commands.run_command(
            setup.command, str(path), log, SETUP_SECONDS, _environment(store, agent)
        )
        why = None if code == 0 else f"exit {code}"
        if code is None:
            why = f"took over {SETUP_SECONDS / 60:g} minutes"
    except OSError as exc:
        why = f"could not run: {exc}"
    except BaseException:  # the turn was stopped: the next one starts over
        setups.put(store, replace(setup, state=STOPPED, seconds=time.monotonic() - began))
        raise
    finally:
        _without(log, secrets)
    took = time.monotonic() - began
    if why is None:
        store.add_event(run.id, agent.id, "info", f"set up the worktree{where} in {took:.0f} s")
        return replace(setup, state=READY, seconds=took)
    tail = _tail(log)
    text = f"the setup of the worktree{where} failed ({why}): {setup.command}\n{tail}".strip()
    store.add_event(run.id, agent.id, "error", text)
    return replace(setup, state=FAILED, seconds=took, why=why, tail=tail)


def _environment(store: Store, agent: Agent) -> dict[str, str]:
    """The chat's (its ports), without what is the service's own: its secrets, the mark of the
    turn, and the Python environment it runs in, which an installer would install into."""
    hidden = {preview.SECRET_ENV, owner.ENV, devserver.TURN_ENV, "VIRTUAL_ENV"}
    env = {key: value for key, value in os.environ.items() if key not in hidden}
    env |= chat_ports.environment(store, agent.id)
    env["PATH"] = locate.search_path(env.get("PATH"))
    return env


def _read(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def _without(log: Path, secrets: list[Path]) -> None:
    """Take the values of the env files out of what the command printed."""
    text = _read(log)
    if (hidden := hide(text, secrets)) != text:
        log.write_text(hidden, encoding="utf-8")


def _plain(text: str) -> str:
    """The output as a terminal would leave it: no colours, and of a line that was drawn over and
    over its last state; without tokens of known formats."""
    lines = _ANSI.sub("", text).replace("\r\n", "\n").split("\n")
    return redact("\n".join(line.rstrip("\r").rpartition("\r")[2].rstrip() for line in lines))


def _tail(log: Path) -> str:
    lines = [line for line in _plain(_read(log)).split("\n") if line.strip()]
    return "\n".join(lines[-TAIL_LINES:])[-TAIL_CHARS:]


def _listed(project: Project, failed: list[Setup]) -> str:
    return "\n\n".join(
        f"`{each.repo or project.name}`: `{each.command}` failed ({each.why})."
        + (f" Its last lines:\n\n```\n{each.tail}\n```" if each.tail else " It printed nothing.")
        + f"\n\nAll of its output: `{each.log}`"
        for each in failed
    )


ASK = (
    "find out why, tell the user what is wrong and ask with `request_decision` how to go on, with"
    " what you would do about it as the first option."
)


def _told(project: Project, failed: list[Setup]) -> str:
    return (
        "## The worktree isn't set up\n"
        "Do this before anything else, and start no other agent in it:"
        f" {ASK} The user sees in the chat that it failed.\n\n{_listed(project, failed)}"
    )


def _still(project: Project, setup: Setup) -> str:
    """What a lead is told in the turns after the one that found out."""
    return (
        f"The worktree of `{setup.repo or project.name}` was not set up: `{setup.command}` failed"
        f" ({setup.why}). Don't ask again what the user has answered. It is tried again once"
        " another lockfile is committed in it, before another agent's turn there, or when the user"
        f" chooses Try again in the chat. Its output: `{setup.log}`"
    )


def _refusal(project: Project, failed: list[Setup]) -> str:
    """The error of the turn, which its lead gets."""
    return (
        "The worktree could not be set up, so this agent's turn did not start. Its lead should"
        f" {ASK} The setup is tried again when this agent gets another message.\n\n"
        f"{_listed(project, failed)}"
    )


# -- what a chat shows, and the owner's answer -----------------------------------------


def unanswered(store: Store) -> dict[str, list[str]]:
    """The repositories whose setup failed, by chat, while the owner has written nothing to its
    lead since: an answer, or any other message of theirs, says how to go on."""
    found: dict[str, set[str]] = {}
    for setup in setups.failed(store):
        if not done_rounds.owner_wrote(store, setup.chat_id, setup.run_id):
            found.setdefault(setup.chat_id, set()).add(setup.repo)
    return {chat: sorted(repos) for chat, repos in found.items()}


def _shown(store: Store, chat_id: str) -> list[Setup]:
    """One setup per repository of the chat: one that failed, else the last one."""
    chosen: dict[str, Setup] = {}
    for setup in setups.of_chat(store, chat_id):
        if setup.state == RUNNING and not _active(store, setup.run_id):
            setup = replace(setup, state=STOPPED)  # its runner is gone
        held = chosen.get(setup.repo)
        if held is None or held.state != FAILED or setup.state == FAILED:
            chosen[setup.repo] = setup
    return list(chosen.values())


def _active(store: Store, run_id: int) -> bool:
    run = store.get_run(run_id)
    return run is not None and run.status.active


def chat_setup(orch: Facade, project_name: str, chat_id: str) -> dict[str, Any]:
    """{run, repos}. `repos`: how setting up the chat's worktree of each repository went, by name:
    [{repo, name, command, state, seconds, why, tail, agent_id, started_at}]. `repo`: '' for the
    project's only one, `name`: what to call it; `state`: running, ready, failed, skipped, stopped
    (it starts over with the next turn) or again (so it does, as the owner asked); `tail`: the last
    lines of one that failed; `agent_id`: whose worktree it is. `run`: the turn the last of them
    ran before, null while there is none."""
    project, lead = orch.project(project_name), orch.chat_lead(project_name, chat_id)
    shown = _shown(orch.store, lead.id)
    return {
        "run": max((each.run_id for each in shown), default=None),
        "repos": [
            {
                "repo": each.repo,
                "name": each.repo or project.name,
                "command": each.command,
                "state": each.state,
                "seconds": each.seconds,
                "why": each.why,
                "tail": each.tail,
                "agent_id": each.agent_id,
                "started_at": each.started_at,
            }
            for each in shown
        ],
    }


def chat_setup_output(
    orch: Facade, project_name: str, chat_id: str, repo: str = ""
) -> dict[str, Any]:
    """All that the setup of the chat's worktree of `repo` printed: {text, cut}, `cut` when only
    its end is given."""
    project, lead = orch.project(project_name), orch.chat_lead(project_name, chat_id)
    setup = next((each for each in _shown(orch.store, lead.id) if each.repo == repo), None)
    if setup is None:
        raise OrchestratorError("nothing was set up there")
    text = _read(Path(setup.log))
    if worker := orch.store.get_agent(setup.agent_id):  # one that still runs may print a value
        text = hide(text, env_files.files_in(orch.store, worker, project))
    text = _plain(text)
    return {"text": text[-OUTPUT_CHARS:], "cut": len(text) > OUTPUT_CHARS}


def answer_chat_setup(orch: Facade, project_name: str, chat_id: str, answer: Any) -> dict[str, Any]:
    """The owner's answer to what failed: `retry` runs it again before the next turn in that
    worktree, `skip` leaves it as it is, in the chat's other worktrees too, until the command or a
    lockfile changes. The lead gets it as a message. Returns chat_setup."""
    if answer not in (RETRY, SKIP):
        raise OrchestratorError(f"'answer' must be {RETRY} or {SKIP}")
    store = orch.store
    project, lead = orch.project(project_name), orch.chat_lead(project_name, chat_id)
    failed = [each for each in setups.of_chat(store, lead.id) if each.state == FAILED]
    if not failed:
        raise OrchestratorError("no setup of this chat failed")
    state = AGAIN if answer == RETRY else SKIPPED
    moved = [each for each in failed if setups.move(store, each, state)]
    try:
        orch.send(lead.id, _message(store, project, lead, failed, answer))
    except BaseException:
        for each in moved:
            setups.move(store, replace(each, state=state), FAILED)
        raise
    return chat_setup(orch, project.name, lead.id)


def _message(store: Store, project: Project, lead: Agent, failed: list[Setup], answer: str) -> str:
    names = " and ".join(dict.fromkeys(each.repo or project.name for each in failed))
    text = (
        f"Set up {names} again, then go on."
        if answer == RETRY
        else f"Go on without setting up {names}."
    )
    others = [store.get_agent(each.agent_id) for each in failed if each.agent_id != lead.id]
    apart = dict.fromkeys(each.name for each in others if each and each.cwd != lead.cwd)
    return f"{text} Start {', '.join(apart)} again." if apart else text


# -- the project's commands ------------------------------------------------------------


def project_setup(orch: Facade, project_name: str) -> dict[str, Any]:
    """{project, repos: [{repo, name, command, confirmed, found, found_in}]}: for each repository
    the command that sets up its worktrees, '' for none. Until it is `confirmed` it is only what was
    `found` in the files `found_in`, and doesn't run. No repos: the folder has no Git."""
    project = orch.project(project_name)
    kept = setups.confirmed(orch.store, project.name)
    views = []
    for repo, path in setups.repos(project).items():
        found, files = setups.detect(path)
        views.append(
            {
                "repo": repo,
                "name": repo or project.name,
                "command": kept.get(repo, found),
                "confirmed": repo in kept,
                "found": found,
                "found_in": files,
            }
        )
    return {"project": project.name, "repos": views}


def confirm_project_setup(
    orch: Facade, project_name: str, repo: Any, command: Any, proof: str | None = None
) -> dict[str, Any]:
    """Keep `command` as what sets up the worktrees of `repo` ('': nothing; None: find it again);
    returns project_setup. `proof`: as for the run commands (core/run_commands.py): what is kept
    runs on the owner's machine."""
    if not owner.confirmed(proof):
        raise OrchestratorError(f"only the owner confirms what a project runs: {owner.IN_THE_APP}")
    project = orch.project(project_name)
    setups.confirm(orch.store, project, repo, command)
    return project_setup(orch, project.name)
