# cuadrilla

cuadrilla (a working name) is an agent-first IDE: you direct teams of coding agents that talk to
each other, with Git, terminals, a browser preview and memory built around them. You open a folder,
as in VS Code, and each message you send starts a chat that a team of agents works on, with any
coding agent and model. The
product is described in [docs/spec.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/spec.md) and the order of work in
[docs/build-plan.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/build-plan.md). Its agent service started from the code of Spartito
(MIT, see `NOTICE`). It used to be called openfleet: the `openfleet` command still works for
one release ([upgrading from `openfleet`](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/usage.md#upgrading-from-openfleet)).

What runs today is that service: it runs Claude Code, Codex, OpenCode, Cursor, Gemini CLI, Antigravity CLI, Grok Build and Factory Droid agents headless and in
parallel, each in its own git worktree and branch. You steer them through one orchestrator agent
(shown as *Maestro*) from a web dashboard or the command line, instead of managing many terminal
sessions by hand.

```
you ── orchestrator (Maestro)
        └─ project ── project lead (in the project's main checkout)
                        ├─ worker    (own git worktree, branch orch/<agent-id>)
                        ├─ reviewer  (reads the worker's worktree after it finishes)
                        └─ ...
```

The command is `cuadrilla`; the Python package and its distribution are `agentd`
(`services/agentd`). The internal names stay as they were: the `orch` MCP server and its tools,
the `ORCH_*` variables, `~/.orchestrator`, `orch.db` and the agents' `orch/` branches
([ADR 0004](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/adr/0004-working-name.md)).

## Features

- One conversation with an orchestrator agent that briefs a project lead per project; leads
  start and coordinate their own agents.
- Agents run headless (`claude -p`, `codex exec`) in parallel, each in its own git worktree and
  branch, or in a worktree shared with another agent (review, test, fix).
- Packaged roles: orchestrator, lead, planner, worker, reviewer, tester, explorer, test-runner,
  curator; custom roles are Markdown files.
- Results travel up automatically: a parent is woken with its agents' answers when they are
  done; tasks can depend on each other and embed another agent's answer.
- Web dashboard: conversations, tool calls, queued messages, model and effort per agent,
  context size, tokens and cost.
- Model and effort per tier (orchestrator, lead, worker), per provider, globally or per
  project; per-agent overrides.
- An automation profile per project, set in the desktop app: Hands-on (you test, commit and open
  the pull request), Review (agents commit and open a draft) or Autopilot (they also merge into the
  branches you list). A chat can have its own
  ([docs/automation.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/automation.md)).
- Work is done when it passes the project's checks and a review agent, or when you say so, not when
  an agent does.
- The hands-on loop in the desktop app: a finished change starts its Preview, you comment on the page, the same
  agents change it, and you commit the files and hunks you choose and open the pull request.
- One page with every skill, instruction file, hook, MCP server and role that shapes a project's
  agents, which programs read each, and an editor for the project's skills.
- Persistent task board per project, and a list of decisions that wait for you.
- Automatic compaction of long conversations, automatic archiving of finished agents, keeping
  the machine awake while agents work, desktop notifications.
- The dashboard as a desktop application: a background service, an installable page,
  notifications whose click opens the agent or decision, and its own window (`cuadrilla app`).
- No daemon: every turn is its own process; all state is in one SQLite database.

## Requirements

- macOS or Linux (see [Platform support](https://github.com/KernelMcgregor/cuadrilla#platform-support)).
- Python 3.14 and [uv](https://docs.astral.sh/uv/).
- `git`.
- At least one of the eight supported CLIs, installed and logged in: `claude` (Claude Code),
  `codex` (Codex), `opencode` (OpenCode, 2.2.3 or later), `cursor-agent` (Cursor), `gemini` (Gemini CLI, 0.74 or later), `agy` (Antigravity CLI, 1.6 or later) `grok` (Grok Build, 2.0 or later) or `droid` (Factory Droid). `cuadrilla providers` shows which of them this machine can run; new projects
  and agents, the orchestrator agent included, get an available one, and a provider can be
  chosen per project and per agent. `cuadrilla chat` needs `claude`. Details:
  [docs/providers.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/providers.md).

## Installation

### The Mac app

cuadrilla ships as a Mac application, `cuadrilla.app`, attached to each
[GitHub Release](https://github.com/KernelMcgregor/cuadrilla/releases); it is not on a package
index. Open the `.dmg` and drag `cuadrilla` into Applications. The build is not signed yet
([#68](https://github.com/KernelMcgregor/cuadrilla/issues/68)), so the first time, right-click
the app and choose **Open**, then **Open** again.

The app needs nothing installed beforehand but `git` and a signed-in `claude` (Claude Code). It
carries the service and [uv](https://docs.astral.sh/uv/): its first launch downloads Python 3.14
and the service's packages into `~/Library/Application Support/cuadrilla/` (about 160 MB, a
minute or so), and the status bar says *Setting up* meanwhile. Later launches reuse them, and a
new version of the app sets them up again. The app uses the real home, `~/.orchestrator`, and
the port 8787, and starts the service there unless one already runs. It says when a newer release
is out ([apps/desktop](https://github.com/KernelMcgregor/cuadrilla/blob/main/apps/desktop/README.md#updates)).
**cuadrilla › Install Command Line Tool…** puts its `cuadrilla` command on the PATH, as
`/usr/local/bin/cuadrilla`.

To build the app yourself, from a checkout with Node, pnpm and uv: `pnpm install`, then
`pnpm package`. The app and the `.dmg` land in `apps/desktop/dist/`
([packaging](https://github.com/KernelMcgregor/cuadrilla/blob/main/apps/desktop/README.md#packaging)).

### From a checkout

The command line and the dashboard of the service, without the desktop app: install them from a
checkout of this repository, in its `services/agentd` directory:

```sh
uv tool install --python 3.14 --editable '.[app,menubar]'    # puts `cuadrilla` on the PATH
cuadrilla --help
```

The extras bring the native window of `cuadrilla app` (`app`) and the macOS menu-bar item
(`menubar`; nothing on Linux). On Linux, `app` pulls in PyQt6, which is GPL-3.0-only: see
[docs/desktop.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/desktop.md#optional-dependencies). `--python 3.14` picks the Python
the package needs even when uv's default is older; uv downloads it if it is missing.

Without the extras (`--editable .`), `cuadrilla app` opens a browser window, and on macOS
notifications do not come from cuadrilla itself. Remove the install with
`uv tool uninstall agentd`. To run the checkout without installing it, see
[Development](https://github.com/KernelMcgregor/cuadrilla#development).
Installed under an earlier name (the command `spartito` or older)? See
[Upgrading to the distribution name `agentd`](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/usage.md#upgrading-to-the-distribution-name-agentd).

cuadrilla keeps its state in `~/.orchestrator/`. Set `ORCH_HOME` to use another directory.

**Upgrading.** `cuadrilla version` shows the version and the kind of install, and
`cuadrilla upgrade` prepares an upgrade: it backs the state up, prints the commands for your
install (for the install above: `git pull` in the checkout, then the same `uv tool install`
line) and what to restart afterwards. The command line makes no network request on its own;
the Mac app asks GitHub for the latest release once at launch. The steps:
[docs/usage.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/usage.md#upgrading).
What each release changed: [CHANGELOG.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/CHANGELOG.md).

## Quick start

Register a git repository as a project (a folder without Git works too:
[concepts](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/concepts.md#folders-without-git)). Its currently checked-out branch becomes the
project's base branch, from which agent branches start, and the first available provider its
default (`--provider codex` chooses one):

```sh
cuadrilla project add ~/src/my-app
# added my-app  /home/dev/src/my-app  (base branch: main, provider: claude)
```

**Through the orchestrator.** The recommended way: the dashboard as a background service, and
cuadrilla as an application:

```sh
cuadrilla service install   # dashboard at http://127.0.0.1:8787, in the background and at login
cuadrilla app install       # a launcher with cuadrilla's own name and icon
cuadrilla app               # or open cuadrilla like any application
```

The service is a launchd agent on macOS and a systemd user unit on Linux, restarted when it
fails. The launcher is `~/Applications/cuadrilla.app` on macOS and a desktop entry on Linux;
notifications come from cuadrilla, and a click opens the agent or decision (macOS: once
cuadrilla is allowed to notify; Linux: with libnotify 0.7.10 or later). Both are undone with
`cuadrilla service uninstall` and `cuadrilla app uninstall`. The dashboard has no login: keep it
on the loopback address (the default), as anyone who can reach it controls agents that run
code ([docs/usage.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/usage.md#dashboard)). Details per platform:
[docs/desktop.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/desktop.md).

Without the service or the window (or where no window is available): `cuadrilla web` serves
the dashboard at `http://127.0.0.1:8787` until Ctrl-C; open it in a browser.

Select **Maestro** and describe the goal, for example: *"In my-app, fix the login redirect
loop. Have a worker implement it with Claude and a reviewer check it with Codex."* The
orchestrator passes the brief to the project lead, which starts the agents. They appear in the
left-hand list as they start; click one to follow its conversation. When the lead's agents are
done, the lead reports to the orchestrator, which reports to you. Alternatively, `cuadrilla chat`
opens the orchestrator as an interactive Claude Code session in the terminal: a separate
conversation with the same tools and the same state.

**Directly from the command line.**

```sh
cuadrilla spawn -p my-app -n fix-login "Fix the redirect loop after login. Add a regression test."
# fix-login-3f2a  run 1  /home/dev/.orchestrator/worktrees/my-app/fix-login-3f2a

cuadrilla logs fix-login-3f2a -f     # follow what it does
cuadrilla wait fix-login-3f2a        # block until it is done
cuadrilla status fix-login-3f2a      # result, commits and changes in its worktree
```

The worker commits on branch `orch/fix-login-3f2a`. Review and merge it yourself; agents do
not merge:

```sh
cd ~/src/my-app
git log --oneline main..orch/fix-login-3f2a
git merge orch/fix-login-3f2a
cuadrilla archive fix-login-3f2a     # hide it from the lists; everything is kept
```

## How it fits together

Every agent is a headless Claude Code, Codex, OpenCode, Cursor, Gemini CLI, Antigravity CLI, Grok Build or Factory Droid session with a role. A message to an agent
starts a *turn*: `cuadrilla`, the dashboard or the MCP server records it in a SQLite database
under `~/.orchestrator/` and starts one detached runner process, which runs the CLI in the
agent's worktree and records its output as events. The orchestrator and the project leads
get the `orch` MCP tools to start agents, wait for them, keep the task board and ask you for
decisions; when an agent and its sub-agents are done, their parent receives their answers in
an automatic notification turn. The command line, the dashboard, the desktop window and the
MCP tools are views on the same database. More: [docs/concepts.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/concepts.md),
[docs/architecture.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/architecture.md).

## Documentation

- [docs/concepts.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/concepts.md): orchestrator, leads, roles, worktrees, turns, results.
- [docs/automation.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/automation.md): how far agents go without you: the presets, done means, the hands-on loop, skills.
- [docs/usage.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/usage.md): every command and option, and the dashboard.
- [docs/agents.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/agents.md): MCP tools, queue, dependencies, notifications, decisions, archiving, compaction, cost.
- [docs/configuration.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/configuration.md): model and effort, settings, loadout, roles, providers, files.
- [docs/providers.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/providers.md): the supported harnesses, which are available, how a provider is chosen, moving an agent.
- [docs/board.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/board.md): the task board across projects.
- [docs/desktop.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/desktop.md): background service, installable page, notifications, `cuadrilla app`, menu bar.
- [docs/desktop-checklist.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/desktop-checklist.md): manual checks of the desktop app.
- [docs/architecture.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/architecture.md): how it works at run time, limitations, code layout.
- [docs/releasing.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/releasing.md): the version and cutting a GitHub Release.
- [CONTRIBUTING.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/CONTRIBUTING.md): setup, checks, conventions, pull requests, bug reports.
- [ROADMAP.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/ROADMAP.md): where cuadrilla is heading, in phases, with the open questions.

## Platform support

Developed and used on macOS; Linux is supported, with parts not yet tested on a real machine;
Windows is not supported (process handling relies on POSIX process groups and sessions).
Details and other limitations:
[docs/architecture.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/architecture.md#platform-support-and-limitations); the desktop
features per platform: [docs/desktop.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/desktop.md#platform-support).

## Development

From a checkout of this repository, in its `services/agentd` directory (the Python service),
an install that runs the checkout's code:

```sh
uv tool install --editable '.[app,menubar]'    # puts `cuadrilla` on the PATH
```

Or no install at all, prefixing every command with `uv run` inside `services/agentd`
(`uv run cuadrilla …`). The checks, there:

```sh
uv sync
uv run pytest                  # uses a fake provider and real git worktrees; no claude/codex calls
uv run pytest -n auto          # the same in parallel (pytest-xdist): about 6x faster, the usual way
uv run ruff check . && uv run ruff format --check .
node --check src/agentd/web/static/app.js
```

How to contribute, the checks a change must pass and how to report a bug:
[CONTRIBUTING.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/CONTRIBUTING.md).

## License

MIT, see [LICENSE](https://github.com/KernelMcgregor/cuadrilla/blob/main/LICENSE).
