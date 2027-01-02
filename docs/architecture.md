# Architecture

How cuadrilla works at run time, its platform support and limitations, and how the code is
laid out.
The functions behind each part, with lines: [codebase-map.md](codebase-map.md).

- [How it works at run time](#how-it-works-at-run-time)
  - [Processes](#processes)
  - [State](#state)
  - [Logs](#logs)
  - [Permissions and providers](#permissions-and-providers)
- [Platform support and limitations](#platform-support-and-limitations)
- [Code layout](#code-layout)
  - [Modules](#modules)
  - [Layers](#layers)

## How it works at run time

### Processes

There is no daemon. `cuadrilla`, the dashboard and the MCP server write to a SQLite database and
start one detached runner process (`python -m agentd.runner <run-id>`) per turn. The
runner waits for dependencies, creates the worktree if needed, runs `claude -p
--output-format stream-json`, `codex exec --json`, `opencode run --format json`, `cursor-agent -p
--output-format stream-json`, `gemini --output-format stream-json`, `agy --output-format
stream-json`, `grok --prompt-file <file> --output-format streaming-json` or `droid exec -f
<file> -o stream-json`, and turns the output into uniform events. Every turn is its own process, and the command line, the
dashboard and the MCP server read the same database, so they can be used side by side.

The CLI runs in the runner's process group, but what it starts need not stay there. An
opencode turn starts a private server of its own (`--standalone`), which runs the agent's
commands through a pty helper; the server, the helper and each shell have process groups of
their own, as Claude Code's shells have sessions of their own. A stop, or the end of a lead's
turn after its answer, therefore ends the CLI's descendants and the groups and sessions they
created, not only the runner's group.

While the dashboard's server runs (the background service, or the one the desktop app starts), it
also does what no turn does: it looks for the chats' servers, ticks overnight mode, and watches the
chats' pull requests.

**The checks of pull requests** (`core/pull_watch.py`). About once a minute the server asks GitHub
or GitLab, through your `gh` or `glab`, how the checks of each chat's pull request stand, with the
app open or not. It looks at the chats that are neither done nor archived and whose branch was
pushed, and stops once the pull request is merged or closed. `/api/state` and `/api/live` carry the
result as `pull_checks`, and each head commit keeps its own in the database.

- **A check** is `queued`, `running`, `passed`, `failed` or `skipped`, with its link and whether the
  host requires it. A job that may fail counts as skipped when it does.
- **A commit** is `failed` once one check is, `passed` once all have ended, `running` in between.
  `not_started` and `none` differ: a host lists a commit's checks only some time after the push, so
  a commit without any is `not_started` for three minutes after it was first seen, and only then
  `none`. Checks that come later still count.
- **The rate limit:** below 20% left it asks every five minutes. Below 5%, or once the host refuses,
  it waits until the limit starts again. `error` then says so, and the checks are the last ones
  seen. So it does when they weren't read for 11 minutes, whatever the reason.
- **The log of a failed check** is read only when it is asked for: its last 20,000 characters,
  redacted, never stored, and marked as data for any agent that gets it.

### State

State lives under `~/.orchestrator/` (or `$ORCH_HOME`):

- `orch.db`: projects, agents, turns, events, usage, settings, budgets, board, decisions,
  notices;
- `worktrees/<project>/<name>/`: the agents' worktrees, each named as its branch;
- `workspace/`: the orchestrator's working directory;
- `run/`: files about live processes: the running dashboard server's `web.json`, locks and
  markers, the browser profile of `cuadrilla app`;
- `backups/`: backups of the state ([state.md](state.md)).

The full list of files: [configuration.md](configuration.md#files).

### Logs

Per turn in `logs/run-<id>/`: the CLI's raw output stream, stderr, `result.md` (the full
final answer, or the error of a failed turn) and `result.json` for a structured answer. On
macOS the background service writes to `logs/web.log`; the window of `cuadrilla app` writes to
`logs/app.log`.

### Permissions and providers

What an agent may do without asking comes from its chat's automation profile, read once per step
of a workflow, else per turn (`approvals.py`, table `step_permissions`). The provider turns the level
into its program's own options and adds the deny list (`permissions.py`);
`cuadrilla spawn --permission` overrides the mode per agent. A program that would ask yields an `ask` event: the
runner answers it when the owner allowed the same in the chat, else it stops the turn and records
a decision of kind `permission`. Claude Code asks on its stream and waits on stdin, which the
runner keeps open until the result; OpenCode and Gemini CLI refuse by themselves, and the runner ends
the turn. The table by program: [providers.md](providers.md#permissions).

The calls to an MCP server added in cuadrilla go another way (`outside_changes.py`; the access and the tools
are in `connection_access.py`). The program asks for each one in every mode (`RunContext.held`), the runner asks it which
tools the server has now, and answers: run it, or refuse it with the reason, and the turn goes on. A change that
waits is a decision of kind `outside_change`, which keeps a digest of the call; the same call runs once after you confirmed it
(table `confirmed_calls`).

Providers implement a small protocol (`providers/base.py`); further providers can be
registered with `ORCH_PROVIDERS="name=package.module:Class"`. Details:
[configuration.md](configuration.md#providers-and-permissions).

Which providers can run is checked per process (`core/availability.py`): each CLI is looked
for on `PATH` and in the usual install directories and asked `--version`, opencode also
`auth list`, Cursor `status` and Antigravity CLI `login --status` (`providers/locate.py`),
Gemini CLI's login is read from its settings, Grok Build's from whether its login file or key is there, Factory Droid's from whether its key is set, and the result is kept for 5 minutes, not in the database, because
the command line, the service and the MCP servers can each see another `PATH`. New agents and
projects get an available provider. Details: [providers.md](providers.md).

## Platform support and limitations

- **Platforms.** Developed and used on macOS. On Linux, the sleep inhibitor
  (`systemd-inhibit`) and the cleanup of a stopped turn's processes have not been tested on a
  real machine, nor have the launcher and `notify-send` notifications. Windows is not
  supported: process handling relies on POSIX process groups and sessions. The desktop
  features per platform: [desktop.md](desktop.md#platform-support).
- **Codex.** Its limits are listed in its `limits` attribute (`providers/codex.py`), shown by
  `cuadrilla providers --json` and in [providers.md](providers.md#codex-codex). Codex reports
  no cost. The context size is known only from the session's rollout
  file under `$CODEX_HOME/sessions/`. `/compact` does not work in `codex exec resume`, so a
  compaction is a turn with a lowered `model_auto_compact_token_limit`; it takes no
  instructions and needs a known context size. Codex reports token counts per session, so
  per-turn figures are derived by subtraction; the tokens of a turn that failed or was stopped
  without a result are counted in the agent's next turn (the agent's total is correct).
  Details: [agents.md](agents.md#context-and-compaction).
- **OpenCode.** Its limits are listed in its `limits` attribute (`providers/opencode.py`),
  shown by `cuadrilla providers --json` and in [providers.md](providers.md#opencode-opencode).
  It has no sandbox: only opencode's own tools are held back by permission rules and
  policies. It cannot be compacted, and it compacts on its own without reporting it, so the
  context gauge may drop without a line in the log. Its answer schema is asked for in the
  prompt, not enforced. By default its agents keep the user's global opencode config
  (`opencode_user_config`); without it, their commands run in bash. MCP servers added in cuadrilla are not carried to it yet.
- **Cursor.** Its limits are listed in its `limits` attribute (`providers/cursor.py`) and in
  [providers.md](providers.md#cursor-cursor). The provider was written from the published CLI
  package and has not run with a signed-in CLI yet. It reports neither cost nor context size,
  cannot be compacted, and no loadout key applies to it.
- **Gemini CLI.** Its limits are listed in its `limits` attribute (`providers/gemini.py`) and in
  [providers.md](providers.md#gemini-cli-gemini). The provider was written from the published CLI
  package and has not run with a signed-in CLI yet. It reports neither cost nor context size,
  takes no effort, cannot be compacted, and no loadout key applies to it. It has no sandbox.
- **Antigravity CLI.** Its limits are listed in its `limits` attribute (`providers/agy.py`) and
  in [providers.md](providers.md#antigravity-cli-agy). The provider was written from the CLI's
  documentation and has not run with a signed-in CLI yet. It carries no `orch` MCP server, so its
  agents cannot message others or start sub-agents; it reports neither cost nor context size,
  cannot be compacted, and no loadout key applies to it. It has no sandbox.
- **Notifications.** A lead's answer reaches its parent only once the lead and all of its
  agents are idle.
- **Grok Build.** Its limits are listed in its `limits` attribute (`providers/grok.py`) and in
  [providers.md](providers.md#grok-build-grok). The provider was written from Grok Build's
  documentation and the published binary and has not run with a signed-in CLI yet. It
  reports a cost only when xAI reports a complete one, and no context size, cannot be
  compacted, and no loadout key applies to it. It has no sandbox.
- **Factory Droid.** Its limits are listed in its `limits` attribute (`providers/droid.py`) and in
  [providers.md](providers.md#factory-droid-droid). The provider was written from Factory's
  documentation and the published binary and has not run with a signed-in CLI yet. It reports
  Factory credits rather than a cost, and no context size, cannot be compacted, and no loadout
  key applies to it. It has no sandbox, and stays at autonomy `medium` on Autopilot.
- **Role prompts.** A Codex, Cursor, Gemini CLI, Antigravity CLI or Grok Build agent receives its role prompt in the first turn of its session
  and keeps that version; a running `cuadrilla chat` session keeps the prompt it started with.
  Headless Claude and OpenCode agents receive the current role prompt with every turn.
- **Upgrades.** A running `cuadrilla web` keeps the code it was started with; restart it after an
  upgrade (for the background service: `cuadrilla service install` again). New turns start new
  runner processes and use the new code.
- **Automatic compaction** pauses for an agent when a compaction did not bring its context
  below the threshold ([agents.md](agents.md#automatic-compaction)).
- **Loadout changes** do not shrink existing sessions: the earlier tool and skill lists stay in
  their conversation history ([configuration.md](configuration.md#notes)).

Limitations of single features: [desktop.md](desktop.md#known-limitations),
[board.md](board.md#known-limitations).

## Code layout

### Modules

```
services/agentd/src/agentd/
  cli.py           the `cuadrilla` command
  __main__.py      `python -m agentd`: the same command line (what the background service runs)
  mcp_server.py    the MCP tools of the orchestrator and the leads
  web/             dashboard: one page and a JSON API
    app.py           the page and the JSON API, with the guards against other origins
    automation_api.py  the JSON API of the automation profiles
    connections_api.py  the JSON API of a project's connections, the owner's alone
    run_api.py       the JSON API of the run commands, and of what sets up a worktree
    keys_api.py      the JSON API that sets and removes the keys of MCP servers
    board_api.py     the JSON API of the board view across projects
    chat_api.py      the JSON API of a folder's chats: list, search, start, rename, mark done, snooze,
                     archive, delete, the record, the checklists, its pull requests
    code_api.py      the JSON API of the code view of an agent's worktree (read-only)
    live.py          `/api/live`: the state, an agent's new events, a chat's checklists and record,
                     pushed as server-sent events
    memory_api.py    the JSON API of the memory window: list, edit, validate, delete
    workflow_api.py  the JSON API of the IDE's workflow editor (list, schema, check, save)
                     and its Roles page (list, save)
    serve.py         running the dashboard server, shared by `cuadrilla web` and `cuadrilla app`
  gui/             `cuadrilla app`: the window (window.py), finding a running server (locate.py),
                   the launcher (launcher.py), notifications posted by cuadrilla itself
                   (notifier.py); `cuadrilla menubar` (menubar.py)
  app_open.py      deep-link requests to the open window of `cuadrilla app`
  autostart.py     `cuadrilla service`: the launchd agent or systemd user unit
  service.py       the facade `Orchestrator`, used by the CLI, the MCP server and the dashboard
  core/            the operations behind the facade, one module per area:
    dispatch.py      creating agents, queueing turns with dependencies, withdrawing a message
    launcher.py      starting and stopping runner processes
    lifecycle.py     the steps after a turn ends (compaction check, notifications, the
                     next move of a workflow's run)
    steps.py         the step runner: a chat's workflow with steps, one step at a time;
                     gates, loops, caps, retries, what waits on you, resuming after a crash
    step_parallel.py the agents of parallel steps, their worktrees, and joining their work
    made_agents.py   the agents a step's lead makes itself: their role and what they may do
    step_check.py    the process that runs the commands a loop or a parallel step is judged by
    commands.py      running the commands that check a chat's work
    done_means.py    what *done* means for a chat's work: what to check after a turn, the tries,
                     what goes back to the lead and what asks the owner
    done_check.py    the process that runs those checks; done_review.py: the review agent;
                     done_preview.py: the Preview; done_stop.py: Claude Code's Stop hook
    compaction.py    compacting a conversation, by hand and automatically
    archive.py       archiving, restoring and deleting agents; the automatic archive check
    setup.py         model and effort: settings, overrides, what the next turn uses; moving
                     an agent to another provider
    availability.py  the supported providers, which of them can run here, and choosing one
                     for a new agent or project
    views.py         agent views, listings, run history and context, waiting until settled
    delivery.py      waiting for agents and delivering each result once per caller
    access.py        who calls through the MCP server and in which project it may act
                     and whom an agent may message (its team)
    bus.py           the message bus as agents use it: posting within the team, the limits,
                     reading the inbox
    reads.py         plain store reads the interfaces show
    notices.py       notices for whoever shows desktop notifications (page, cuadrilla)
    inbox.py         the owner's inbox: what happens while each decision waits for an answer
    boards.py        the task board across projects: the joined view, placing, dispatching
                     named items, an item's history
    board_git.py     the cached git state of the board items' branches
    code_view.py     an agent's worktree, read-only: changed files, patches, files, contents
    commit_files.py  what is not committed, and a commit of the files and hunks you choose
    memories.py      memory as the owner sees it: entries with their flags, edit, delete
    corrections.py   a memory card for a correction the owner gave twice
    skill_list.py    a project's skill registry with each skill's usage, for the IDE
    connections.py   connecting a service for a project, its status, signing in, and a sign-in that
                     runs out in a turn
    connection_access.py  what agents may do with each connection, and the calls a turn makes to it
    inventory.py     what shapes a project's agents: the files each harness reads, the roles and
                     the MCP servers added in cuadrilla
    chats.py         a project's chats (its tasks) for the IDE: listing, searching, starting, renaming, archiving,
                     deleting; their states and the idle rule
    team_view.py     what each agent of a chat is for and did: result, commits, files, time, cost
    chat_titles.py   the process that has a cheap model write a new chat's title
    ready.py         the chats whose change waits for the owner to try it (Ready to test)
    open_pr.py       a chat's pull requests, opened by the owner: the draft, opening one
    pull_watch.py    the watch of the chats' pull requests: how their checks stand, a failed one's log
    new_pull.py      a pull request between any two branches, with no chat: what it would bring
    issue_actions.py  the issues a lead files and changes: the card, the answer (the app does it)
    quick_actions.py  a lead's Git and pull request work on your checkouts: the card, the answer
    quick_plans.py   what each quick action would do in a repository, and what does it
    repo_reads.py    the status, log and diff that a lead reads there
    quick_ask.py     a small question to a cheap model: a chat's title, a pull request's draft
    land.py          a chat's work into its base without one: a merge or a push, by the owner
    move.py          work between any two branches, by the owner: merge, rebase, cherry-pick
    outcome.py       what happened in a chat: how it ended, repos, checks, the next step
    worktrees.py     finished chats' worktrees: removing them, checking them out again
    worktree_sweep.py  the process that removes them
    folders.py       a folder's repositories (ADR 0019); folders without Git: a chat's copy,
                     snapshots, undo, apply, Initialize Git
    workflow_editor.py  workflow files for the IDE's editor: listing, checking, saving
    role_editor.py   roles for the IDE's Roles page: listing, saving in place or as a copy
    workflow_share.py  copying a workflow with its roles, and importing one or a subagent
    run_commands.py  a project's run commands, and what a chat needs to run them
    worktree_setup.py  sets up a turn's worktrees before an agent writes in them
    env_files.py     gives them their env files first: yours, their own or what the lead picks
    devservers.py    dev servers per worktree: started on demand, stopped with the agent
    ports.py         the servers that run for each chat, and who holds a port
    state.py         backups of the state: making, listing and restoring them
    costs.py         cost reports from the recorded usage; budgets, their warnings and
                     the opt-in hard stop
    upgrade.py       the version and the kind of install, the explicit check for a newer
                     release on GitHub Releases (the only network request, never
                     automatic), and
                     preparing an upgrade: backup, command, what to restart
  runner.py        one turn in its own detached process
  store.py         SQLite (WAL): the only shared state
  providers/       __init__.py (the registry, `BUILTIN`), base.py (protocol), claude.py,
                   codex.py, opencode.py, cursor.py, gemini.py, agy.py, grok.py, droid.py, locate.py (finding a CLI, the `--version`
                   and login checks),
                   kit.py (building blocks the providers share), claude_mcp.py (Claude Code's own
                   commands for MCP servers: sign-in and status)
  applied.py       which of the folder's files a chat's apply wrote, until they change again
  repo_trees.py    the worktrees of a folder's repositories in a chat's workspace (ADR 0024)
  copies.py        copies of folders without Git and their snapshots, in a private repository
  notify.py        notification turns to parents
  replies.py       results cut to a size budget for agents
  models.py        Project, Agent, Run (one turn), Event
  timeline.py      one agent's runs as one consistent read (`AgentRuns`)
  textfmt.py       short text renderings: token counts, one-line previews
  errors.py        the exceptions the interfaces catch from the core
  roles.py         role loading; roles/*.md are the packaged roles
  loadout.py       what an agent loads (tools, MCP servers, setting sources)
  memory.py        memory files: user, project, learned and private; index caps, supersede, refusals
  corrections.py   the owner's corrections of agents: found, compared and kept
  memory_guard.py  hook that confines the `memory` key's file writes to the memory directory
  ownership_guard.py  hook that confines a worker's file writes to its owned paths
  plan_guard.py    hook that holds ExitPlanMode and hands the plan over for review
  providers/stream_hooks.py  these hooks, run by the runner, where nobody else's may run
  run_commands.py  what a project runs to be tried: found in its files, kept once confirmed
  worktree_setup.py  what sets up a new worktree: found in the lockfiles, kept once confirmed
  env_files.py     which env files a worktree gets: found, chosen, written with the chat's ports
  launch.py        a worktree's `.claude/launch.json`: its dev servers
  devserver.py     dev server processes: a free port, a process group, `run/devservers.json`
  procstart.py     a process's start by the kernel (Linux), against a reused pid
  pull_checks.py   each chat's pull request and how its checks stood at each head commit
  chat_ports.py    each chat's port range, its variables, and the record of its running servers
  listeners.py     which processes listen on a port, and where they come from (`lsof`, `/proc`)
  settings.py      tiers and settings, global and per project
  connections.py   the services connected through an MCP server, for test or production; services.json:
                   those ready to pick
  connection_access.py  what agents may do with each, per project, and which of its tools only read
  board.py         task board: one item's rules
  decisions.py     decisions
  plan_first.py    the profile's Plan first, read as a chat's work starts
  plan_files.py    where a plan review is, and its files
  plans.py         plan review: the reviewer, the answers, the task folder
  record.py        the full record of every chat, in one shape for every provider: writing, search,
                   and the summary a new session starts from
  edits.py         what a tool call changed in the files it wrote: the lines and the diff
  automation.py    automation profiles: presets, dials, and where each effective value comes from
                   (core/git_steps.py and core/git_deliver.py take their Git steps)
  done_rounds.py   the record of the checks that say whether a chat's work is done
  chat_state.py    what is set on a chat: marked done, back to working, snoozed
  step_team.py     the agents a workflow's step may start (`sub_agents`)
  step_runs.py     the record of a chat's runs of a workflow with steps: pinned, a row per step
  checklists.py    each agent's checklist: its CLI's own todo or plan, else its lead's plan
  archon.py        Archon's workflow files, converted to ours
  messages.py      messages between agents: the message bus's inbox
  skills.py        the skill registry: every skill an agent could be given
  harness_files.py what each harness reads: its folders, files and built-in tools
  inventory.py     what shapes a project's agents, read from those files on each call
  skill_lines.py   what a project's skills say on an automation profile's dials
  skill_routing.py the skills of a sub-agent's slice, preloaded; the rest hidden
  redact.py        tokens of well-known formats, left out of tool input and output; a turn's keys
  keychain.py      the system's store of secrets: the Mac's Keychain, the Secret Service
  mcp_keys.py      which variables of an MCP server have a key there, and a turn's keys
  keep_awake.py    sleep inhibitor
  desktop.py       desktop notifications: the one route of a notice (cuadrilla's window, its
                   launcher's app, a page, notify-send, `osascript`), its helper and trace
  git.py           worktree handling
  config.py        paths under `~/.orchestrator/` (or `$ORCH_HOME`)
```

### Layers

The interfaces (`cli`, `mcp_server`, `web`, `gui`) use only the facade: they neither import
the store nor touch a `.store` attribute. A module imports only from its own layer or a lower
one, in the order interfaces > runner > core > domain > infra, without cycles;
`tests/test_architecture.py` enforces both from the source, with a pinned list of today's
exceptions that may only shrink.
