"""The commands a project runs to be tried: what the Preview shows (ADR 0029). They are found in
the files of each of its repositories, and kept once the owner has confirmed or edited them (table
`run_commands`), on this machine only: a command out of a repository never runs before that."""

from __future__ import annotations

import json
import re
import shlex
import tomllib
from collections.abc import Callable
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from . import chat_ports, launch, repo_trees
from .errors import OrchestratorError
from .models import Project
from .store import Store, now

MOST = chat_ports.SIZE  # each command has a port of the chat's
NAME_LENGTH = 60
SCRIPTS = ("dev", "develop", "start", "serve")  # the first one a package.json or a Makefile has
PORT = "$PORT"
FIELDS = {"repo", "name", "command", "port"}


@dataclass(frozen=True)
class Command:
    """`repo`: the repository's directory in the project's folder, '' for the folder itself;
    `name`: its own in the project; `command`: a line for the shell, where $PORT is the port it
    gets; `port`: the one it asks for, None for any of the chat's."""

    repo: str
    name: str
    command: str
    port: int | None = None

    def view(self) -> dict[str, Any]:
        return asdict(self)


# -- finding them ----------------------------------------------------------------------

# What a source finds: (its own name in the file, or '', the command, the port).
Found = list[tuple[str, str, int | None]]


def _text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except OSError, UnicodeDecodeError:
        return ""


def _launch(repo: Path, folder: Path) -> Found:
    try:
        configs = launch.read(repo)
    except OrchestratorError:
        return []
    return [(each.name, _line(each), each.port) for each in configs]


def _line(config: launch.LaunchConfig) -> str:
    """A configuration of `.claude/launch.json` as a line for the shell."""

    def word(text: str) -> str:
        parts = text.split(launch.PORT)
        return PORT.join(shlex.quote(part) if part else "" for part in parts) or "''"

    words = [f"{key}={word(value)}" for key, value in config.env.items()]
    line = " ".join([*words, *map(word, (config.command, *config.args))])
    return f"cd {shlex.quote(config.cwd)} && {line}" if config.cwd else line


def _procfile(name: str) -> Callable[[Path, Path], Found]:
    def read(repo: Path, folder: Path) -> Found:
        lines = re.findall(r"^([A-Za-z0-9_-]+):[ \t]*(\S.*)$", _text(repo / name), re.MULTILINE)
        return [(process, line.strip(), None) for process, line in lines if process != "release"]

    return read


LOCKFILES = (
    ("pnpm-lock.yaml", "pnpm"),
    ("pnpm-workspace.yaml", "pnpm"),
    ("yarn.lock", "yarn"),
    ("bun.lock", "bun"),
    ("bun.lockb", "bun"),
    ("package-lock.json", "npm"),
)


def _package(repo: Path, folder: Path) -> Found:
    try:
        package = json.loads(_text(repo / "package.json") or "{}")
    except ValueError:
        return []
    scripts = package.get("scripts") if isinstance(package, dict) else None
    script = next((name for name in SCRIPTS if isinstance(scripts, dict) and name in scripts), None)
    if script is None:
        return []
    named = str(package.get("packageManager") or "").partition("@")[0]
    # A workspace has its lockfile over its packages.
    locked = (tool for at in (repo, folder) for file, tool in LOCKFILES if (at / file).is_file())
    tool = named if named in {tool for _, tool in LOCKFILES} else next(locked, "npm")
    return [("", f"{tool} run {script}" if tool in ("npm", "bun") else f"{tool} {script}", None)]


def _makefile(repo: Path, folder: Path) -> Found:
    targets = set(re.findall(r"^([A-Za-z0-9_-]+)[ \t]*:(?!=)", _text(repo / "Makefile"), re.M))
    target = next((name for name in ("dev", "run", "start", "serve") if name in targets), None)
    return [("", f"make {target}", None)] if target else []


def _python(repo: Path, folder: Path) -> Found:
    text = _text(repo / "pyproject.toml")
    django = (repo / "manage.py").is_file()
    try:
        project = tomllib.loads(text).get("project", {})
    except tomllib.TOMLDecodeError:
        project = {}
    listed = project.get("dependencies", []) if isinstance(project, dict) else []
    names = {re.split(r"[^A-Za-z0-9_-]", str(each), maxsplit=1)[0].lower() for each in listed}
    via = next(
        (f"{tool} run " for tool in ("uv", "poetry") if (repo / f"{tool}.lock").is_file()), ""
    )
    if django:
        line = f"python manage.py runserver {PORT}"
    elif "fastapi" in names:
        line = f"fastapi dev --port {PORT}"
    elif "flask" in names:
        line = f"flask run --port {PORT}"
    else:
        return []
    return [("", via + line, None)]


def _compose(repo: Path, folder: Path) -> Found:
    names = [f"{name}.{end}" for name in ("docker-compose", "compose") for end in ("yml", "yaml")]
    there = any((repo / name).is_file() for name in names)
    return [("", "docker compose up", None)] if there else []


# The first source that has something is what a repository is taken to run; what the others have
# is offered beside it. A Procfile without `.dev` is often the one of production.
SOURCES: tuple[Callable[[Path, Path], Found], ...] = (
    _launch,
    _procfile("Procfile.dev"),
    _package,
    _makefile,
    _python,
    _procfile("Procfile"),
    _compose,
)


def repos(project: Project) -> list[str]:
    """Where the project's commands run: '' for its folder, then each of its repositories when it
    holds several."""
    return ["", *(path.name for path in repo_trees.sources(project))]


def detect(project: Project) -> tuple[list[Command], list[Command]]:
    """The commands found in the project's files as they are now: those it is taken to run, and
    all of them. In a folder of several repositories, what the folder itself has is only among
    all of them: it may start the others."""
    folder = Path(project.path)
    places = repos(project)
    taken: list[Command] = []
    every: list[Command] = []
    names: set[str] = set()
    for repo in places:
        first = True
        for source in SOURCES:
            found = source(folder / repo, folder)
            for own, line, port in found:
                command = Command(repo, _name(project, repo, own, len(found), names), line, port)
                names.add(command.name)
                every.append(command)
                if first and (repo or len(places) == 1) and len(taken) < MOST:
                    taken.append(command)
            first = first and not found
    ports = [each.port for each in taken]
    return [
        Command(each.repo, each.name, each.command)
        if each.port in ports[:at]  # two repositories that both ask for 3000
        else each
        for at, each in enumerate(taken)
    ], every


def _name(project: Project, repo: str, own: str, count: int, names: set[str]) -> str:
    """A name no other command has: the repository's or, of several in it, the process's."""
    place = repo or project.name
    name = place if count == 1 else f"{repo} {own}".strip()
    name = name[: NAME_LENGTH - 3]
    return next(
        each for each in (name, *(f"{name} {n}" for n in range(2, 1000))) if each not in names
    )


# -- what the owner confirmed ----------------------------------------------------------


def confirmed(store: Store, project: str) -> list[Command] | None:
    """The project's commands; None: none were confirmed yet."""
    with store.connection() as conn:
        row = conn.execute(
            "SELECT commands FROM run_commands WHERE project = ?", (project,)
        ).fetchone()
    if row is None:
        return None
    return [
        Command(each["repo"], each["name"], each["command"], each.get("port"))
        for each in json.loads(row["commands"])
    ]


def confirm(store: Store, project: Project, commands: Any) -> None:
    """Keep these as the project's commands; None: forget them, so that they are found again.
    Raises OrchestratorError."""
    with store.connection() as conn:
        if commands is None:
            conn.execute("DELETE FROM run_commands WHERE project = ?", (project.name,))
            return
        kept = json.dumps([each.view() for each in _check(project, commands)])
        conn.execute(
            "INSERT OR REPLACE INTO run_commands (project, commands, updated_at) VALUES (?, ?, ?)",
            (project.name, kept, now()),
        )


def _check(project: Project, given: Any) -> list[Command]:
    if not isinstance(given, list) or not all(isinstance(each, dict) for each in given):
        raise OrchestratorError("'commands' must be a list of objects")
    if len(given) > MOST:
        raise OrchestratorError(f"A project has {MOST} run commands at most.")
    places = repos(project)
    found: list[Command] = []
    for each in given:
        if unknown := each.keys() - FIELDS:
            raise OrchestratorError(f"unknown: {', '.join(sorted(unknown))}")
        repo, name, command = (each.get(key, "") for key in ("repo", "name", "command"))
        if not all(isinstance(text, str) for text in (repo, name, command)):
            raise OrchestratorError("'repo', 'name' and 'command' must be texts")
        name, command, port = name.strip(), command.strip(), each.get("port")
        if repo not in places:
            raise OrchestratorError(f"{project.name} has no repository {repo}.")
        if not name or len(name) > NAME_LENGTH or not name.isprintable():
            raise OrchestratorError(f"A run command needs a name of 1 to {NAME_LENGTH} characters.")
        if not command or not command.isprintable():
            raise OrchestratorError(f"{name} needs a command, on one line.")
        if port is not None and (type(port) is not int or not 0 < port < 65536):
            raise OrchestratorError(f"The port of {name} must be a number from 1 to 65535.")
        for other in found:
            if other.name == name:
                raise OrchestratorError(f"Two run commands are named {name}.")
            if port is not None and other.port == port:
                raise OrchestratorError(f"{other.name} and {name} both have the port {port}.")
        found.append(Command(repo, name, command, port))
    return found


def brief(store: Store, project: Project) -> str:
    """What the project's agents are told of its commands; '' while none are confirmed."""
    commands = confirmed(store, project.name)
    if not commands:
        return ""
    listed = ", ".join(
        f"`{each.command}`" + (f" in `{each.repo}`" if each.repo else "") for each in commands
    )
    return (
        f"To run this project: {listed}. The user confirmed these, and runs them from the app."
        " When your task needs another command, run that one instead and say in the chat which"
        " and why: these stay the default."
    )
