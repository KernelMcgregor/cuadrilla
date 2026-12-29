"""What each agent of a chat is for and what it did, for the IDE's Team tab: its brief, its latest
result, its commits, the files it changed, how long it worked and what that cost.

The agents of a chat mostly share one worktree and one Git author, so Git alone cannot tell whose
a commit is. The chat's record can (record.py). In this order, a commit is of:

1. the agent whose command printed it (`[branch 1a2b3c4] subject`);
2. for one cuadrilla made itself (core/git_steps.py), the only agent that had edited its files,
   and nobody's when several had;
3. the only agent with a commit command running when it was made that printed none (`git commit
   -q`);
4. the only agent whose structured answer names it.

One that none of these settles, such as the owner's own, is in `other_commits`: no guess.

The commits are those of the chat's worktrees since their base. Once the work has landed there are
none, and the worktree may be gone, so those the record names are then looked up in the
repository: in its base branch or the chat's branch. One that was amended or rebased since is in
neither, and is left out.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Protocol

from .. import git, record, repo_trees
from ..errors import OrchestratorError
from ..models import Agent, Project, Run
from ..store import Store
from ..timeline import AgentRuns
from . import access, chats


class Facade(Protocol):
    """What these functions use of the facade (they are its methods)."""

    store: Store

    def project(self, name: str) -> Project: ...

    def code_commits(self, agent_id: str) -> dict[str, Any]: ...


@dataclass
class _Place:
    """A repository the chat works in: `name` in a folder of several, else None; `tips`: what
    has its commits once they landed."""

    name: str | None
    path: Path
    tips: list[str] = field(default_factory=list)


def chat_team(orch: Facade, project_name: str, chat_id: str) -> dict[str, Any]:
    """{agents, other_commits, truncated, unreadable}. `agents`: the lead first, then in the order
    they were started: {agent_id, name, role, purpose, parent_id, status, archived, owned_paths,
    repos, brief, result, commits, files, worked_seconds, cost_usd}.

    `brief`: the first message it got. `result`: its latest turn that ended, {run_id, status, text,
    answer, error, ended_at}, `answer` as in the chat's record; null: none yet. `commits`, the
    newest first: {sha, author, date, subject, files, repo}. `files`, by path: those it wrote with
    its tools, with the lines of all its edits, and those of its commits: {path, change, added,
    removed}, null where not known. `repos`: in a folder of several repositories, those it changed
    or, before that, owns files in. `worked_seconds`: of all its turns; `cost_usd`: null when none
    reported one. `status`: as in chat_list's `lead`.

    `other_commits`: those that are no agent's, or that cannot be told. `truncated`: a listing of
    commits was cut. `unreadable`: the worktrees whose commits cannot be read, {agent_id, error}."""
    project = orch.project(project_name)
    lead = chats.chat_lead(orch, project.name, chat_id)
    everyone = orch.store.list_agents(project.name)
    below = access.descendants(everyone, lead.id)
    team = [lead, *(agent for agent in everyone if agent.id in below)]
    runs = {agent.id: AgentRuns.read(orch.store, agent.id) for agent in team}
    archived = orch.store.archived(project.name)
    # An agent deleted since is none of the team, so nothing is given to it.
    edits = [each for each in record.edited_files(orch.store, lead.id) if each.agent_id in runs]

    evidence = _Evidence(orch.store, lead.id, runs, edits)
    commits, truncated, unreadable = _commits(orch, project, team, evidence.named())
    whose: dict[str | None, list[dict[str, Any]]] = {}
    for commit in commits:
        whose.setdefault(evidence.agent_of(commit), []).append(commit)

    agents = []
    for agent in team:
        own = whose.get(agent.id, [])
        files = _files([each for each in edits if each.agent_id == agent.id], own)
        owned = json.loads(agent.owned_paths) if agent.owned_paths else None
        turns = runs[agent.id]
        asked = turns.answers()
        agents.append(
            {
                "agent_id": agent.id,
                "name": agent.name,
                "role": agent.role,
                "purpose": agent.purpose,
                "parent_id": None if agent is lead else agent.parent_id,
                "status": turns.state()[0],
                "archived": agent.id in archived,
                "owned_paths": owned,
                "repos": _repos(orch.store, agent, files, owned),
                "brief": asked[0].prompt if asked else None,
                "result": _result(turns),
                "commits": own,
                "files": files,
                "worked_seconds": _worked(turns.runs),
                "cost_usd": turns.totals().cost_usd,
            }
        )
    return {
        "agents": agents,
        "other_commits": whose.get(None, []),
        "truncated": truncated,
        "unreadable": unreadable,
    }


class _Evidence:
    """What the chat's record says of whose each commit is (see the module)."""

    def __init__(
        self,
        store: Store,
        chat_id: str,
        runs: dict[str, AgentRuns],
        edits: list[record.Edited],
    ) -> None:
        self.commands = [c for c in record.commit_commands(store, chat_id) if c.agent_id in runs]
        self.own = record.own_commits(store, chat_id)
        self.claimed = {agent_id: _claims(each.runs) for agent_id, each in runs.items()}
        self.edits = edits

    def named(self) -> list[str]:
        """Every commit the record names, by its id, whole or abbreviated."""
        printed = [sha for command in self.commands for sha in command.made]
        claimed = [sha for shas in self.claimed.values() for sha in shas]
        return list(dict.fromkeys([*printed, *(sha for sha, _ in self.own), *claimed]))

    def agent_of(self, commit: dict[str, Any]) -> str | None:
        sha = commit["sha"]
        for command in reversed(self.commands):
            if _names(command.made, sha):
                return command.agent_id
        noted = next((at for own, at in self.own if sha.startswith(own)), None)
        if noted is not None:
            paths = set(commit["files"])
            before = [each for each in self.edits if each.entry_id < noted]
            return _only({each.agent_id for each in before if each.path in paths})
        # Both times are cut to the second.
        made, second = datetime.fromisoformat(commit["date"]), timedelta(seconds=1)
        at_it = {
            command.agent_id
            for command in self.commands
            if not command.made
            and command.until
            and command.began <= made <= command.until + second
        }
        if at_it:
            return _only(at_it)
        return _only({key for key, shas in self.claimed.items() if _names(shas, sha)})


def _names(ids: list[str], sha: str) -> bool:
    return any(sha.startswith(each) for each in ids)


def _only(agents: set[str]) -> str | None:
    return next(iter(agents)) if len(agents) == 1 else None


def _claims(runs: list[Run]) -> list[str]:
    """The commits the structured answers of an agent name (roles/worker.schema.json)."""
    found = []
    for run in runs:
        listed = run.structured.get("commits") if isinstance(run.structured, dict) else None
        for each in listed if isinstance(listed, list) else []:
            sha = each.get("hash") if isinstance(each, dict) else None
            if isinstance(sha, str) and len(sha) >= 7:
                found.append(sha.lower())
    return found


def _commits(
    orch: Facade, project: Project, team: list[Agent], named: list[str]
) -> tuple[list[dict[str, Any]], bool, list[dict[str, str]]]:
    """The chat's commits, each once, the newest first; whether a listing was cut; and the
    worktrees that cannot be read."""
    found: dict[tuple[str | None, str], dict[str, Any]] = {}
    truncated, unreadable = False, []
    owners = [agent for agent in team if agent.owns_worktree]
    for owner in owners:
        if not Path(owner.cwd).exists():  # not made yet, or removed once its work had landed
            continue
        try:
            listed = orch.code_commits(owner.id)
        except OrchestratorError as exc:
            unreadable.append({"agent_id": owner.id, "error": str(exc)})
            continue
        truncated = truncated or listed["truncated"]
        for commit in listed["commits"]:
            found.setdefault((commit["repo"], commit["sha"]), commit)
    missing = [each for each in named if not any(sha.startswith(each) for _, sha in found)]
    if missing:
        for place in _places(orch.store, project, owners):
            for commit in _landed(place, missing):
                found.setdefault((commit["repo"], commit["sha"]), commit)
    newest = sorted(
        found.values(), key=lambda each: datetime.fromisoformat(each["date"]), reverse=True
    )
    return newest, truncated, unreadable


def _places(store: Store, project: Project, owners: list[Agent]) -> list[_Place]:
    places: dict[str | None, _Place] = {}

    def add(name: str | None, path: Path, base: str, branch: str | None) -> None:
        place = places.setdefault(name, _Place(name, path))
        # The base as last fetched too: a pull request lands on the remote first.
        tips = [base, f"{base}@{{upstream}}", *([f"refs/heads/{branch}"] if branch else [])]
        place.tips += [tip for tip in tips if tip not in place.tips]

    for owner in owners:
        if owner.owns_copy:
            for tree in repo_trees.read(store, owner):
                add(tree.name, tree.repo, tree.base_ref, tree.branch)
        elif project.git:
            add(None, Path(project.path), owner.base_ref or project.base_branch, owner.branch)
            add(None, Path(project.path), project.base_branch, None)
    return list(places.values())


def _landed(place: _Place, ids: list[str]) -> list[dict[str, Any]]:
    try:
        env = git.view_env(place.path)
        commits = git.landed_commits(place.path, ids, place.tips, env)
    except git.GitError, OSError:  # the checkout is gone: what is left is the record
        return []
    prefix = f"{place.name}/" if place.name else ""
    return [
        {"sha": c.sha, "author": c.author, "date": c.date, "subject": c.subject}
        | {"files": [f"{prefix}{path}" for path in c.paths], "repo": place.name}
        for c in commits
    ]


def _files(edits: list[record.Edited], commits: list[dict[str, Any]]) -> list[dict[str, Any]]:
    files: dict[str, dict[str, Any]] = {}
    for edit in edits:
        file = files.setdefault(edit.path, {"path": edit.path, "added": 0, "removed": 0})
        file["change"] = edit.change
        for key, lines in (("added", edit.added), ("removed", edit.removed)):
            known = file[key] is not None and lines is not None
            file[key] = file[key] + lines if known else None
    for commit in commits:
        for path in commit["files"]:
            unknown = {"path": path, "change": None, "added": None, "removed": None}
            files.setdefault(path, unknown)
    return [files[path] for path in sorted(files)]


def _repos(
    store: Store, agent: Agent, files: list[dict[str, Any]], owned: list[str] | None
) -> list[str]:
    names = [tree.name for tree in repo_trees.read(store, agent)]
    changed = {file["path"].split("/")[0] for file in files}
    kept = {path.removeprefix("./").split("/")[0] for path in owned or [] if path[:1] != "!"}
    return [name for name in names if name in changed] or [name for name in names if name in kept]


def _result(turns: AgentRuns) -> dict[str, Any] | None:
    run = turns.state()[2]
    if run is None:
        return None
    return {
        "run_id": run.id,
        "status": run.status.value,
        "text": run.result,
        "answer": record.answer_of(run),
        "error": run.error,
        "ended_at": run.ended_at,
    }


def _worked(runs: list[Run]) -> int:
    """The seconds the turns took, one at work until now."""
    seconds = 0.0
    for run in runs:
        if run.started_at and (run.ended_at or run.status.active):
            ended = datetime.fromisoformat(run.ended_at) if run.ended_at else datetime.now(UTC)
            seconds += max(0.0, (ended - datetime.fromisoformat(run.started_at)).total_seconds())
    return round(seconds)
