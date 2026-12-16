"""The dev servers of a worktree, from its `.claude/launch.json`, in the format of Claude Code
desktop's: `{"version": ..., "configurations": [{"name", "runtimeExecutable", "runtimeArgs",
"port", "cwd", "env", "autoPort", "url"}]}`. `${port}` in the arguments, the environment and
the URL is the port the server gets. A worktree without the file has no dev servers."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .errors import OrchestratorError

LAUNCH_FILE = Path(".claude") / "launch.json"
PORT = "${port}"
DEFAULT_URL = f"http://localhost:{PORT}"


@dataclass(frozen=True)
class Run:
    """One dev server as it starts: the port is chosen."""

    argv: list[str]
    cwd: Path
    env: dict[str, str]
    url: str


@dataclass(frozen=True)
class LaunchConfig:
    name: str
    command: str
    args: tuple[str, ...] = ()
    port: int | None = None
    cwd: str = ""  # relative to the worktree
    env: dict[str, str] = field(default_factory=dict)
    auto_port: bool = True  # another port when `port` is taken
    url: str = DEFAULT_URL

    def resolve(self, worktree: Path, port: int) -> Run:
        def fill(text: str) -> str:
            return text.replace(PORT, str(port))

        return Run(
            argv=[self.command, *map(fill, self.args)],
            cwd=worktree / self.cwd if self.cwd else worktree,
            env={**{key: fill(value) for key, value in self.env.items()}, "PORT": str(port)},
            url=fill(self.url),
        )


def present(worktree: str | Path | None) -> bool:
    """Whether the worktree has a launch file, read or not: the IDE shows its preview then."""
    return worktree is not None and (Path(worktree) / LAUNCH_FILE).is_file()


def read(worktree: str | Path) -> list[LaunchConfig]:
    """The configurations of the worktree's launch file, in its order; none without one."""
    path = Path(worktree) / LAUNCH_FILE
    try:
        document = json.loads(path.read_text())
    except FileNotFoundError:
        return []
    except (OSError, ValueError) as exc:
        raise OrchestratorError(f"{LAUNCH_FILE} cannot be read: {exc}") from None
    entries = document.get("configurations") if isinstance(document, dict) else None
    if not isinstance(entries, list):
        raise OrchestratorError(f"{LAUNCH_FILE}: `configurations` must be a list")
    configs = [_config(entry, index) for index, entry in enumerate(entries)]
    names = [config.name for config in configs]
    if twice := sorted({name for name in names if names.count(name) > 1}):
        raise OrchestratorError(f"{LAUNCH_FILE}: the name {twice[0]!r} is used twice")
    return configs


def _config(entry: Any, index: int) -> LaunchConfig:
    def wrong(key: str, expected: str) -> OrchestratorError:
        return OrchestratorError(
            f"{LAUNCH_FILE}: configuration {index + 1}: `{key}` must be {expected}"
        )

    if not isinstance(entry, dict):
        raise wrong("configuration", "an object")
    name, command = entry.get("name"), entry.get("runtimeExecutable")
    if not isinstance(name, str) or not name.strip():
        raise wrong("name", "a non-empty string")
    if not isinstance(command, str) or not command.strip():
        raise wrong("runtimeExecutable", "a non-empty string")
    args = entry.get("runtimeArgs", [])
    if not isinstance(args, list) or not all(isinstance(arg, str) for arg in args):
        raise wrong("runtimeArgs", "a list of strings")
    port = entry.get("port")
    if port is not None and (type(port) is not int or not 0 < port < 65536):
        raise wrong("port", "a number from 1 to 65535")
    cwd = entry.get("cwd", "")
    if not isinstance(cwd, str) or Path(cwd).is_absolute() or ".." in Path(cwd).parts:
        raise wrong("cwd", "a path inside the worktree")
    env = entry.get("env", {})
    if not isinstance(env, dict) or not all(isinstance(value, str) for value in env.values()):
        raise wrong("env", "an object of strings")
    auto_port = entry.get("autoPort", True)
    if not isinstance(auto_port, bool):
        raise wrong("autoPort", "true or false")
    url = entry.get("url", DEFAULT_URL)
    if not isinstance(url, str):
        raise wrong("url", "a string")
    return LaunchConfig(name, command, tuple(args), port, cwd, dict(env), auto_port, url)
