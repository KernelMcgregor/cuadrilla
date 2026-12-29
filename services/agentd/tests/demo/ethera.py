"""What shapes the agents of Ethera, the project of the hands-on screens (36 to 38, and 48): AlphaLox's
two repos under another name, with the design's skills, instructions, hooks and MCP servers, the
user's own skills and a Claude Code plugin."""

from __future__ import annotations

import json
from pathlib import Path

from .repo import write

MIGRATIONS = """\
# Migrations

Use this skill whenever a change needs a **database migration**.

## Steps

1. Change `schema.prisma`
2. Run `pnpm prisma migrate dev --name <change>`
3. Check the SQL it wrote before committing

## Never

| Don't | Because |
|---|---|
| Edit an applied migration | Production already ran it |
| Drop a column in one step | Deploys run old and new code together |
"""


def skill(folder: str, name: str, description: str, text: str = "") -> dict[str, str]:
    text = text or f"# {name}\n\n{description}\n"
    front = f"---\nname: {name}\ndescription: {json.dumps(description)}\n---\n"
    return {f"{folder}/{name}/SKILL.md": f"{front}\n{text}"}


RELEASE = "Cut a release: bump the version, update the changelog, open the PR into next."
RELEASE_STEPS = """\
# Release

1. Bump the version
2. Update the changelog
3. When the tests pass, open a pull request into `next`.
"""
# Also a skill of OpenTicker, for the Automation page (screen 31).
RELEASE_SKILL = skill(".claude/skills", "release", RELEASE, RELEASE_STEPS)

FOLDER = {
    **RELEASE_SKILL,
    **skill(".agents/skills", "api-style", "How this API names routes, errors and pagination."),
    **skill(
        ".claude/skills",
        "migrations",
        "Write and check a database migration with Prisma.",
        MIGRATIONS,
    ),
    **skill(".agents/skills", "e2e", "Run and fix the Playwright tests against the Preview."),
    "AGENTS.md": "# Ethera\n\nTwo repos: backend and frontend.\n",
    ".claude/settings.json": json.dumps(
        {
            "hooks": {
                "PostToolUse": [
                    {
                        "matcher": "Edit|Write",
                        "hooks": [{"type": "command", "command": "pnpm prettier --write ."}],
                    }
                ],
                "Stop": [{"hooks": [{"type": "command", "command": "pnpm typecheck"}]}],
            },
            "enabledPlugins": {"superpowers@demo": True},
        }
    ),
    ".mcp.json": json.dumps(
        {
            "mcpServers": {
                "postgres": {"command": "postgres-mcp", "env": {"DATABASE_URL": "x"}},
                "figma": {"type": "http", "url": "https://mcp.figma.example/mcp"},
            }
        }
    ),
}

PLUGIN = ".claude/plugins/cache/demo/superpowers"
SYNCED = ".claude/skills/synced/org/account"
USER = {
    **skill(
        ".claude/skills", "commit-message", "Conventional commit messages from the staged diff."
    ),
    **skill(".claude/skills", "release", "My old release steps."),
    # Claude Code's copies of the skills of claude.ai.
    **skill(SYNCED, "docs", "Make and edit documents to share and comment on."),
    **skill(SYNCED, "pdf", "Read, fill, merge and split PDF files."),
    **skill(SYNCED, "xlsx", "Open, edit and build spreadsheets."),
    **skill(f"{PLUGIN}/skills", "brainstorming", "Turn an idea into a design before writing code."),
    f"{PLUGIN}/.claude-plugin/plugin.json": json.dumps({"name": "superpowers"}),
}


def write_files(folder: Path, user: Path) -> None:
    write(folder, FOLDER)
    for repo in ("backend", "frontend"):
        write(folder / repo, {"CLAUDE.md": f"# {repo}\n"})
    write(user, USER)
    installed = {"superpowers@demo": [{"scope": "user", "installPath": str(user / PLUGIN)}]}
    record = {"version": 2, "plugins": installed}
    write(user, {".claude/plugins/installed_plugins.json": json.dumps(record)})
