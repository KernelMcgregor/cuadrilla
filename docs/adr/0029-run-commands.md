# ADR 0029: Run commands

**Status:** accepted, 2026-12-27

## Context

To try what a chat made, its project has to run: often a front end and a back end, each in a
repository of its own. Until now the owner typed the commands in each chat's terminal, or kept a
`.claude/launch.json` for the dev servers the service starts. The owner decided (#676, screen 33)
that cuadrilla finds the commands, asks once whether they are right, and runs each in a terminal
of its own with its port.

## Options

Where they are kept:

1. **In a file of the repository,** as `.claude/launch.json` is. A pull request, or an agent in its
   worktree, could then change what one click runs on the owner's machine.
2. **In a table of the service,** as automation profiles are ([ADR 0026](0026-automation-profiles.md)).

What runs them:

1. **The service, as its dev servers** (`devserver.py`). Their output goes to a log: no colours, no
   keys to press, and a second way to show a terminal.
2. **The desktop app's terminals** (`terminals.ts`), which already outlive a reload.

## Decision

- **Found in each repository's files** (`run_commands.py`), the first of: `.claude/launch.json`,
  `Procfile.dev`, a `dev` or `start` script of `package.json`, a target of the `Makefile`, Django,
  FastAPI or Flask in Python, `Procfile`, a compose file. What the other files have, and what a
  folder of several repositories has itself, is offered beside it, not taken.
- **Nothing runs before the owner confirms.** A command out of a repository is someone else's code.
  Until then the files are read each time; what was confirmed is kept in the table
  `run_commands`, on this machine only, and the files no longer change it. `.claude/launch.json`
  keeps its own use for the service's dev servers.
- **The service says what a chat runs, the app runs it.** For each command: its repository in the
  chat's worktree, and its variables. The app's page can't ask for that, only
  its main process.
- **A port each.** `PORT` is the one the command asks for while nothing listens there, so the
  first chat gets the usual port, else one of the chat's range, counted from its end: the first is
  the `PORT` of the chat's agents.
- **`ORCH_RUN`** marks what a command starts, so that a server found on any port, also one that
  ignores `PORT`, is shown beside the command it belongs to.
- **They end with the chat:** archived or deleted, its run commands stop. Its shells stay the
  owner's to close.
- **Agents are told of the confirmed commands** in their context. When a task needs another one,
  they run it and say so in the chat. They have no tool that changes the default. The service's
  local API does, and only with the owner's secret when the app started the service (#694,
  [ADR 0028](0028-permissions-per-harness.md)): the app's next Run runs what is kept.

## Consequences

- With the app closed, nothing of this runs.
- Two servers of a project that must find each other need fixed ports, or a proxy that reads them:
  a second chat gets other ports, and no command is told those of the others.
- They also start by themselves when a chat is ready to test, where the profile's
  `preview_autostart` says so ([ADR 0026](0026-automation-profiles.md#ready-to-test-678)): only the
  confirmed ones, as ever.
