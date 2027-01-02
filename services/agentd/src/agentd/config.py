"""Filesystem layout. Everything the orchestrator owns lives under ORCH_HOME."""

from __future__ import annotations

import os
import re
from pathlib import Path

# The product's name: the one place a rename changes (docs/adr/0004-working-name.md lists the
# rest). Display names only: ids, and the role keep "orchestrator"; the package is `agentd`.
PROJECT_NAME = "cuadrilla"  # a working name
# The name as an identifier: the command, launchd labels, bundle ids, the desktop entry.
SLUG = re.sub(r"[^a-z0-9]+", "-", PROJECT_NAME.lower()).strip("-")
# The name the connections' keys are kept under in the system's keychain (keychain.py). It stays
# through a rename: under another, no key is found.
KEYCHAIN_SERVICE = "cuadrilla"
ORCHESTRATOR_NAME = "Maestro"  # the top-level orchestrator agent
PROJECT_URL = "https://github.com/KernelMcgregor/cuadrilla"  # pyproject's [project.urls] Homepage
# The project's GitHub App bot. A commit's Co-Authored-By trailer with this address lists the
# project under a repository's Contributors (roles.attribution; the setting `bot_coauthor`).
# None: the project has no GitHub App of its own yet, so no trailer is added even with the
# setting on. An App's values: the name `<app>[bot]` and the bot account's user id.
BOT_NAME: str | None = None
BOT_USER_ID: int | None = None
BOT_EMAIL = f"{BOT_USER_ID}+{BOT_NAME}@users.noreply.github.com" if BOT_NAME else None
# The command (pyproject's [project.scripts]): every text that tells someone to run one names it
# through this. Processes and the definitions written to disk never call it: they run
# `<python> -m agentd`. The internal names keep "orch": the MCP server `orch` and its
# `mcp__orch__` tools, the `[orch notification]` marker, ORCH_* variables, ~/.orchestrator and
# orch.db, a project's .orch/ folder and the agents' `orch/` branches.
CLI_NAME = SLUG
# The home of the instance whose agent's turn this process descends from: the runner gives it
# to the agent's CLI and MCP server, and everything they start inherits it. The outermost one
# is kept, so an instance started from an agent's shell on another home (a test run in a
# temporary ORCH_HOME), and all it starts, knows it is nested (desktop.py: shows nothing).
TURN_HOME_ENV = "ORCH_TURN_HOME"
# "off" (or 0, false, no): no desktop notification by any path (CI, manual runs of a checkout);
# notices are still recorded and traced. The setting `desktop_notifications` records none.
NOTIFICATIONS_ENV = "ORCH_DESKTOP_NOTIFICATIONS"


def home() -> Path:
    path = Path(os.environ.get("ORCH_HOME", "~/.orchestrator")).expanduser()
    path.mkdir(parents=True, exist_ok=True)
    return path


def turn_home() -> str:
    """TURN_HOME_ENV for a turn started here: the inherited one, else this home (resolved)."""
    return os.environ.get(TURN_HOME_ENV) or str(home().resolve())


def turn_env() -> dict[str, str]:
    """What a child of a turn must get even when it is given an environment of its own (an
    MCP server under Codex): TURN_HOME_ENV, and NOTIFICATIONS_ENV when it is set here."""
    env = {TURN_HOME_ENV: turn_home()}
    if switch := os.environ.get(NOTIFICATIONS_ENV):
        env[NOTIFICATIONS_ENV] = switch
    return env


def claude_user_dir() -> Path:
    """Claude Code's user-level folder (its skills, settings and CLAUDE.md): CLAUDE_CONFIG_DIR,
    as Claude Code reads it, else ~/.claude."""
    return Path(os.environ.get("CLAUDE_CONFIG_DIR", "~/.claude")).expanduser()


# The user's own agent files, across repos and tools: user workflows in its workflows/
# (workflows.py) and user memory in its memory/ (memory.py).
AGENTS_HOME_ENV = "ORCH_AGENTS_HOME"


def agents_home() -> Path:
    """~/.agents, or AGENTS_HOME_ENV. Not created here: only a write into it makes it."""
    return Path(os.environ.get(AGENTS_HOME_ENV, "~/.agents")).expanduser()


def db_path() -> Path:
    return home() / "orch.db"


def logs_dir() -> Path:
    path = home() / "logs"
    path.mkdir(exist_ok=True)
    return path


def runtime_dir() -> Path:
    """Files about live processes (markers, locks), not about any one run."""
    path = home() / "run"
    path.mkdir(exist_ok=True)
    return path


PRIVATE_DIR, PRIVATE_DIR_MODE = "private", 0o700


def private_dir() -> Path:
    """Files only the turn's CLI may read, about one live turn: the MCP configuration of a
    turn with MCP servers (mcp_config_file); and a provider's own files from turn to turn
    (agent_files_dir, private_work_dir). Mode PRIVATE_DIR_MODE (made so if it was not); not
    in the logs, a worktree or a project."""
    path = runtime_dir() / PRIVATE_DIR
    path.mkdir(mode=PRIVATE_DIR_MODE, exist_ok=True)
    if path.stat().st_mode & 0o777 != PRIVATE_DIR_MODE:
        path.chmod(PRIVATE_DIR_MODE)
    return path


PRIVATE_FILE_MODE = 0o600


def write_private_file(path: Path, content: str) -> None:
    """A file only its owner may read, in private_dir or a folder below it: created with mode
    0600, never widened to it, in place of whatever is at its path."""
    directory = private_dir()
    if path.parent != directory:
        path.parent.mkdir(mode=PRIVATE_DIR_MODE, parents=True, exist_ok=True)
    path.unlink(missing_ok=True)
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    with os.fdopen(os.open(path, flags, PRIVATE_FILE_MODE), "w", encoding="utf-8") as out:
        out.write(content)


def mcp_config_file(run_id: int) -> Path:
    """The MCP configuration of run `run_id`'s turn when it has MCP servers besides `orch`
    (the runner writes it as the turn starts and removes it when the turn ends). The path
    only: nothing is created here."""
    return runtime_dir() / PRIVATE_DIR / f"mcp-{run_id}.json"


def private_work_dir(name: str) -> Path:
    """A directory of private_dir's (mode PRIVATE_DIR_MODE, made so if it was not) for a
    command that must not run where someone else can write: what a CLI reads from its
    working directory and the directories above it then comes from the user alone."""
    path = private_dir() / name
    path.mkdir(mode=PRIVATE_DIR_MODE, exist_ok=True)
    if path.stat().st_mode & 0o777 != PRIVATE_DIR_MODE:
        path.chmod(PRIVATE_DIR_MODE)
    return path


AGENT_FILES_DIR = "agents"


def agent_files_dir(agent_id: str) -> Path:
    """Files a provider keeps for one agent from turn to turn, at paths that do not change
    (opencode: the role prompt and its moved configuration home; Cursor: its configuration
    folder; Gemini CLI: its turn's settings; Grok Build: its Grok home and the turn's
    prompt; Factory Droid: its Factory home, and the turn's prompt, role prompt and
    rules). Removed when the agent is deleted. The path only: nothing is created here."""
    return runtime_dir() / PRIVATE_DIR / AGENT_FILES_DIR / agent_id


IDENTITY_DIR = ".agents/identity"


def identity_path(agent_id: str) -> str:
    """Where an agent keeps its identity file (role, owned paths, current focus), relative to
    its working directory: the runner gives it back at the start of every session."""
    return f"{IDENTITY_DIR}/{agent_id}.md"


def run_dir(run_id: int) -> Path:
    """Per-run files: the CLI's raw output stream, stderr, schemas, the final answer."""
    return logs_dir() / f"run-{run_id}"


def result_file(run_id: int) -> Path:
    """The run's full final answer (a failed run: its last text, else the error), written
    by the runner when the run ends; stopped runs and runner crashes leave none."""
    return run_dir(run_id) / "result.md"


def worktrees_dir(project: str) -> Path:
    return home() / "worktrees" / project


def snapshots_dir(project: str) -> Path:
    """Where the snapshots of the copies of a folder without Git are (copies.py)."""
    return home() / "snapshots" / project


def workspace_dir() -> Path:
    """Working directory of the top-level orchestrator session."""
    path = home() / "workspace"
    path.mkdir(exist_ok=True)
    return path


def user_roles_dir() -> Path:
    return home() / "roles"


def backups_dir() -> Path:
    """Where `state backup` puts a backup by default (created by it, not here: listing it
    must not create it)."""
    return home() / "backups"
