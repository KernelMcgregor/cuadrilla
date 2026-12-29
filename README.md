<div align="center">

<img src="https://raw.githubusercontent.com/KernelMcgregor/cuadrilla/main/docs/images/logo.png" alt="" width="112">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/KernelMcgregor/cuadrilla/main/docs/images/wordmark-dark.svg">
  <img src="https://raw.githubusercontent.com/KernelMcgregor/cuadrilla/main/docs/images/wordmark-light.svg" alt="cuadrilla" height="64">
</picture>

**The IDE for teams of coding agents.**

Open a folder, say what you want, and a crew of agents (Claude Code, Codex, OpenCode, Cursor,
Gemini CLI and more) plans it, splits it, builds it in parallel and hands it back for review.

[![Release](https://img.shields.io/github/v/release/KernelMcgregor/cuadrilla?include_prereleases&label=release&color=c8102e)](https://github.com/KernelMcgregor/cuadrilla/releases)
[![CI](https://github.com/KernelMcgregor/cuadrilla/actions/workflows/ci.yml/badge.svg?branch=next)](https://github.com/KernelMcgregor/cuadrilla/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-111113)](https://github.com/KernelMcgregor/cuadrilla/blob/main/LICENSE)
[![macOS](https://img.shields.io/badge/macOS-supported-111113?logo=apple)](https://github.com/KernelMcgregor/cuadrilla#platform-support)

[Download](https://github.com/KernelMcgregor/cuadrilla/releases) ·
[Quick start](https://github.com/KernelMcgregor/cuadrilla#quick-start) ·
[Docs](https://github.com/KernelMcgregor/cuadrilla#documentation) ·
[Roadmap](https://github.com/KernelMcgregor/cuadrilla/blob/main/ROADMAP.md)

<br>

<img src="https://raw.githubusercontent.com/KernelMcgregor/cuadrilla/main/docs/images/chat.png" alt="A chat in cuadrilla: the lead splits a task between two workers, their edits stream in, and the Progress panel shows each agent's checklist" width="900">

</div>

---

> A *cuadrilla* is a bullfighter's crew: a team of specialists who work as one around a single
> goal. This one writes code.

## Why cuadrilla

Coding agents got good enough to work on their own, so the bottleneck moved to *you*: one
terminal per agent, branches to keep apart, results to copy from one session to the next, and no
idea which one is waiting for an answer. Terminals built for agents, like
[cmux](https://github.com/manaflow-ai/cmux), make many sessions easier to watch. cuadrilla goes
one step further and organizes the work itself.

- **You talk to one lead, not ten terminals.** Each message starts a chat. A lead agent plans
  the task, starts the workers it needs and tells you when it's done.
- **Agents work in parallel without stepping on each other.** Each gets its own Git worktree and
  branch, they message each other directly, and they can work across several repos at once
  (a frontend and a backend, say).
- **Any agent, any model.** Mix Claude Code, Codex, OpenCode, Cursor, Gemini CLI, Antigravity
  CLI, Grok Build and Factory Droid in one team, and pick the model and effort per agent.
- **As hands-on or hands-off as each project needs.** Review every change yourself, let agents
  open draft pull requests, or let them merge into the branches you allow.
- **Done means done.** Work is finished when it passes the project's checks and a review agent,
  or when you say so, not when an agent claims it is.

## Features

**Chats run by a team.** A lead plans the work, splits it between workers and a reviewer, and
keeps a live checklist per agent (the screenshot above). Follow every edit and command as it
happens, or step away and read the summary.

<table>
<tr>
<td width="50%" valign="top">

### Commit exactly what you choose

Every change, grouped by file, repo and agent. Tick the files and hunks to keep, write the
message, and open the pull request in one click.

</td>
<td width="50%" valign="top">

### Test it in the Preview

A finished change starts its dev server in the app. Click any element on the page and tell the
agents what to change; the same agents pick it up.

</td>
</tr>
<tr>
<td valign="top">
<img src="https://raw.githubusercontent.com/KernelMcgregor/cuadrilla/main/docs/images/changes.png" alt="The Changes tab with a checkbox per file and per hunk, and a commit box for two repos">
</td>
<td valign="top">
<img src="https://raw.githubusercontent.com/KernelMcgregor/cuadrilla/main/docs/images/preview.png" alt="The Preview tab with an element picked and a note for the agent">
</td>
</tr>
<tr>
<td colspan="2" valign="top">

### Automation per project

**Hands-on**, **Review** or **Autopilot**, or your own mix: plan first or not, who commits,
when a pull request opens, which branches agents may merge into.

</td>
</tr>
<tr>
<td colspan="2" align="center">
<img src="https://raw.githubusercontent.com/KernelMcgregor/cuadrilla/main/docs/images/automation.png" alt="Project settings: the Hands-on, Review and Autopilot presets and the settings under them" width="720">
</td>
</tr>
</table>

And also:

- **Source control built in:** a commit graph, branches, stashes, pull requests with their
  checks and review threads, GitHub and GitLab.
- **Workflows:** reusable step-by-step recipes (plan, build, review, ship) with roles, drawn on a
  canvas.
- **Skills and tools in one place:** every skill, instruction file, hook, MCP server and role
  your agents see, which programs read each, and an editor for your skills.
- **Memory:** what agents learn about a project is kept, and you choose what stays.
- **Inbox and notifications:** plans to approve, questions and reviews, in one list.
- **Usage:** tokens and cost per chat, agent and model.
- **Overnight mode:** queue work before bed and read the morning summary.
- **Local first:** the app and its agents run on your Mac, and all state is one local SQLite
  database.

## How it works

```
you ── chat ── lead (plans, splits, checks)
                ├─ worker    (own Git worktree and branch)
                ├─ worker    (another worktree, in parallel)
                └─ reviewer  (reads the workers' changes)
```

Every agent is a headless session of a coding CLI with a role. A message to an agent starts a
*turn*: cuadrilla records it in a local SQLite database and runs the CLI in the agent's
worktree. Leads get tools to start agents, wait for them, message them and ask you for
decisions; when agents finish, their answers go back to whoever started them. The desktop app,
the web dashboard, the command line and the agents' tools are all views on the same database.
More: [concepts](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/concepts.md) and
[architecture](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/architecture.md).

The command is `cuadrilla`; the Python package and its distribution are `agentd`
(`services/agentd`). The internal names stay as they were: the `orch` MCP server and its tools,
the `ORCH_*` variables, `~/.orchestrator`, `orch.db` and the agents' `orch/` branches
([ADR 0004](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/adr/0004-working-name.md)).
The product's behaviour is described in
[docs/spec.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/spec.md).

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
Installed under an earlier name? See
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

## Contributing

Issues and pull requests are welcome. Read
[CONTRIBUTING.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/CONTRIBUTING.md) first: setup, the checks a
change must pass, and how to report a bug.

## License

MIT, see [LICENSE](https://github.com/KernelMcgregor/cuadrilla/blob/main/LICENSE) and
[NOTICE](https://github.com/KernelMcgregor/cuadrilla/blob/main/NOTICE).
