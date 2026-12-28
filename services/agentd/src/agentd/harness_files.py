"""What each harness reads of a project and of the user's folders: skills, instructions, hooks,
MCP servers, and the tools it is built with. Facts only; inventory.py reads the files.

From each CLI's documentation (December 2026): code.claude.com/docs, learn.chatgpt.com/docs
(Codex; its skill folders also from its source, ext/skills/src/host_roots.rs), opencode.ai/docs,
docs.grok.com/build (Grok Build, and Cursor under "agents-window"), geminicli.com/docs,
antigravity.google/docs, docs.factory.com (Factory Droid) and docs.github.com/copilot. A change there is a change of these tables.

A path is from the repository's top, or, for the user's, from one of the folders of `homes`:
`{codex}/skills`. Copilot is no harness of cuadrilla: it is here for the folders it shares.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from . import config
from .providers import codex, droid, gemini, grok

CLAUDE, CODEX, OPENCODE, CURSOR = "claude", "codex", "opencode", "cursor"
GEMINI, AGY, GROK, DROID, COPILOT = "gemini", "agy", "grok", "droid", "copilot"
COPILOT_LABEL = "GitHub Copilot"


def homes() -> dict[str, Path]:
    """The user's folders, each where its CLI looks for it."""
    home = Path.home()
    xdg = Path(os.environ.get("XDG_CONFIG_HOME") or home / ".config")
    # Claude Code's state file is in its folder only when that one is moved.
    moved = bool(os.environ.get("CLAUDE_CONFIG_DIR"))
    return {
        "home": home,
        "claude": config.claude_user_dir(),
        "claude_state": config.claude_user_dir() if moved else home,
        "agents": config.agents_home(),
        "codex": codex.codex_home(),
        "opencode": xdg / "opencode",
        "cursor": home / ".cursor",
        "gemini": gemini.user_dir(),
        "agy": home / ".gemini",
        "grok": grok.user_home(),
        "factory": droid.user_home(),
    }


@dataclass(frozen=True)
class Source:
    """A file, a folder or a glob, and the harnesses that read it."""

    path: str
    readers: tuple[str, ...]
    # Skills: the harness whose folder it is; None: the shared one, `.agents`.
    owner: str | None = None


# -- skills: folders of <name>/SKILL.md -------------------------------------------------------

# These also find a skill in folders below the skills folder, this many levels down.
NESTED = (CODEX, OPENCODE, CURSOR)
SKILL_DEPTH = 6

SKILLS = (
    Source(".claude/skills", (CLAUDE, OPENCODE, CURSOR, GROK, COPILOT), CLAUDE),
    Source(".agents/skills", (CODEX, OPENCODE, CURSOR, GEMINI, AGY, COPILOT)),
    Source(".codex/skills", (CODEX, CURSOR), CODEX),
    Source(".opencode/skills", (OPENCODE,), OPENCODE),
    Source(".cursor/skills", (CURSOR,), CURSOR),
    Source(".gemini/skills", (GEMINI,), GEMINI),
    Source(".grok/skills", (GROK,), GROK),
    Source(".factory/skills", (DROID,), DROID),
    Source(".github/skills", (COPILOT,), COPILOT),
)
USER_SKILLS = (
    Source("{claude}/skills", (CLAUDE, OPENCODE, CURSOR, GROK), CLAUDE),
    Source("{agents}/skills", (CODEX, OPENCODE, CURSOR, GEMINI, AGY, GROK, COPILOT)),
    Source("{codex}/skills", (CODEX, CURSOR), CODEX),
    Source("{opencode}/skills", (OPENCODE,), OPENCODE),
    Source("{cursor}/skills", (CURSOR,), CURSOR),
    Source("{gemini}/skills", (GEMINI, AGY), GEMINI),
    Source("{agy}/config/skills", (AGY,), AGY),
    Source("{agy}/antigravity-cli/skills", (AGY,), AGY),
    Source("{grok}/skills", (GROK,), GROK),
    Source("{factory}/skills", (DROID,), DROID),
)
SYNCED = "synced"  # {claude}/skills/synced: Claude Code's copy of the skills of claude.ai

# Claude Code's plugins, which Grok Build loads too.
PLUGIN_READERS = (CLAUDE, GROK)

# -- instructions: files and globs ------------------------------------------------------------

# Who reads a file may turn on another file or a setting: inventory._instruction_readers.
INSTRUCTIONS = (
    Source("CLAUDE.md", (CLAUDE, OPENCODE, CURSOR, GROK)),
    Source(".claude/CLAUDE.md", (CLAUDE,)),
    Source("CLAUDE.local.md", (CLAUDE, GROK)),
    Source("AGENTS.md", (CLAUDE, CODEX, OPENCODE, CURSOR, GEMINI, AGY, GROK, DROID, COPILOT)),
    Source("AGENTS.override.md", (CODEX,)),
    Source("GEMINI.md", (GEMINI, AGY)),
    Source(".claude/rules/**/*.md", (CLAUDE, GROK)),
    Source(".agents/rules/*.md", (AGY,)),
    Source(".cursor/rules/**/*.mdc", (CURSOR, GROK)),
    Source(".grok/rules/*.md", (GROK,)),
    Source(".github/copilot-instructions.md", (COPILOT,)),
    Source(".github/instructions/**/*.instructions.md", (COPILOT,)),
)
USER_INSTRUCTIONS = (
    Source("{claude}/CLAUDE.md", (CLAUDE, OPENCODE)),
    Source("{claude}/rules/**/*.md", (CLAUDE,)),
    Source("{codex}/AGENTS.md", (CODEX,)),
    Source("{codex}/AGENTS.override.md", (CODEX,)),
    Source("{opencode}/AGENTS.md", (OPENCODE,)),
    Source("{gemini}/GEMINI.md", (GEMINI, AGY)),
    Source("{agy}/AGENTS.md", (AGY,)),
    Source("{agy}/config/rules/*.md", (AGY,)),
)

# -- hooks: JSON or TOML with `hooks`: {event: [handlers, or groups of them]} -------------------

HOOKS = (
    Source(".claude/settings.json", (CLAUDE, GROK)),
    Source(".claude/settings.local.json", (CLAUDE,)),
    Source(".codex/hooks.json", (CODEX,)),
    Source(".codex/config.toml", (CODEX,)),
    Source(".cursor/hooks.json", (CURSOR, GROK)),
    Source(".gemini/settings.json", (GEMINI,)),
    Source(".agents/hooks.json", (AGY,)),
    Source(".grok/hooks/*.json", (GROK,)),
    Source(".factory/settings.json", (DROID,)),
)
USER_HOOKS = (
    Source("{claude}/settings.json", (CLAUDE,)),
    Source("{codex}/hooks.json", (CODEX,)),
    Source("{codex}/config.toml", (CODEX,)),
    Source("{cursor}/hooks.json", (CURSOR,)),
    Source("{gemini}/settings.json", (GEMINI,)),
    Source("{agy}/config/hooks.json", (AGY,)),
    Source("{grok}/hooks/*.json", (GROK,)),
    Source("{factory}/settings.json", (DROID,)),
)

# -- MCP servers: `mcpServers`, `mcp_servers` (TOML) or OpenCode's `mcp` -------------------------

MCP = (
    Source(".mcp.json", (CLAUDE, GROK)),
    Source(".codex/config.toml", (CODEX,)),
    Source("opencode.json", (OPENCODE,)),
    Source("opencode.jsonc", (OPENCODE,)),
    Source(".opencode/opencode.json", (OPENCODE,)),
    Source(".opencode/opencode.jsonc", (OPENCODE,)),
    Source(".cursor/mcp.json", (CURSOR, GROK)),
    Source(".gemini/settings.json", (GEMINI,)),
    Source(".agents/mcp_config.json", (AGY,)),
    Source(".grok/config.toml", (GROK,)),
    Source(".factory/mcp.json", (DROID,)),
)
CLAUDE_STATE = "{claude_state}/.claude.json"  # also holds each project's own servers
USER_MCP = (
    Source(CLAUDE_STATE, (CLAUDE, GROK)),
    Source("{codex}/config.toml", (CODEX,)),
    Source("{opencode}/opencode.json", (OPENCODE,)),
    Source("{opencode}/opencode.jsonc", (OPENCODE,)),
    Source("{cursor}/mcp.json", (CURSOR,)),
    Source("{gemini}/settings.json", (GEMINI,)),
    Source("{agy}/config/mcp_config.json", (AGY,)),
    Source("{grok}/config.toml", (GROK,)),
    Source("{factory}/mcp.json", (DROID,)),
)

# -- built-in tools: what each lets an agent do ------------------------------------------------

# Codex, Cursor, Antigravity, Grok Build and Factory Droid publish no full list: theirs are those their
# documentation names (Codex: also its source, core/src/tools/handlers).
TOOLS_IN_PART = (CODEX, CURSOR, AGY, GROK, DROID)
TOOLS: dict[str, dict[str, str]] = {
    CLAUDE: {
        "Agent": "Start a sub-agent with a context of its own",
        "AskUserQuestion": "Ask you a question with choices",
        "Bash": "Run shell commands",
        "CronCreate": "Schedule a prompt in the session",
        "CronDelete": "Cancel a scheduled prompt",
        "CronList": "List the scheduled prompts",
        "Edit": "Change part of a file",
        "EnterPlanMode": "Plan before writing code",
        "EnterWorktree": "Work in a Git worktree",
        "ExitPlanMode": "Hand over a plan for approval",
        "ExitWorktree": "Leave a Git worktree",
        "Glob": "Find files by name",
        "Grep": "Search in files",
        "LSP": "Ask a language server about the code",
        "ListMcpResourcesTool": "List what MCP servers offer to read",
        "Monitor": "Watch a command that runs in the background",
        "NotebookEdit": "Change a Jupyter notebook",
        "PowerShell": "Run PowerShell commands",
        "PushNotification": "Send you a notification",
        "Read": "Read files",
        "ReadMcpResourceTool": "Read something an MCP server offers",
        "SendMessage": "Message another agent",
        "Skill": "Use a skill",
        "TaskCreate": "Add a step to the task list",
        "TaskGet": "Read a step of the task list",
        "TaskList": "List the steps of the task list",
        "TaskStop": "Stop a task in the background",
        "TaskUpdate": "Update a step of the task list",
        "TodoWrite": "Keep a checklist",
        "ToolSearch": "Find and load more tools",
        "WebFetch": "Read a web page",
        "WebSearch": "Search the web",
        "Workflow": "Run a workflow of sub-agents",
        "Write": "Create or replace a file",
    },
    CODEX: {
        "apply_patch": "Create, change and delete files",
        "exec_command": "Run shell commands",
        "request_user_input": "Ask you a question",
        "send_input": "Message a sub-agent",
        "spawn_agent": "Start a sub-agent",
        "update_plan": "Keep a checklist",
        "view_image": "Look at an image",
        "wait_agent": "Wait for a sub-agent",
        "web_search": "Search the web",
        "write_stdin": "Type into a command that is running",
    },
    OPENCODE: {
        "edit": "Change part of a file",
        "glob": "Find files by name",
        "grep": "Search in files",
        "patch": "Create, change and delete files",
        "question": "Ask you a question",
        "read": "Read files and list folders",
        "shell": "Run shell commands",
        "skill": "Use a skill",
        "subagent": "Start a sub-agent",
        "todowrite": "Keep a checklist",
        "webfetch": "Read a web page",
        "websearch": "Search the web",
        "write": "Create or replace a file",
    },
    CURSOR: {
        "Delete": "Delete files",
        "Grep": "Search in files",
        "Read": "Read files",
        "Shell": "Run shell commands",
        "Task": "Start a sub-agent",
        "Write": "Create and change files",
    },
    GEMINI: {
        "activate_skill": "Use a skill",
        "ask_user": "Ask you a question",
        "enter_plan_mode": "Plan before writing code",
        "exit_plan_mode": "Hand over a plan for approval",
        "get_internal_docs": "Read Gemini CLI's own documentation",
        "glob": "Find files by name",
        "google_web_search": "Search the web",
        "grep_search": "Search in files",
        "list_directory": "List a folder",
        "list_mcp_resources": "List what MCP servers offer to read",
        "read_file": "Read a file",
        "read_many_files": "Read several files",
        "read_mcp_resource": "Read something an MCP server offers",
        "replace": "Change part of a file",
        "run_shell_command": "Run shell commands",
        "web_fetch": "Read a web page",
        "write_file": "Create or replace a file",
        "write_todos": "Keep a checklist",
    },
    AGY: {
        "ask_question": "Ask you a question",
        "call_mcp_tool": "Use a tool of an MCP server",
        "edit_file": "Change part of a file",
        "generate_image": "Create or change an image",
        "invoke_subagent": "Start a sub-agent",
        "manage_task": "Watch and stop tasks in the background",
        "read_file": "Read a file",
        "run_command": "Run shell commands",
        "schedule": "Schedule work",
        "search_web": "Search the web",
        "send_message": "Message another agent",
        "write_file": "Create or replace a file",
    },
    GROK: {
        "Bash": "Run shell commands",
        "Edit": "Create and change files",
        "Grep": "Search in files",
        "Read": "Read files",
        "WebFetch": "Read a web page",
        "WebSearch": "Search the web",
    },
    DROID: {
        "ApplyPatch": "Change files with a patch",
        "Create": "Create a file",
        "Edit": "Change part of a file",
        "Execute": "Run shell commands",
        "Glob": "Find files by name",
        "Grep": "Search in files",
        "LS": "List a folder",
        "Read": "Read a file",
        "TodoWrite": "Keep a checklist",
    },
}
