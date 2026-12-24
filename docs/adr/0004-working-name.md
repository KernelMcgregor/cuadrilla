# ADR 0004: The working name lives in one constant; the package is `agentd`

**Status:** accepted, 2026-12-14

## Context

The code still carried Spartito's names: the command `spartito`, the distribution `spartito`,
the Python package `orchestrator`, "Spartito" in the window, the notifications, launchd labels,
bundle identifiers and the docs. The product's name, `openfleet`, is a working one and will
change again (issue #4), so a rename should be cheap.

## Decision

- **The product's name is `config.PROJECT_NAME`** (`services/agentd/src/agentd/config.py`).
  `config.SLUG` is derived from it and names the command (`config.CLI_NAME`), the launchd and
  systemd label (`local.<slug>.web`), the launcher's bundle identifier (`local.<slug>.app`)
  and desktop entry, the interpreter copy in the bundle, the notification identifiers and the
  release check's `User-Agent`. Every text shown at run time names the product through these.
  `tests/test_command_name.py` fails if any other string the package uses holds the name, if
  pyproject's script is not `CLI_NAME`, or if the dashboard's fallback command differs from it.
- **The Python package and distribution are `agentd`**, after their directory
  `services/agentd`, not after the product. Every process and definition runs
  `<python> -m agentd …`. They do not change when the product is renamed.
- **These internal names stay** as they are, because changing them would break existing state
  and there is no migration: the home `~/.orchestrator` and `orch.db`; the `ORCH_*` variables;
  the `orch` MCP server and its `mcp__orch__` tools; the `[orch notification]` marker; a
  project's `.orch/` folder; the agents' `orch/` branches; the role and agent id
  `orchestrator` and the settings tier `orchestrator`; `"tool": "orchestrator"` in
  `/api/ping`, which tells a running dashboard server apart; and the stored MCP server origin
  `'spartito'` (`mcp.ORIGIN`), since rows of another origin are not wired.

## Renamed to cuadrilla (2026-12-22, #395)

The owner renamed the project from openfleet to **cuadrilla** (spelled exactly so).
`config.PROJECT_NAME` is `cuadrilla`, so the command, the service's label
(`local.cuadrilla.web`), the launcher and the notifications follow; the desktop app is
`cuadrilla.app`. The command's former name stays for one release: pyproject installs
`openfleet` next to `cuadrilla`, both running `agentd.cli:main`, which prints a one-line notice
when started as `cli.ALIAS` (`docs/usage.md#upgrading-from-openfleet`). The release after removes
the script and `cli.ALIAS`.

These internal names keep `openfleet`, like the `orch` names above, because no user reads them
and changing them is churn across the workspace: the workspace packages `@openfleet/*`, the
desktop app's preload bridge `window.openfleet` (`OpenfleetApi`), the `OPENFLEET_*` variables of
the desktop app and its tests, the `X-Openfleet-Agent` and `X-Openfleet-Worktree` headers and the
`application/x-openfleet-panel` drag type. The owner renamed the repository to
`KernelMcgregor/cuadrilla` on 2026-12-22, and its URL changed everywhere; GitHub redirects the
old one. The project board's title stays until the owner renames it.

## What a future rename touches

1. `config.PROJECT_NAME`.
2. The key of `[project.scripts]` in `services/agentd/pyproject.toml` (a test pins it to
   `CLI_NAME`), and pyproject's `description`.
3. The fallback command in `web/static/app.js` and `web/static/board.js`, and the orchestrator's
   role prompt `roles/orchestrator.md`, which names the tool (tests pin both).
4. Prose: README, `docs/`, `CONTRIBUTING.md`, `ROADMAP.md`, `AGENTS.md`, the skills, and the
   comments and docstrings of the package. A search and replace; no test depends on it.
5. A line in `CHANGELOG.md`: an installed service and launcher keep the old label and must be
   uninstalled with the old command first (`docs/usage.md`).
6. The desktop app's names: `productName`, `appId` and the dmg's name in
   `apps/desktop/electron-builder.yml`, the window titles, and the link "Install Command Line
   Tool…" makes (`apps/desktop/src/main/cliTool.ts`).
7. The former name as an alias for one release: `cli.ALIAS` and its `[project.scripts]` entry.

## Consequences

- An install made before this change runs `-m orchestrator` and stops working once the
  checkout has the new code. `docs/usage.md#upgrading-to-the-distribution-name-agentd` gives
  the steps.
- The distribution `agentd` is not this project's on PyPI. openfleet ships as a Mac
  application on its GitHub Releases instead (#83): the release check asks those, and
  `upgrade` names no index.
- Upstream's attribution bot and URLs (`spartito-dev[bot]`, `foszto/spartito`) are not
  product names here. #84 removed the bot (openfleet has no GitHub App yet, so `bot_coauthor`
  is off by default) and set `PROJECT_URL` to openfleet's repository.
