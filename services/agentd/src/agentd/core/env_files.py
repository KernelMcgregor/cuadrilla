"""Gives a chat's worktrees their env files (ADR 0044): which ones, the owner's settings, and what the
owner or the chat's lead picks for one chat. Finding and writing them: env_files.py.

They are placed in front of the setup (core/worktree_setup.py), so before the first turn that may
write files, and when a removed worktree is brought back. What was placed stays: a later change of
the owner's file, or of the settings, is offered to the chat and never forced on it."""

from __future__ import annotations

import contextlib
from pathlib import Path
from typing import Any, Protocol

from .. import chat_ports, copies, git, owner, repo_trees, run_commands, task_workflow
from .. import env_files as envs
from ..env_files import BY_LEAD, BY_OWNER, LEAD, MINE, OWN, Choice, Mark, Pick, Place
from ..errors import OrchestratorError
from ..models import Agent, Project
from ..redact import redact
from ..store import Store
from ..textfmt import fit_line
from . import folders

TOOL = "choose_env_file"


class Facade(Protocol):
    """What these functions use of the facade (they are its methods)."""

    store: Store

    def project(self, name: str) -> Project: ...

    def agent(self, agent_id: str) -> Agent: ...

    def chat_lead(self, project_name: str, chat_id: str) -> Agent: ...


# -- where they go ---------------------------------------------------------------------


def places_of(store: Store, agent: Agent, project: Project) -> list[Place]:
    """The worktrees the agent works in, as they are on the disk: never the owner's own folder.
    Raises GitError."""
    here = Path(agent.cwd)
    if not here.is_dir() or here.resolve() == Path(project.path).resolve():
        return []
    if project.git:
        folder = git.git_dir(here)
        if folder == git.common_dir(here).resolve():
            return []
        return [Place("", Path(project.path), here, folder, git.own_env())]
    found = []
    copy = folders.copy_of(store, agent)
    if copy and copy.made:
        found.append(Place("", Path(project.path), here, copy.store, copy.env, with_git=False))
    for tree in repo_trees.read(store, agent):
        if tree.path.is_dir():
            folder = git.git_dir(tree.path)
            found.append(Place(tree.name, tree.repo, tree.path, folder, git.own_env()))
    return found


def _chat_places(store: Store, project: Project, lead: Agent) -> list[Place]:
    """Of every agent of the chat, each worktree once."""
    found: dict[Path, Place] = {}
    for agent in [lead, *task_workflow.members(store, lead)]:
        with contextlib.suppress(git.GitError, OSError, copies.CopyError):  # one that is broken
            found |= {place.root: place for place in places_of(store, agent, project)}
    return list(found.values())


def _mode(choice: Choice, pick: Pick | None) -> str:
    """What the chat has: until its lead has picked, the owner's own, as it would by default."""
    return pick.mode if pick else OWN if choice.mode == OWN else MINE


def _ports(store: Store, project: Project, chat: str, picks: dict[str, Pick]) -> dict[int, int]:
    """The chat's ports in place of those its repositories' files fix, the same in all of them, so
    that the address of one in the file of another holds: also in those placed before."""
    choices, files = envs.chosen(store, project.name), []
    lead, kept = store.get_agent(chat), {}
    for each in _chat_places(store, project, lead) if lead else ():
        if mark := envs.mark_of(each):
            kept |= mark.ports
    for repo, path in envs.repos(project).items():
        choice = choices.get(repo, Choice())
        with contextlib.suppress(git.GitError, OSError):
            there = Place(repo, path, path, path, {}, envs.with_git(project, repo))
            mode = _mode(choice, picks.get(repo))
            wanted = envs.sources(there, mode, choice, envs.find(path, there.with_git))
            for _, (_, source) in sorted(wanted.items()):
                with contextlib.suppress(OSError):
                    files.append(source.read_bytes())
    commands = run_commands.confirmed(store, project.name) or []
    return envs.own_ports(files, commands, chat_ports.range_of(store, chat), kept)


def _fill(
    store: Store, project: Project, chat: str, places: list[Place], anew: str = ""
) -> dict[str, Mark]:
    """Place what is due in `places`; `anew`: whose, MINE or OWN, in place of what they have. What was
    placed now, by repository. Raises GitError, OSError."""
    choices, picks = envs.chosen(store, project.name), envs.picks(store, chat)
    ports: dict[int, int] | None = None
    done = {}
    for place in places:
        with envs.alone(place):
            if envs.mark_of(place) and not anew:
                continue
            if ports is None:
                ports = _ports(store, project, chat, picks)
            choice = choices.get(place.repo, Choice())
            mode = anew or _mode(choice, picks.get(place.repo))
            found = envs.find(place.source, place.with_git)
            wanted = envs.sources(place, mode, choice, found)
            done[place.repo] = envs.fill(place, mode, wanted, ports, bool(anew))
    return done


def place(store: Store, agent: Agent, project: Project) -> list[str]:
    """Give the agent's worktrees their files, where they have none yet. What to note of it in the
    turn's log: paths only. Nothing of it keeps a turn from starting."""
    chat = chat_ports.chat_id(store, agent.id) or agent.id
    try:
        done = _fill(store, project, chat, places_of(store, agent, project))
    except (git.GitError, OSError, copies.CopyError) as exc:
        return [f"the env files could not be placed: {exc}"]
    notes = []
    for repo, mark in done.items():
        where = f" in {repo}" if repo else ""
        if mark.files:
            whose = "the chat's own" if mark.mode == OWN else "the user's"
            notes.append(f"placed {whose} env files{where}: {', '.join(mark.files)}")
        notes += [f"no {path}{where}: {why}" for path, why in mark.left.items()]
    return notes


def files_in(store: Store, agent: Agent, project: Project) -> list[Path]:
    """The env files placed where the agent works, whose values nothing may show (envs.hide)."""
    try:
        places = places_of(store, agent, project)
    except git.GitError, OSError, copies.CopyError:
        return []
    marks = ((each, envs.mark_of(each)) for each in places)
    return [each.root / path for each, mark in marks if mark for path in mark.files]


def clean(store: Store, agent: Agent, log: Path) -> None:
    """Take the values of the env files where the agent works out of what a command printed there."""
    project = store.get_project(agent.project) if agent.project else None
    if project:
        without(log, files_in(store, agent, project))


def without(log: Path, secrets: list[Path]) -> None:
    """The same, of the files `secrets`."""
    with contextlib.suppress(OSError):  # there is no log
        text = log.read_text(encoding="utf-8", errors="replace")
        if (hidden := envs.hide(text, secrets)) != text:
            log.write_text(hidden, encoding="utf-8")


def placed(store: Store, agent: Agent, project: Project) -> dict[str, Mark]:
    """What was placed where the agent works, by repository."""
    with contextlib.suppress(git.GitError, OSError, copies.CopyError):
        marks = {each.repo: envs.mark_of(each) for each in places_of(store, agent, project)}
        return {repo: mark for repo, mark in marks.items() if mark}
    return {}


# -- what the agents are told ----------------------------------------------------------


def _undecided(store: Store, project: Project, chat: str) -> list[str]:
    """The repositories whose env file the chat's lead has yet to pick."""
    picks, there = envs.picks(store, chat), envs.repos(project)
    chosen = envs.chosen(store, project.name).items()
    return [
        repo for repo, each in chosen if each.mode == LEAD and repo in there and repo not in picks
    ]


def _leads_chat(store: Store, agent: Agent) -> bool:
    """Whether it is its chat's own lead, and not one that works under it, as a step's may."""
    return chat_ports.chat_id(store, agent.id) == agent.id


def brief(store: Store, agent: Agent, project: Project, lead: bool) -> str:
    """What the agent is told of the env files where it works; '' when there are none."""
    told = []
    for repo, mark in placed(store, agent, project).items():
        if mark.files:
            listed = ", ".join(f"`{Path(repo, path)}`" for path in mark.files)
            kind = (
                "this chat's own, apart from the user's: put in them what it needs"
                if mark.mode == OWN
                else "copies of the user's, which may reach a shared database or service"
            )
            told.append(f"{listed}: {kind}.")
    if told:
        told.insert(0, "Env files were placed for you, and are never committed.")
        told.append(
            "Their values are secrets: never print them, nor write them in a message, a commit or"
            " another file. To see which variables there are, print the names alone."
        )
    picks = lead and _leads_chat(store, agent)
    if picks and (waiting := _undecided(store, project, agent.id)):
        named = ", ".join(f"`{repo or project.name}`" for repo in waiting)
        told.append(
            f"The user lets you pick the env file of {named} for this chat: with `{TOOL}`, before"
            " anything else is run or any agent is started. `mine`, a copy of the user's, unless the"
            " task changes the database's schema, its seeds or other shared state: then `own`. The"
            " user sees your pick and why in the chat."
        )
    return " ".join(told)


# -- the lead's pick -------------------------------------------------------------------


def picks_env(orch: Facade, agent_id: str) -> bool:
    """Whether the lead gets the tool: where the owner lets it pick."""
    agent = orch.store.get_agent(agent_id)
    project = orch.store.get_project(agent.project) if agent and agent.project else None
    if agent is None or project is None or not _leads_chat(orch.store, agent):
        return False
    return any(each.mode == LEAD for each in envs.chosen(orch.store, project.name).values())


def choose_env_file(
    orch: Facade, agent_id: str, use: str = "", why: str = "", repo: str = ""
) -> dict[str, Any]:
    """The choose_env_file tool: pick for the lead's chat, or only read what there is to pick from
    (`use` empty). Names of variables, never a value."""
    agent = orch.agent(agent_id)
    if agent.project is None or not _leads_chat(orch.store, agent):
        raise OrchestratorError("only a chat's lead picks its env file")
    store, project = orch.store, orch.project(agent.project)
    choices = envs.chosen(store, project.name)
    asked = {each for each, choice in choices.items() if choice.mode == LEAD}
    names = {each or project.name: each for each in asked}
    if use:
        if repo not in names and (repo or len(names) != 1):
            raise OrchestratorError(
                f"'repo' must be one you pick for: {', '.join(names) or 'none'}"
            )
        picked_name = repo if repo in names else next(iter(names))
        picked = names[picked_name]
        if use not in (MINE, OWN):
            raise OrchestratorError(f"'use' must be {MINE} or {OWN}")
        why = fit_line(
            redact(envs.hide(why, _all_of(project, names[picked_name]))), envs.WHY_LENGTH
        )
        if not why:
            raise OrchestratorError("say why, in a sentence: the user reads it in the chat")
        before = envs.picks(store, agent.id).get(picked)
        if before and before.by == BY_OWNER:
            raise OrchestratorError("the user picked this chat's env file: leave it as it is")
        _switch(orch, project, agent, picked, Pick(use, BY_LEAD, why))
    return {name: _offer(store, project, agent.id, each, choices) for name, each in names.items()}


def _all_of(project: Project, repo: str) -> list[Path]:
    """The owner's env files of the repository."""
    path = envs.repos(project).get(repo)
    return [path / each for each in _find(path, project, repo).files] if path else []


def _offer(
    store: Store, project: Project, chat: str, repo: str, choices: dict[str, Choice]
) -> dict[str, Any]:
    choice, path = choices[repo], envs.repos(project).get(repo)
    if path is None:
        return {"error": "the repository is gone"}
    found = envs.find(path, envs.with_git(project, repo))
    pick = envs.picks(store, chat).get(repo)
    files = found.start if choice.files is None else choice.files
    start = envs.starts_from(found, choice)
    return {
        "picked": pick.mode if pick else None,
        "mine": {each: envs.names(path / each) for each in files},
        "own": {start: envs.names(path / start)} if start else None,
    }


def _switch(orch: Facade, project: Project, lead: Agent, repo: str, pick: Pick) -> None:
    """Keep the pick, and give it to the chat's worktrees that are there."""
    path = envs.repos(project).get(repo)
    if path is None:
        raise OrchestratorError(f"{project.name} has no repository {repo}.")
    store = orch.store
    if pick.mode == OWN:
        choice = envs.chosen(store, project.name).get(repo, Choice())
        if not envs.starts_from(_find(path, project, repo), choice):
            raise OrchestratorError(
                f"{repo or project.name} has no file for its own to start from, such as"
                " .env.example: add one, or name it in Settings › Worktrees."
            )
    envs.pick(store, lead.id, repo, pick)
    places = [each for each in _chat_places(store, project, lead) if each.repo == repo]
    if pick.by == BY_LEAD:  # what has those files already keeps what was written in them since
        marks = ((each, envs.mark_of(each)) for each in places)
        places = [each for each, mark in marks if mark is None or mark.mode != pick.mode]
    try:
        _fill(store, project, lead.id, places, anew=pick.mode)
    except (git.GitError, OSError, copies.CopyError) as exc:
        raise OrchestratorError(f"The env files could not be changed: {exc}") from None


def _find(path: Path, project: Project, repo: str) -> envs.Found:
    try:
        return envs.find(path, envs.with_git(project, repo))
    except (git.GitError, OSError) as exc:
        raise OrchestratorError(str(exc)) from None


# -- what a chat shows, and the owner's own pick ---------------------------------------


def chat_env_files(orch: Facade, project_name: str, chat_id: str) -> dict[str, Any]:
    """{repos: [{repo, name, mode, by, why, own, files, left, outdated, edited}]}, one for each
    repository with an env file to give. `mode`: `mine` or `own`; `by`: `lead` or `owner` when it was
    picked for this chat, with `why`, else null; `own`: whether it can have its own. Of its worktrees
    there are now: `files` placed, `left` out ({path: why}), those of the owner's that changed since
    (`outdated`) and those an agent changed (`edited`). Paths, never a value."""
    project, lead = orch.project(project_name), orch.chat_lead(project_name, chat_id)
    store = orch.store
    choices, picks = envs.chosen(store, project.name), envs.picks(store, lead.id)
    marked = [(each, envs.mark_of(each)) for each in _chat_places(store, project, lead)]
    views = []
    for repo, path in envs.repos(project).items():
        choice, pick = choices.get(repo, Choice()), picks.get(repo)
        found = _find(path, project, repo)
        there = [(place, mark) for place, mark in marked if mark and place.repo == repo]
        if not (found.files or found.starts or any(mark.files for _, mark in there)):
            continue
        files = found.start if choice.files is None else choice.files
        views.append(
            {
                "repo": repo,
                "name": repo or project.name,
                "mode": there[0][1].mode if there else _mode(choice, pick),
                "by": pick.by if pick else None,
                "why": pick.why if pick else "",
                "own": bool(envs.starts_from(found, choice)),
                "files": sorted({path for _, mark in there for path in mark.files}),
                "left": {path: why for _, mark in there for path, why in mark.left.items()},
                "outdated": sorted(
                    {path for each in there for path in envs.outdated(*each, files)}
                ),
                "edited": sorted({path for each in there for path in envs.edited(*each)}),
            }
        )
    return {"repos": views}


def set_chat_env_files(
    orch: Facade, project_name: str, chat_id: str, repo: Any, mode: Any, proof: str | None = None
) -> dict[str, Any]:
    """The owner gives the chat their own env file (`mine`) or one of its own (`own`) in `repo`, now,
    in place of what it has; the same again takes what changed in theirs. Either way the lead can't
    change it any more. Returns chat_env_files."""
    _owner_only(proof)
    project, lead = orch.project(project_name), orch.chat_lead(project_name, chat_id)
    if not isinstance(repo, str) or mode not in (MINE, OWN):
        raise OrchestratorError(f"give 'repo', and 'mode': {MINE} or {OWN}")
    _switch(orch, project, lead, repo, Pick(mode, BY_OWNER, ""))
    return chat_env_files(orch, project.name, lead.id)


# -- the project's settings ------------------------------------------------------------


def _owner_only(proof: str | None) -> None:
    if not owner.confirmed(proof):
        raise OrchestratorError(f"only the owner chooses env files: {owner.IN_THE_APP}")


def project_env_files(orch: Facade, project_name: str) -> dict[str, Any]:
    """{project, repos: [{repo, name, mode, files, start, starts}]}, one for each repository with an
    env file to give. `mode`: `mine`, `own` or `lead`; `files`: [{path, values, chosen}], the owner's
    that Git ignores, how many variables each has and whether it is copied; `start`: what its own
    start from ('' for nothing), `starts`: what was found for it."""
    project = orch.project(project_name)
    choices = envs.chosen(orch.store, project.name)
    views = []
    for repo, path in envs.repos(project).items():
        choice, found = choices.get(repo, Choice()), _find(path, project, repo)
        if not (found.files or found.starts or repo in choices):
            continue
        taken = found.start if choice.files is None else choice.files
        views.append(
            {
                "repo": repo,
                "name": repo or project.name,
                "mode": choice.mode,
                "files": [
                    {"path": each, "values": len(envs.names(path / each)), "chosen": each in taken}
                    for each in found.files
                ],
                "start": envs.starts_from(found, choice),
                "starts": found.starts,
            }
        )
    return {"project": project.name, "repos": views}


def set_project_env_files(
    orch: Facade, project_name: str, body: dict[str, Any], proof: str | None = None
) -> dict[str, Any]:
    """Keep what the new worktrees of `repo` get: `mode`, `files` and `start`, each as it was when
    it is absent. Worktrees that are there keep theirs. Returns project_env_files. `proof`: as for
    the setup commands: an agent mustn't give itself the owner's files."""
    _owner_only(proof)
    project = orch.project(project_name)
    before = envs.chosen(orch.store, project.name).get(str(body.get("repo")), Choice())
    wanted = [body.get("mode", before.mode), body.get("files", before.files)]
    envs.choose(orch.store, project, body.get("repo"), *wanted, body.get("start", before.start))
    return project_env_files(orch, project.name)
