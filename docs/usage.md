# Command line and dashboard

- [Commands at a glance](#commands-at-a-glance)
- [Command reference](#command-reference)
- [Dashboard](#dashboard)
- [The desktop app](#the-desktop-app)
- [Upgrading](#upgrading)
- [Upgrading from `openfleet`](#upgrading-from-openfleet)
- [Upgrading from `orch`](#upgrading-from-orch)
- [Upgrading to the distribution name `agentd`](#upgrading-to-the-distribution-name-agentd)

Terms used here (see [concepts.md](concepts.md)): a *turn* is one prompt and
the agent's answer; its *run id* is the number commands print as `run 12` and `cuadrilla status`
lists as `#12`. *Project lead* or *lead* is the agent with role `lead` of a project.

## Commands at a glance

| command | purpose |
|---|---|
| `cuadrilla project add/list/rm` | register, list and unregister projects |
| `cuadrilla project provider <project> <provider>` | the provider of a project's new agents |
| `cuadrilla providers` | which provider CLIs (Claude Code, Codex, OpenCode, Cursor, Gemini CLI, Antigravity CLI, Grok Build, Factory Droid) this machine can run |
| `cuadrilla capabilities` | capabilities such as Claude in Chrome: list, `on`/`off`/`inherit` per level, `show` an agent's |
| `cuadrilla mcp` | MCP servers added in cuadrilla: list, `show`, `add`, `key`, `remove`, `login`, `on`/`off`/`inherit` per level |
| `cuadrilla chat` | interactive orchestrator session (Claude Code) |
| `cuadrilla web` | dashboard |
| `cuadrilla app` | dashboard in its own window |
| `cuadrilla menubar` | running agents and open decisions in the macOS menu bar |
| `cuadrilla service install/uninstall/status/logs` | dashboard as a background service |
| `cuadrilla notices` | how the recent desktop notifications were shown, and why |
| `cuadrilla ask <project> "…"` | message the project lead (creates it; `--provider` for a new one) |
| `cuadrilla spawn -p <project> "…"` | start an agent (`-r` role, `-n` name, `--provider`, `--after`, `--share`, `--base`, `--capabilities`, `--plan`, `--workflow`) |
| `cuadrilla send <agent> "…"` | follow-up message, queued if the agent is busy |
| `cuadrilla ps` | tree of projects and agents: state, model/effort, context, tokens, cost |
| `cuadrilla status <agent>` | one agent: last result, queue, context, capabilities, commits and changes |
| `cuadrilla logs <agent> -f` | activity: messages, tool calls, errors |
| `cuadrilla wait <agent>…` | block until idle; exit code 0 done, 1 failed, 2 timeout |
| `cuadrilla withdraw <run>`, `cuadrilla edit <run> "…"` | withdraw or rewrite a queued message |
| `cuadrilla stop <agent>` | stop its running and queued turns |
| `cuadrilla attach <agent>` | continue its session interactively in `claude` / `codex`; its turns wait meanwhile |
| `cuadrilla handback <agent>` | end a take-over that was left behind |
| `cuadrilla model <agent>` | show or set its own model and effort, or move it to another provider |
| `cuadrilla compact <agent>` | compact its conversation |
| `cuadrilla archive`, `cuadrilla restore`, `cuadrilla rm` | archive, bring back, delete for good |
| `cuadrilla board …`, `cuadrilla decisions`, `cuadrilla decide` | task board and decisions |
| `cuadrilla memory …` | memory entries: list, search, show, edit, validate, delete |
| `cuadrilla config …` | settings |
| `cuadrilla cost` | spend of the recorded turns per project, day, agent, model or role |
| `cuadrilla budget …` | budgets: list, set, remove |
| `cuadrilla estimate <agent> [amount]` | show, set or remove the estimated cost of an agent's task |
| `cuadrilla state backup/list/restore` | back up the state, list and restore backups |
| `cuadrilla --version`, `cuadrilla version [--check]` | the version, the kind of install, a check for a newer release |
| `cuadrilla upgrade` | prepare an upgrade: backup, the command for this install, what to restart |
| `cuadrilla roles` | available roles |
| `cuadrilla workflow list/show` | workflow files: the ones the lookup finds, and one resolved and validated |
| `cuadrilla overnight …` | overnight mode: on until a time, off, its morning summary |

## Command reference

`cuadrilla <command> --help` shows the same options. Agent ids are those printed by `cuadrilla spawn` and
listed by `cuadrilla ps`; the top-level orchestrator's id is `orchestrator`.

### Projects

```sh
cuadrilla project add [PATH] [--name NAME] [--provider claude|codex]
cuadrilla project provider PROJECT PROVIDER
cuadrilla project list
cuadrilla project rm NAME [--yes|-y]
```

- `add` registers the git repository containing `PATH` (default: the current directory), or, in
  no repository, the folder itself ([Folders without Git](concepts.md#folders-without-git)). The
  name defaults to the repository's directory name; `--provider` is the default provider for
  the project's agents, and must be available here (default: the first available one,
  [providers.md](providers.md#how-a-provider-is-chosen)). The branch checked out at that
  moment becomes the project's base branch. The output names both:
  `added my-app  /home/dev/src/my-app  (base branch: main, provider: claude)`. A repository
  without commits is accepted with a note: the first agent that needs a worktree creates an
  empty initial commit, and worktree agents only see committed files.
- `provider` changes the provider of the project's new agents; it must be available here.
  Existing agents keep theirs, and a note lists those on another provider;
  `cuadrilla model AGENT --provider` moves one
  ([providers.md](providers.md#a-projects-default-provider)).
- `rm` unregisters a project: its settings, its budget, its board items (with their history
  and links) and all its decisions, open and closed, are deleted. The repository and its
  branches are not touched. It is refused while the project has agents that are not archived
  (`cuadrilla archive` them), or archived agents with commits not merged into the base branch
  or uncommitted changes (merge or commit the work, or delete them with `cuadrilla rm`); the
  refusal names the exact commands. The remaining archived agents are deleted with the project
  as `cuadrilla rm` deletes one, with their worktrees but not their branches, after a
  confirmation that names them (`--yes` skips it). The confirmation holds for exactly the
  agents it named: if another one was archived meanwhile, it asks again. The dashboard's
  **Remove** asks the same way; the orchestrator does it with the MCP tool
  `remove_project(project, confirm)`, `confirm` being the agent ids its first reply names. The
  removal is not one transaction: if it stops part way (a git error while deleting an agent),
  the message says what was deleted, the project stays registered, and running `rm` again
  completes it. Only what the deleted agents had spent is kept, for the cost history: it stays
  in the total and in `cuadrilla cost`, under the project's name. A project registered again
  under the same name counts it in a budget of period `total`, not in a `day` or `month`
  budget (that spend has no date).

### Providers

```sh
cuadrilla providers [--json]
```

- `providers` checks now which provider CLIs this machine can run, one line each: name,
  status (`available`, `not_installed`, `not_logged_in`, `unknown`), version, the
  capabilities it supports (`CAPABILITIES`: `chrome` for `claude`, `-` for none) and the
  reason, such as `found on PATH; login not checked`. `*` marks the first available one, which a new
  project gets. It runs only each CLI's `--version`, and for opencode also
  `opencode auth list`, which names the connected providers without a secret, and for Cursor
  `cursor-agent status`, which asks Cursor for the account when logged in: no agent turn, no
  other network request, no login check for Claude Code or Codex. For Gemini CLI, its settings
  and the environment tell which login is set; for Antigravity CLI, `agy login --status` does;
  for Grok Build, whether its login file or `XAI_API_KEY` is there; for Factory Droid, whether
  `FACTORY_API_KEY` is set. An opencode that lists no login, and a Factory Droid without the key,
  are `unknown`, which can still be chosen.
  When a provider is `not_installed`, a line below the table says to run
  `cuadrilla service install` or `cuadrilla app install` again after installing a CLI.
  `--json` adds each provider's description, features, limits and models, without that line. The statuses, where
  the CLIs are looked for and what is not checked: [providers.md](providers.md#availability).

### Capabilities

```sh
cuadrilla capabilities [-p PROJECT] [--json]
cuadrilla capabilities on|off|inherit NAME [-p PROJECT] [--role|-r ROLE]
cuadrilla capabilities on|off|inherit NAME --agent|-a AGENT
cuadrilla capabilities show AGENT
```

- `capabilities` lists the capabilities: the providers that support each one, the global
  setting (with `-p` the project's too), the status (`unknown`, `unavailable`, `available`)
  with its reason, and below the table the roles' settings. It checks the providers' versions
  first. `--json` adds each one's label, description, what it reaches and what it requires.
- `on` and `off` turn a capability on or off globally, for a project (`-p`), for a role
  (`--role`, globally or with `-p` in a project) or for one agent (`--agent`, not combined with
  the others); `inherit` removes the setting at that level. A role's `off` is final: an
  agent's own setting cannot turn it back on. An unknown name is refused. Each prints the
  listing of its scope, or with `--agent` the agent's capabilities. Changes apply from each
  agent's next turn. Run in an agent's turn, these commands and `spawn --capabilities` act as
  that agent: it can give only what its own turns have, cannot turn anything on globally, for
  a project or for a role, and cannot use `inherit` to remove an off at any level
  ([capabilities.md](capabilities.md#giving-capabilities-from-agents)). Run against another
  home than the turn's own, they act as that home's owner.
- `show` prints what the agent's next turn gets: per capability its state (`on`, `off` or
  `skipped`), the level that decided it and a note, such as `codex does not support it`; for
  an MCP server also its status at the agent's last turn (`last status: connected`).

The levels, the safety of `chrome` and what is not verified yet:
[capabilities.md](capabilities.md).

### MCP servers

> **Changed:** `cuadrilla mcp` without a subcommand now lists MCP servers; it used to run the
> `orch` MCP server on stdio, which is now `cuadrilla mcp serve`. cuadrilla's own agents and
> `cuadrilla chat` never started it through the command and need nothing. If you registered
> `cuadrilla mcp` as an MCP server's command in another tool (for example
> `claude mcp add cuadrilla -- cuadrilla mcp`), change its arguments to `mcp serve`, or run
> `<python> -m agentd.mcp_server` with the install's Python.

```sh
cuadrilla mcp [-p PROJECT] [--refresh] [--json]
cuadrilla mcp show NAME [-p PROJECT] [--json]
cuadrilla mcp add NAME --command CMD [--arg ARG]… [--env 'NAME=${VAR}']… [--reaches TEXT]
cuadrilla mcp add NAME --url URL [--header 'Name: ${VAR}']… [--reaches TEXT]
cuadrilla mcp key NAME [VARIABLE] [--remove]
cuadrilla mcp remove NAME
cuadrilla mcp login NAME [--also-claude-code]
cuadrilla mcp on|off|inherit NAME [-p PROJECT] [--role|-r ROLE]
cuadrilla mcp on|off|inherit NAME --agent|-a AGENT
cuadrilla mcp serve
```

- `mcp` lists the MCP servers added in cuadrilla: name, transport, the command or the URL's
  origin, the global setting (with `-p` the project's too) and the status that the latest turn with
  the server, or a check since, found (`-`: none), and below the table the roles' settings. Without
  servers it says how to add one. `--refresh` checks every server first, which starts or connects
  to it, a minute at most. `--json` gives each server's capability entry with its
  definition as shown, what it reaches and `agents`, the agents whose own setting names it.
- `show` prints one server: its definition (a URL as its origin only), which of its variables have a key, what it reaches, its
  levels, its last status and the agents with their own setting for it. `NAME` may be written
  `docs-db` or `mcp:docs-db`, here and in `on`, `off`, `inherit` and `remove`. A name has
  letters, digits, `_` and `-` (at most 64), starts and ends with a letter or digit, and holds
  no `__`.
- `add` adds a server, off until a level turns it on, and prints the command that does.
  `--command` is a local server on stdio, with `--arg` (repeatable, in order; a value starting
  with `-` works: `--arg --read-only`) and `--env` (repeatable). `--url` is a remote server
  over HTTP, with `--header` (repeatable). Exactly one of `--command` and `--url`. Every
  `--env` value, `--header` value and query parameter value of the URL must be exactly one
  `${VAR}` reference, whose value is a key (`key`) or comes from the environment of the process that
  queued the turn: a literal value is refused. The command, the arguments and the URL's path are stored as
  given: keep secrets out of them, and a URL with a fragment (`#…`) is refused. A turn where
  a referenced variable has no key and is not set leaves the server out, and the background service passes
  no such variable on ([mcp.md](mcp.md#the-variables)). `--reaches` is your own line on what
  it reaches.
- `key` keeps the value of a `${VAR}` that the server names in the system's keychain, for every turn that has the
  server: it asks for it without showing it, or reads a line from a pipe. `VARIABLE` is not
  needed when the server names only one. `--remove` removes it ([mcp.md](mcp.md#keys)).
- `remove` removes a server, its keys and its setting at every level, and says where there was one. What
  `login` added to your Claude Code configuration is signed out and removed there too.
- `login` signs in to a remote server: Claude Code opens your browser and keeps the sign-in, and the
  command waits for you, five minutes at most. Claude Code must have the server in its own
  configuration first; `--also-claude-code` says that it may be added there, where your own
  sessions see it too ([mcp.md](mcp.md#connections)). A server with a key has no sign-in.
- `add`, `key`, `remove`, `login` and `--refresh` are the owner's alone: refused when run in any agent's turn and in a
  `cuadrilla chat` session (its model may run `cuadrilla` commands without asking); run them in
  your own shell.
- `on`, `off` and `inherit` are `cuadrilla capabilities on|off|inherit mcp:NAME`, with the same
  options, rules and output.
- `serve` runs cuadrilla's own `orch` MCP server on stdio. `cuadrilla chat` and the agents with a
  lead role start the same server themselves, as `<python> -m agentd.mcp_server` (not
  through this command); there is no need to run it by hand.

What an agent's turn gets, the variables, safety and what is not built yet:
[mcp.md](mcp.md#what-works-today).

### Orchestrator

```sh
cuadrilla chat [--continue|-c] [--here] [--model MODEL] [--effort EFFORT]
cuadrilla web [--host 127.0.0.1] [--port 8787]
```

- `chat` opens the orchestrator as an interactive Claude Code session (requires `claude`, also
  when the dashboard's Maestro runs on Codex). It
  runs in `~/.orchestrator/workspace/` unless `--here` is given; `--continue` continues the
  last conversation there. Model and effort default to the global Claude setting of the
  `orchestrator` tier. The session gets the `orch` MCP tools and may run `cuadrilla …` commands
  through Bash. It is separate from the dashboard's orchestrator agent but sees the same state.
  Being interactive, it is never woken by notifications: use `wait_for_agents` there.
- `web` serves the [dashboard](#dashboard). With a non-loopback `--host` it prints a warning:
  the dashboard has no authentication.
- `cuadrilla mcp serve` runs the `orch` MCP server by hand ([MCP servers](#mcp-servers)).

### Dashboard window, menu bar and background service

```sh
cuadrilla app [--port PORT] [--agent ID | --decision N]
cuadrilla app install | uninstall
cuadrilla menubar
cuadrilla service install [--host 127.0.0.1] [--port 8787]
cuadrilla service status
cuadrilla service logs [--lines|-n 20]
cuadrilla service uninstall
cuadrilla notices [--limit|-n 20] [--verbose|-v] [--json]
```

- `app` shows the dashboard in its own window: a native one with the extra `app`, else a
  Chromium-family browser in app mode, else the default browser. It uses the running
  `cuadrilla web` (or service) of this home, or serves the dashboard on `127.0.0.1` (a free port,
  or `--port`) until the window is closed. One window per home: a second `cuadrilla app` brings it
  to the front, at `--agent` or `--decision` when given.
- `app install` adds a launcher with cuadrilla's name and icon (macOS:
  `~/Applications/cuadrilla.app`, which also posts notifications itself; Linux: a desktop
  entry); `app uninstall` removes it.
- `menubar` (macOS, extra `menubar`) shows the running agents and open decisions of this home
  in the menu bar; its menu opens a decision or `cuadrilla app`. One item per home.
- `service install` runs `cuadrilla web --host … --port …` in the background, started at login and
  restarted when it stops (macOS: launchd agent; Linux: systemd user unit). Running it again
  replaces the unit and restarts the service. `status` shows whether it is installed and
  running and whether the dashboard answers; `logs` shows where its output goes (on macOS
  also the last lines); `uninstall` stops and removes it.
- `notices` lists the recent desktop notifications of this home, newest first, one line each:
  its number, when it was recorded, its kind, the way it was shown (`window-system`,
  `window-banner`, `window-count`, `launcher-helper`, `page`, `linux`, `osascript`, `waiting`,
  `dropped`), the process that showed or last moved it (`<role>:<pid>`), when, and the reason
  of its final outcome (for an older finished notice of many that waited: `dropped`, counted
  in the text of a newer one; `window-count`: counted in the window's banner, not shown in
  one). `-v` adds each notice's text and steps, `--json` gives all of it.
  How to read it: [desktop.md](desktop.md#reading-the-trace).

Details: [desktop.md](desktop.md).

### Starting and talking to agents

```sh
cuadrilla spawn TASK -p PROJECT [-n NAME] [-r ROLE] [--provider P] [--model M] [--effort E]
           [--worktree|--no-worktree] [--share AGENT] [--base REF_OR_AGENT]
           [--after AGENT_OR_RUN ...] [--permission MODE] [--capabilities LIST] [--plan]
           [--workflow NAME]
cuadrilla ask PROJECT MESSAGE [--provider P]
cuadrilla send AGENT MESSAGE [--after AGENT_OR_RUN ...]
```

- `spawn` starts a new agent and returns at once, printing its id, run id and working
  directory. `TASK` must be self-contained: the agent knows nothing else. Defaults: role
  `worker`, the role's provider or else the project's, the tier's model and effort, a worktree
  if the role works in one. A `--provider` that is not available here is refused, naming the
  available ones; a default that is not available falls back to the first available provider,
  and `spawn` prints a `note: …` line that says so
  ([providers.md](providers.md#how-a-provider-is-chosen)). `--share` works in another agent's
  worktree; `--base` branches from a ref or from another agent's branch; `--after`
  (repeatable) waits until those agents or turns (by run id) have finished successfully, and
  skips this agent if one fails. `--permission` is the Claude permission mode, the Codex
  sandbox mode, opencode's `default` or `auto`, Cursor's `default` or `force`, Gemini
  CLI's or Antigravity CLI's `default` or `yolo`, Grok Build's `default` or
  `always-approve`, or Factory Droid's `low`, `medium` or `high` (defaults: `auto`,
  `workspace-write`, `default`, `default`, `default`, `default`, `default`, `medium`). `--capabilities` sets the agent's own
  capabilities, comma-separated: `"chrome"` turns one on, `"-chrome"` off
  ([capabilities.md](capabilities.md#turning-them-on-and-off)); one its provider does not
  support is kept, skipped in its turns, and `spawn` prints a `note: …` line about it.
  `--plan` has the agent write a plan in plan mode first; you review it with `decide`
  ([plans.md](plans.md)). Claude only.
  `--workflow` is a lead's workflow, by name; without it a lead takes its task's workflow,
  else the repo's default in `.agents/config.yaml`, else `default`. An unknown or invalid one
  is refused before the agent exists, and so is `--workflow` on a role that is not a lead
  ([workflows.md](workflows.md#choosing-a-workflow)).
- `ask` sends a message to the project's lead, creating it on first use. `--provider` is the
  lead's provider when this message creates it (default: as for `spawn`); an existing lead
  keeps its own, and `ask` prints a `note: …` line about it, as for a fallback.
- `send` sends a follow-up to an agent; it continues its conversation. Messages to a busy agent
  queue and run in order. A message to an archived agent restores it.

Examples:

```sh
cuadrilla spawn -p my-app -r planner "Plan the password reset flow."
cuadrilla spawn -p my-app -n api --after planner-9c1e "Implement this plan: {{result:planner-9c1e}}"
cuadrilla spawn -p my-app -r reviewer --provider codex --share api-b7d0 --after api-b7d0 "Review the change."
cuadrilla send api-b7d0 "Address the review findings: {{result:reviewer-41aa}}"
cuadrilla ask my-app "Add rate limiting to the login endpoint."
```

The text forms `{{result:<agent-id>}}` and `{{result:<agent-id>:full}}` are described in
[agents.md](agents.md#dependencies-and-results).

### Following agents

```sh
cuadrilla ps [-p PROJECT] [--archived|-a]
cuadrilla status AGENT
cuadrilla logs AGENT [--follow|-f] [--tail|-n 50]
cuadrilla wait AGENT... [--timeout 3600]
```

- `ps` prints the orchestrator (once it exists), then each project with its agents as a tree:
  state, role, provider, model/effort (`*` marks a value set on the agent), context, tokens,
  cost and branch. In the state column, `idle·3↓` means the agent has no turn of its own but 3
  sub-agents are working (it is notified when they finish); `running·3↓` means its own turn
  runs meanwhile; `failed·3↓` that its last turn failed while they work; `+2` that two more
  turns are queued. `--archived` lists the archive instead.
- `status` shows one agent: state, model and effort (and whether set on the agent), the
  capabilities its next turn has (`capabilities chrome`, or
  `capabilities none  (skipped: chrome; cuadrilla capabilities show AGENT)`), usage, context and
  automatic compaction state, the last compaction, the queue (with run ids), the commits and
  uncommitted changes in its worktree, and the last turn's result or error.
- `logs` prints the agent's events (messages, tool calls, errors, info); `-f` follows.
- `wait` blocks until the agents and their sub-agents are idle and prints their results. Exit
  code: 0 all done, 1 at least one did not succeed, 2 timeout.

### Changing queued turns and stopping

```sh
cuadrilla withdraw RUN_ID
cuadrilla edit RUN_ID MESSAGE
cuadrilla stop AGENT
cuadrilla attach AGENT
cuadrilla handback AGENT
```

- `withdraw` removes a queued message or compaction before it starts; `edit` replaces a queued
  message's text. Both are refused once the turn has started. A compaction can be withdrawn but
  not edited; a notification turn can be neither (its text is written when it starts).
- `stop` stops the agent's running and queued turns; the agent and its worktree stay.
- `attach` takes the agent over: it continues the agent's session interactively
  (`claude --resume` or `codex resume`) in its working directory. It is refused while a turn
  runs. While you drive it, no turn of the agent starts: messages, compactions and
  notifications queue, and run in order once you leave the CLI
  ([ADR 0005](adr/0005-take-over.md)). The state shows the agent as `paused_by_user`.
- `handback` ends a take-over whose session ended without handing back (for example when the
  desktop app crashed), so the agent's queued turns run.

### Model, effort and compaction of one agent

```sh
cuadrilla model AGENT [--model MODEL] [--effort EFFORT] [--provider P [--yes|-y]]
cuadrilla compact AGENT [INSTRUCTIONS]
```

- `model` without options shows the effective, own and inherited values; with options it sets
  the agent's own value (`""` clears it). The change applies from the next turn. In an existing
  session a model change starts a new prompt cache (the next turn reads the whole conversation
  at full price); an effort change keeps the cache with Codex and may start a new one with
  Claude or OpenCode. The orchestrator can be set too (`cuadrilla model orchestrator --effort high`).
- `model --provider` moves an idle agent, the orchestrator included, to another available
  provider. Nothing of a conversation is carried over: the next message continues the agent's
  last conversation on that provider, or starts a new one if it has none there; its
  conversation on the provider it left is kept for a move back. The agent's own model and
  effort are cleared, and its worktree, branch, board items and sub-agents stay.
  When the agent has a conversation it asks first; refusing exits with code 1, and `--yes`
  skips the question. After the move a `note: …` line says whether the next message continues
  an earlier conversation or starts a new one. `--model` and `--effort` given with it apply on
  the new provider. Before its first message, the orchestrator is created on the given
  provider ([providers.md](providers.md#moving-an-agent-to-another-provider)). When `model`
  creates the orchestrator on a fallback provider, it prints a `note: …` line too.
- `compact` queues a compaction of the agent's conversation. See
  [agents.md](agents.md#context-and-compaction).

A model name can be any single word: names with whitespace or control characters, a leading
`-`, or more than 200 characters are refused (`cuadrilla spawn`, `cuadrilla config set`, `cuadrilla model`
and the MCP `spawn_agent` check this).

### Archive

```sh
cuadrilla archive AGENT [--yes|-y]
cuadrilla archive --safe [-p PROJECT]
cuadrilla restore AGENT
cuadrilla rm AGENT [--delete-branch]
```

- `archive` hides an agent from `cuadrilla ps`, the dashboard and `list_agents`; its record, turns,
  logs, branch and worktree are kept (a chat's worktrees until
  [their work is merged or pushed](configuration.md#chats-done-by-themselves-done_after_days)).
  It asks for confirmation when the branch has commits not
  in the base branch or the worktree has uncommitted changes (`--yes` skips the question). An
  agent that, or whose sub-agents, has a queued or running turn cannot be archived.
- `archive --safe` archives every idle agent whose work is safe, in one project or all.
- `restore` brings an agent back; so does any message to it.
- `rm` deletes an archived agent for good, with its worktree (uncommitted work is lost);
  `--delete-branch` deletes its branch too. Only archived agents can be deleted, from the command
  line or the dashboard; an agent never deletes one, except the orchestrator removing a whole
  project (`remove_project` with `confirm`).

Safe work and automatic archiving: [agents.md](agents.md#archiving).

### Task board and decisions

```sh
cuadrilla board [-p PROJECT] [--state|-s STATE] [--live]
cuadrilla board add TITLE -p PROJECT [--description|-d TEXT] [--state|-s idea]
cuadrilla board edit ITEM_ID [--title T] [-d TEXT] [-s STATE] [--agent AGENT] [--branch BRANCH]
cuadrilla board move ITEM_ID up|down
cuadrilla board rm ITEM_ID [--yes|-y]
cuadrilla board dispatch -p PROJECT
cuadrilla board dispatch ITEM_ID...
cuadrilla board show ITEM_ID
cuadrilla board link ITEM_ID DECISION_ID [--remove]

cuadrilla decisions [--all|-a]
cuadrilla decide DECISION_ID ANSWER...
```

States: `idea`, `ready`, `in_progress`, `done`. `cuadrilla board` without `-p` lists every
project's board. In `board edit`, `""` clears `--agent` or `--branch`. `board rm` deletes an
item for good, with its history and decision links, after a question (`--yes` skips it).
`decide` takes an option number or free text, one per question for a card of several
([agents.md](agents.md#decisions)). While the desktop app's service runs, it refuses a workflow's
step and a request for approval: answer those in the app
([providers.md](providers.md#when-an-agent-needs-your-approval)). `board dispatch`
prints a `note: …` line when it created a project's lead on a fallback provider
([providers.md](providers.md#how-a-provider-is-chosen)). `--live`, `show`, `link` and
dispatching named items:
[board.md](board.md#command-line-mcp-and-api). See [agents.md](agents.md#task-board) and
[agents.md](agents.md#decisions).

### Memory

```sh
cuadrilla memory [-p PROJECT] [--scope|-s SCOPE] [--type|-t TYPE] [--all|-a]
cuadrilla memory --agent AGENT
cuadrilla memory search TEXT [-p PROJECT] [-s SCOPE] [-t TYPE] [-a]
cuadrilla memory show ENTRY_ID [-p PROJECT] [-s SCOPE]
cuadrilla memory edit ENTRY_ID -s SCOPE [-p PROJECT] [--title T] [--body|-b TEXT] [-t TYPE] [--paths GLOB] [--expires YYYY-MM-DD] [--global|--no-global]
cuadrilla memory validate ENTRY_ID -s SCOPE [-p PROJECT]
cuadrilla memory rm ENTRY_ID -s SCOPE [-p PROJECT] [--yes|-y]
```

Memory lives in four places: user memory (`~/.agents/memory/`), and a project's project memory
(`.agents/memory/`, committed), learned memory (`.knowledge/learned/`, committed:
[your corrections](agents.md#learned-from-your-corrections)) and private memory (`.agents/memory.local/`). Without `-p`, only
user memory is listed. Scopes are `user`, `project`, `learned` and `private`; types are `preference`,
`feedback`, `decision`, `fact`, `convention`, `gotcha` and `map` (where something is in the code). An entry is named by its id and scope, because ids are
unique only within one place. `--all` also lists superseded and expired entries.

Entries are marked `[stale]` when they were last validated more than 90 days ago, and
`[conflict]` when active entries share a title (the same id, in any scope) but say different
things. The conflict check compares titles only: two entries that disagree under different
titles are not caught. `edit` changes an entry in place and counts as validating it. `""`
clears `--paths` or `--expires`. `validate` only marks the entry as still holding. `rm`
deletes the entry for good after a question (`--yes` skips it). The dashboard's **Memory**
window does the same ([Dashboard](#dashboard)).

`--agent` lists the entries an agent's latest turn was given in its Memory section, after
routing, precedence and the cap, with the run they were recorded on; it cannot be combined
with the other options. The agent view's **About** shows the same list.

Every agent reads the entries that apply to it at the start of each turn, private over learned
over project over user ([agents.md](agents.md#memory)). New entries come from agents' proposals and
from [your corrections](agents.md#learned-from-your-corrections), as
decisions where you choose this project, all projects, private or don't remember
([agents.md](agents.md#writing-memory)). A global user entry wins over the project's and the
private entries on the same subject; only user entries can be global. `edit --global` marks
one (the line `- global: true` in its topic file), `--no-global` unmarks it, and listings
show it as `[global]`. A plain Claude Code session reads memory too, through imports that
memory writes add to `~/.claude/CLAUDE.md` and `.claude/rules/agents-memory.md`
([agents.md](agents.md#in-plain-claude-code)).

### Settings and roles

```sh
cuadrilla config show [-p PROJECT]
cuadrilla config set TIER [--provider claude] [--model M] [--effort E] [-p PROJECT]
cuadrilla config set --role ROLE [--provider claude] [--model M] [--effort E] [--advisor A] [-p PROJECT]
cuadrilla config compact-at TOKENS [-p PROJECT]
cuadrilla config archive-after HOURS [-p PROJECT]
cuadrilla config done-after DAYS [-p PROJECT]
cuadrilla config keep-awake on|off
cuadrilla config desktop-notifications on|off
cuadrilla config attribution on|off
cuadrilla config bot-coauthor on|off
cuadrilla config fable-usage-credits on|off
cuadrilla roles
```

See [configuration.md](configuration.md).

### Workflows

```sh
cuadrilla workflow list [-p PROJECT]
cuadrilla workflow show NAME [-p PROJECT]
cuadrilla workflow copy NAME [-p PROJECT] [--to PROJECT] [--as NEW] [--replace]
cuadrilla workflow import FILE [--to PROJECT] [--as NEW] [--replace]
```

- `workflow list` lists the workflows the lookup finds, one line each: name, where it came
  from (`repo`, `user` or `built-in`) and its description. A file that fails to load is
  listed below as `broken:` with the reason.
- `workflow show` resolves one workflow and validates it, then prints its roles and settings,
  or fails with the file, the field and what is wrong.
- `workflow copy` copies a workflow and the role files it names to the project `--to`, or to
  your `~/.agents/`; `workflow import` takes a workflow file, an Archon workflow or a Claude Code
  subagent (`.md`, saved as a role). Both say what did not carry over
  ([workflows.md](workflows.md#copying-and-importing)).
- `-p` looks in the project's `.agents/workflows/` first. The format, the lookup and the
  checks: [workflows.md](workflows.md).

### Overnight mode

```sh
cuadrilla overnight [status]
cuadrilla overnight on --until TIME
cuadrilla overnight off
cuadrilla overnight seen SUMMARY
```

- `overnight` (or `overnight status`) says whether overnight mode is on and until when, then
  the morning summary of the last time it was on, until you put it away.
- `overnight on --until TIME` turns it on, or moves the time it turns itself off. `TIME` is
  `HH:MM` in local time (the next one to come, such as `07:00`) or a date and time; 24 hours
  at most.
- `overnight off` turns it off now and writes its morning summary at once.
- `overnight seen SUMMARY` puts the summary with that number away.

What it skips, what still holds and the summary: [overnight.md](overnight.md).

### Cost and budgets

```sh
cuadrilla cost [--by project|day|agent|model|role] [--since YYYY-MM-DD] [--until YYYY-MM-DD] [-p PROJECT] [--json]
cuadrilla budget [list]
cuadrilla budget set [AMOUNT] [-p PROJECT] [--period day|month|total] [--warn-at PERCENT] [--hard-stop|--no-hard-stop]
cuadrilla budget remove [-p PROJECT]
cuadrilla estimate AGENT [AMOUNT] [--clear]
```

- `cost` reports what the recorded turns spent, grouped by project (the default), by day
  (local time), by agent, by model (as the turn's usage names it; `unknown` when it names
  none) or by the agent's role, with a total row: turns, prompt tokens (input with cache reads
  and writes), output tokens and cost. `--since` starts at local midnight of that day, `--until`
  ends at the end of that local day (included; earlier than `--since` is an error); `-p` keeps
  one project. A range covers at most 3,660 days (about ten years), and all time runs from the
  first recorded day to today, so a longer range is refused, as is a day at the very edge of
  the calendar. It is *recorded usage*: turns run by very old versions may have no record, so
  the total can be slightly below the dashboard's summary. Codex reports no cost: its turns
  and tokens are listed, a row none of whose turns reported a cost shows `n/a`, and a cost
  marked `*` leaves such turns out (a footnote counts them). What agents deleted for good had
  spent has rows of its own: one per project (`my-app: removed agents`), one per agent
  (`fix-login-3f2a (removed)`), one undated row by day, one `removed agents (model not
  recorded)` row by model or one `removed` row by role, because the dates, models and roles of
  its turns are not kept; `--since` and `--until` leave it out.
- `budget` (or `budget list`) lists the budgets: the global one and one per project, each
  with what is spent in its current period, the percentage of its amount, the threshold, the
  hard stop and the state (`ok`, `warning`, `reached`).
- `budget set` creates or changes the global budget, or a project's with `-p`. A new budget
  needs `AMOUNT` (USD) and defaults to `--period month`, `--warn-at 80` and no hard stop; for
  an existing one, every value not given stays as it was, so `budget set 20` raises the amount
  only and `budget set --no-hard-stop` turns the stop off.
- `budget remove` removes the global budget, or a project's with `-p`.

- `estimate AGENT` shows the estimate in USD of the task `AGENT` belongs to (its lead, or any
  agent below it) and what the task has spent; `estimate AGENT AMOUNT` sets it, `--clear`
  removes it. A lead records one itself after sizing its task (`set_task_estimate`); the
  desktop app's token ledger flags a task that spent past it.

How budgets count, warn and stop: [configuration.md](configuration.md#budgets).

### State backup and restore

```sh
cuadrilla state backup [--to DIR] [--logs]
cuadrilla state list [--json]
cuadrilla state restore BACKUP [--yes|-y] [--logs]
```

- `backup` copies the database with SQLite's online backup API (safe while agents run),
  checks the copy with `PRAGMA integrity_check`, and adds the home's `roles/` and
  `loadout.toml` (symbolic links left out); `--logs` adds `logs/`. It goes into a new directory
  in the home's `backups/`, named after the UTC time, or into `--to DIR` (not inside a
  directory it copies); directories 0700, files 0600. It
  prints where the backup is and a warning: a backup holds prompts, answers and tool output,
  which can include secrets.
- `list` shows the backups in `backups/`, database files put there by hand (`*.db`) included,
  newest first: name, time, size, and whether the logs are in it.
- `restore` takes a name from `list`, or the path of a backup directory or database file. It
  refuses a file that is not an intact state database and any restore while a turn is running
  or queued. Without `--yes` it only says what it would do and exits with 1. It keeps the
  current state as a new backup (`<time>-before-restore`), complete and printed before the
  replace commits, and replaces the database's content in place under one write lock, so
  nothing another process commits is lost, then copies the
  backup's `roles/` and `loadout.toml` (with `--logs` also its `logs/`) over the home's,
  leaving symbolic links as they are. Tables and columns of a newer version's backup that this
  version does not have are not restored. Restart a running dashboard afterwards.

Details, and moving a home to another directory or machine: [state.md](state.md).

### Version and upgrades

```sh
cuadrilla --version
cuadrilla version [--check]
cuadrilla upgrade [--dry-run]
```

- `--version` prints `cuadrilla <version>` and exits.
- `version` prints the version and the kind of install: `editable checkout` with the
  checkout's directory, or `installed package` (with `(uv tool)` for a `uv tool install`).
  `--check` asks the project's [GitHub Releases](https://github.com/KernelMcgregor/cuadrilla/releases)
  whether a newer release exists (cuadrilla is on no package index:
  [releasing.md](releasing.md)) and says one of: up to date, a newer release (which one, with
  the page to download it from), this install is newer than the latest release, or no release
  yet (GitHub's 404 is an answer, exit code 0). Drafts and pre-releases do not count. A network
  failure, an error answer (GitHub's rate limit is one) or an answer it does not understand is
  a one-line error with exit code 1. The request is
  `GET https://api.github.com/repos/KernelMcgregor/cuadrilla/releases/latest` with the header
  `User-Agent: cuadrilla` and no other header of cuadrilla's own (no version, platform, path,
  home or token), a 10-second timeout, at most 512 KB read and no redirect followed. The
  release's tag (`v0.2.0`) is compared without its `v`, as PEP 440 orders the plain
  cases: by their release numbers (`0.10.0` is newer than `0.9.1`), then
  dev < a < b < rc < final < post, each with its number (`rc1` < `rc2`, `post1` < `post2`);
  a `+local` part is ignored.
- `upgrade` prepares an upgrade and prints how to do it; it runs no package manager and no
  git. It refuses while any turn is queued or running (as `state restore` does; a turn whose
  runner is gone does not count), backs the state up into the home's `backups/` (as
  `state backup`) and prints the backup and the command that restores it, then the kind of
  install with the command that upgrades it, and what to restart afterwards. `--dry-run`
  prints the same plan without a backup and lists the active turns instead of refusing.
  The steps around it: [Upgrading](#upgrading).

**No automatic check.** cuadrilla makes no network request of its own: nothing checks for
updates in the background, at start or on a schedule, and the dashboard does not either.
`cuadrilla version --check` is the one request, and only when you type it.

## Dashboard

`cuadrilla web` serves a single page on `http://127.0.0.1:8787`. It reads the same database as the
command line, so both can be used side by side.

**Left column.** **Maestro** (the orchestrator) at the top; then each project with its agents
as a tree, the **Archive** entry when something is archived, and the **Cost** entry. A
project's row has buttons
to talk to its lead, start a new agent, open its task board, archive every finished agent
whose work is safe, and remove the project. **+** next to *Projects* adds a project through a
folder picker that marks git repositories. The header has the **Decisions** button (with the
number of open decisions), the **Models and effort** settings and the theme switch. The
summary at the bottom left counts the listed agents, but its tokens and cost are totals over
every run ever recorded, archived agents included, and it keeps what agents deleted for good
(`cuadrilla rm`, or **Delete** in the archive) had spent. An agent deleted by an older version
of cuadrilla running on the same database still takes its spend out of the total.

**Links.** `#<agent-id>` selects an agent and `#decision:<id>` opens the **Decisions** window
on that decision, for example `http://127.0.0.1:8787/#decision:12`.

**Conversation.** Selecting Maestro, a lead or an agent shows its conversation with tool calls
and results; Enter sends a message. Notification turns appear as faint system messages.
Messages that have not started yet are listed under **Queued**, where they can be edited
(pencil) or withdrawn (**✕**). A state such as *idle · 3 agents working* means the agent
itself is idle while agents it started are working; you can still write to it.

**Agent header.** Name, status, role, the provider, model and effort drop-downs, the context
bar (for example `780k/1M 78%`, with the automatic compaction threshold), the branch, and the
buttons **Compact** (with optional instructions), **Messages**, **Code**, **Settings & usage**,
**Stop** and **Archive** / **Restore**. The model and effort drop-downs:

- list the provider's models (for Claude, the models the installed Claude Code offers, read
  once per process without a model request; if that fails, the aliases, marked
  `model list unavailable: showing aliases`), the model the last turn actually used (`→ …`),
  `other…` for any name (Enter applies, Esc discards), and `inherit (…)`, which clears the
  agent's own value and shows what applies instead (the tier setting or `CLI default`);
- mark the agent's own value as `own`; a change applies from the next turn.

Once the agent has a conversation, an info button (**ⓘ**) after the drop-downs tells what
switching the model or the effort does to the prompt cache. It shows on hover, on keyboard
focus and on a click; Escape, moving away or leaving it hides it.

**Settings & usage** opens a section under the header, one tab per group (the tab you chose
stays chosen while the page refreshes, and also on the next visit; a group that is not shown,
such as Changes without changes, has no tab, and if the shown tab goes away the first shown
one is shown instead; Left and Right move between the tabs, Home and End to the first and the
last):

- **Capabilities**: a line per capability, with its inherit / on / off choice (see
  *Capabilities* below);
- **Usage**: the agent's tokens and cost, and its recent turns with the tokens, cost and model
  of each;
- **About**: project, who started it, workspace, session, turns, the last run's model, the
  command to take it over in a terminal (`cuadrilla attach`) and the memory entries its latest
  turn was given;
- **Changes**: the commits of its branch and its uncommitted changes (not for Maestro).

For Maestro before its first message it holds only **Capabilities**.

**Messages.** **Messages** in the header of an agent in a team (not Maestro) shows the
team's messages in place of the conversation, read-only: every message of its lead's team,
oldest first, with sender, recipient, time, `blocking` and `contract` when they apply, an
attachment's path and whether it is waiting, delivered or withdrawn. Messages still waiting
for the shown agent are outlined, and the line above counts them. It reloads with the page
while open; **Close** returns to the conversation.

**Code view.** **Code** in the header of an agent with a worktree of its own shows its code in
place of the conversation, read-only, and loads it only when opened (**Refresh** loads it
again):

- **Changes**: the files changed against the agent's base (the branch, tag or commit it
  started from; when that no longer exists, the project's base branch, which the page then
  says), counted from the commit the branch shares with it, committed and uncommitted
  together, with added and removed lines; untracked files that are not ignored are listed as
  `new`. Opening a file loads its patch. A submodule is listed by its commit only.
- **Files**: the worktree's files as folders; a click shows a file's content. A submodule is
  named but not opened.

Only files git tracks or would track are shown, and only under a name that is, byte for
byte, both the one the file system has and the one git lists (no case or Unicode variant; on
macOS a name stored decomposed is not shown at all): an ignored file such as `.env` and
anything under `.git` never are. A symbolic link is shown as its target and never followed. Binary files are
named but not shown. Limits, each noted on the page when reached: 1,000 changed files, 5,000
files in the tree, 2,000 lines or 1 MB of one patch, 512 KB of one file, and 4 MB of any
list git gives. Nothing is edited, and neither the repository's nor a submodule's own diff,
textconv, filter or fsmonitor commands are run.

**Cost** (the entry at the bottom of the left column): the report of `cuadrilla cost`. Its
toolbar chooses the grouping (project, model, role or agent), a range of local days (the last
7, 30 or 90 days, today included, all time, or any from–to; the last 30 days by default), a
project, and whether the chart shows cost or tokens. Each budget comes first, with what is
spent in its current period, its amount, the percentage and its state (`ok`, `warning` or
`reached`); budgets keep their own periods. Below them, a chart stacks the spend of every day
of the range by group (the top eight, the rest as one `other`; hovering a bar names the day,
the group, the cost and the tokens), and a table gives each group's totals over the range:
turns, prompt tokens, output tokens and cost. Codex turns show their tokens and `n/a` for the
cost, never `$0.00`: in the chart a day with such turns has a hollow mark. The footnotes are
the command's. What removed agents had spent has no dates, so the chart never shows it, and
the table shows it only for all time. It is read-only: budgets are set with
`cuadrilla budget set`. It loads when it is opened, when a choice changes and on **Refresh**,
never with the page's regular refresh.

**New agent** (**+** in a project's row): task, role, provider, name, model, effort,
workspace (own worktree, main checkout or another agent's worktree) and *Start after*
dependencies.

**Providers.** Every provider choice lists every supported provider: **Default provider** in
the add-project dialog, **Provider** in the new-agent dialog, **Default provider** in the
**Models and effort** window for one project, and the `provider` select next to an agent's
model and effort drop-downs (the Maestro's too, before its first message). One that is not
available here is disabled, with the reason as its tooltip. The choice starts on an available
provider: the new-agent dialog on the role's provider when the role names one, else on the
project's default. When the provider that would apply is not available, a short hint says so,
for example *Codex is not available (not installed). Claude Code is chosen instead.*, with the
whole reason as its tooltip and a **Check again** button that checks once more. The project's
**Default provider** in the settings applies at once, apart from **Save**; existing agents keep
theirs. Changing an agent's `provider` select moves the agent; for an agent with a conversation
a dialog asks first and says whether the next message continues an earlier conversation on that
provider or starts a new one. After a project is added, an agent is started or a message
creates a lead or the Maestro, a fallback provider is shown as a message; a setting that
creates the Maestro and a dispatch from the board show none. Details:
[providers.md](providers.md).

**Models and effort** window: the tier settings per provider, the automatic compaction
threshold and the archive hours, globally or for one project; keep-awake and desktop
notifications globally. Its sections are tabs too, one per section (the tiers, Archive,
compaction, Capabilities, the switches, Version), the first one active; Left/Right, Home/End
move between them. Under **Notifications**, **Allow in this browser** lets the page show
the notifications itself, so that a click opens the agent or decision (see
[desktop.md](desktop.md#notifications-with-click-through)).

**Capabilities.** The settings have a **Capabilities** box, for all projects and per project:
an inherit / on / off choice per capability, and the roles' settings shown read-only. An
agent's **Settings & usage** section has a line per capability with its state, where it comes
from and an inherit / on / off choice; the new-agent dialog has a choice per capability, and agents with a
capability on show a small badge in the list ([capabilities.md](capabilities.md)).

**Decisions** window: every open decision across projects with its project, agent, question,
options, recommendation and age; answer with an option or free text.

**Task board** window: one list per state; add, edit, move up or down, change state, and
**Dispatch ready items** (after a confirmation).

**Memory** window (the book in a project's row): the user memory and the project's project and
private memory, filtered by scope and type, with a search, and the superseded and expired
entries on request. Each entry shows its scope, its flags (**stale**, **conflict**; see
[Memory](#memory)), text, type, id, the day it was last validated, and its source. **Still
valid** clears **stale**, the pencil edits title, text, type, paths, the last day and, for a
user entry, **Global** (saving validates it), and the bin deletes it after a confirmation. A
global user entry shows the chip **global**.

**Security.** There is no login. Bound to a loopback address (the default), the dashboard
answers only requests addressed to `127.0.0.1`, `localhost` or `::1`, and every write must come
from the page itself (same origin, JSON body), so other websites cannot write to it. Binding
it to another address (for example `--host 0.0.0.0`) gives anyone who can reach it control
over agents that run code.

**Installing.** The page has a web app manifest: Chrome offers Install in the address bar,
Safari **File › Add to Dock** ([desktop.md](desktop.md#installable-page)).

**JSON API.** The page uses a small JSON API under `/api/` (see `web/app.py`). Calls that are
convenient from scripts:

- `GET /api/ping`: `{"tool": "orchestrator", "version": "…", "home": "…", "owner_secret": false}`,
  where `home` is a digest of the resolved `ORCH_HOME`, never the path, and `owner_secret` says
  whether the desktop app started the service with the owner's secret.

- `GET /api/providers`: the supported providers with their availability (`?refresh=1` checks
  again).
- `GET /api/models`: the models of every provider that can be chosen, as one list:
  `{"models": [{"provider": "opencode", "value": "deepseek/deepseek-v4-pro", "label": "…",
  "vendor": "deepseek"}], "notes": {}}`. `value` is what to set as the agent's model, `vendor`
  who the model comes from (`null` when the provider does not say), and `notes` has, per
  provider, why its list may be incomplete. `?refresh=1` asks the CLIs again
  ([providers.md](providers.md#connecting-deepseek-grok-or-a-local-model)).
- `POST /api/agents/<id>/model` with `{"model": "...", "effort": null}`: `null` clears a value,
  a missing key leaves it unchanged. `"provider": "codex"` moves the agent first; for an agent
  with a conversation the reply is `{"confirm": "…"}` and nothing changes, until the request
  is repeated with `"confirm": true`. The reply has a `note` when the call created the
  orchestrator on a fallback provider.
- `POST /api/projects/<name>/provider` with `{"provider": "codex"}`: the project's default
  provider; the reply has the project and a `note`.
- `GET /api/projects/<name>/chats`: the project's chats, the last active first
  (`?archived=1`: the archived ones; `?snoozed=1`: the snoozed ones, which the plain list
  leaves out too). A chat is a task: a lead started for it, with its team; the project's
  long-lived lead is not one. Each has its `id` (the lead's), `title`, `state`, `marked_done`,
  `snoozed_until`, `archived`, `lead` (`id`, `provider`, `status`: how its last turn ended),
  `workflow` (`null` while the lead of a chat on [Auto](workflows.md#auto) picks it, or while what you ask needs none: `needs_no_workflow`), `plans`
  (its lead is in plan review, or its workflow has a plan gate; `false` during the pick), `planned` (while a plan is in review, the repositories its diagram changes), `branch`, `worktree`,
  `worktree_agent` (whose worktree that is), `copy`, `agents` (how many), `ports` (`first` and
  `last`, `null` until something of the chat needs them), `servers`, `created_at` and `last_activity`.
  `servers` are the ones that run for it ([Ports per chat](configuration.md#ports-per-chat)),
  each with its `port`, `url`, `name` (the program's), `pid`, `started_by` (an agent's id,
  `user`, or `null`: not known) and `since`.
  `state` is `waiting` (on you: a question or a plan review of any of its agents; memory cards
  do not count), else `working` (a turn is queued or running, what follows one is checked or not decided yet,
  or you moved it back to working), else `waiting` too when its worktree could not be set up and you have
  said nothing since (`setup_failed`: the repositories, [Setting up worktrees](configuration.md#setting-up-worktrees)),
  else `done` once it is marked done, else `in_review`: the agents have finished and you have
  not. `marked_done` is `null` or `{"at", "how"}` (`manual`: you, `auto`:
  [the idle rule](configuration.md#chats-done-by-themselves-done_after_days)), also while its
  agents still finish. `branch`, `worktree` and `worktree_agent` are `null` until a change
  needs them, and stay so in a workflow whose workers each have their own. In a folder without Git `branch` stays `null`,
  `worktree` is the chat's copy of the folder, and `copy` tells about it (`null` elsewhere):
  `folder`, `made_at` (both `null` until the first turn makes it), `left_out` (at most 200, each
  with its `path`, its `reason`: `ignored`, `large`, `link`, `git` or `unreadable`, and its `size`, set
  for `large`), `left_out_total`, and whether a turn ever `changed` it. In a
  [folder with several repositories](concepts.md#folders-with-several-repositories) `repos` lists
  those the chat changed, as of its last edit or turn: each with its `name`, the chat's `branch` in
  it, the `base` that started from, the lines `added` and `removed`, whether the base has all of it
  (`merged`), the agent that edited it last (`edited_by`) and how the last test run in it since then
  ended (`tests`: true, false, or `null` when none did or its command line does not tell which
  repository it ran in and how it ended itself, such as one in a pipe); elsewhere it is empty.
- `POST /api/projects/<name>/chats` with `{"message": "How does the login work?"}` starts a
  chat, titled from the message's first line until a model has summed it up
  ([chat titles](configuration.md#chat-titles)). Optional: `"workflow"` (default: the repo's), `"provider"`,
  `"model"`, `"effort"`, `"profile"` (`hands-on`, `review` or `autopilot`: this chat's own
  [automation profile](automation.md)) and `"branch"`, the local branch the
  chat's worktrees start from (default: the project's base branch; refused in a folder without
  Git). In a folder with several
  repositories `"repo"` names the one the branch is in. The reply has the
  `chat`, the `run_id` and a `note` (`null`, or a provider fallback). Follow up with
  `POST /api/agents/<chat id>/messages` and `{"message": "..."}`.
- `GET /api/projects/<name>/chats/search?q=<text>`: the chats, archived ones included, whose
  title or record holds every word of the text, in any case, the last active first:
  `{"results": [{"chat", "count", "matches"}]}`. `count` is how many entries of the record
  match (all the words in one entry); `matches` are the latest three, each with its `id`,
  `batch` (for a command, the `id` of the `commands` entry that holds it), `agent_id`, `run_id`, `ts`, `kind`, `author`, `tool` and a `snippet`.
- `GET /api/projects/<name>/chats/<chat id>/record`: the chat's full record, its whole team's,
  in one shape whatever program ran each agent: `{"entries": [...], "more": false}`, the latest
  200, oldest first (`?limit=`, at most 1000; `?before=<entry id>`: the ones before it). An
  entry's `kind` is `message` (yours), `reply`, `tool`, `edit` (a tool use that wrote files),
  `commands`, `team` (a message between agents, or a task given to one), `notification`,
  `error` or `note`. A tool use has its `tool`, its input in `text` (a shell command as it is,
  else JSON), `ok` (`null`: not known, or still running), `output` and `duration_ms` (`null`
  until it ends).
  - An `edit` has its files in `edits`, each `{"path", "change", "old_path", "added",
    "removed", "diff", "truncated"}`: `change` is `add`, `update` or `delete`, `old_path` is
    set for a moved file, `added` and `removed` count lines, and `diff` is unified, from its
    first `@@`. `diff` and the counts are `null` when they are not known: a binary file, one
    over 1 MB, or, with a harness that reports only the path, a file outside the working
    directory, one Git ignores, or the first change of a file an agent makes in a folder
    without Git itself (not in a chat's copy of it).
  - A `reply` that is the answer to an output schema has it in `answer`: `{"data", "said"}`, the
    answer itself and what the text says around it. `text` stays as the agent wrote it. `answer`
    is `null` for any other entry, also for a reply that only looks like JSON.
  - `commands` holds the shell commands an agent ran one after another in a turn, even a single
    one: each in `commands` as an entry of its own, of kind `command` or `test` (it runs a test
    suite), with its `exit_code` (`null`: not reported). The `ok` of the whole is `false` when
    one failed and `true` when all succeeded. It is never split between two pages.

  Messages and replies are kept whole;
  a tool's input is cut to 20,000 characters, its output to 4,000 and a file's diff to 20,000
  (100,000 for one edit; `truncated` says so, and the counts stay whole), and tokens of well-known
  formats in them are replaced by `[redacted]`; other secrets stay
  ([state.md](state.md#what-a-backup-holds)). The record starts with
  this version and is kept until the chat's lead is deleted.
- `GET /api/projects/<name>/chats/<chat id>/checklists`: how far each agent of the chat is, the
  lead first: `{"checklists": [...]}`, each with its `agent_id`, `name`, `status` (as a chat's
  `lead` has it), `steps` (`text` and `state`: `pending`, `in_progress` or `done`), `done` and
  `total` (how many), `source` and `updated_at`. `source` is `agent` for the list the agent's own
  program keeps, and `plan` for an agent without one: the entries of its lead's plan, under
  `## Team`, all of them for the lead and its own for a worker, each as far as the agent it
  names (by name, title or role). It is `null` when there are no steps
  ([which programs keep a list](providers.md#checklists)).
- `GET /api/projects/<name>/chats/<chat id>/team`: what each agent of the chat is for and what it
  did: `{"agents", "other_commits", "truncated", "unreadable"}`. Each of `agents`, the lead first,
  has its `agent_id`, `name`, `role`, `purpose`, `parent_id`, `status`, `archived` and:
  - `owned_paths`: the paths it may edit (`null`: any), and `repos`: in a folder of several
    repositories, those it changed or, before that, owns files in;
  - `brief`: the first message it got;
  - `result`: its latest turn that ended (`run_id`, `status`, `text`, `answer`, `error`,
    `ended_at`), `null` before the first one; `answer` is as in the chat's record;
  - `commits`: `sha`, `author`, `date`, `subject`, `files` and `repo`, the newest first. They stay
    once the work has landed in the base branch, unless it was squashed or rebased on the way and
    the chat's branch is gone;
  - `files`: `path`, `change`, `added` and `removed`, over all its edits. For a file it changed
    only by a command, known from its commits, all but `path` are `null`;
  - `worked_seconds`, the time of all its turns, and `cost_usd` (`null`: none reported one).

  Agents that share a worktree also share its Git author, so whose a commit is comes from the chat's
  record: the command that made it, the edits to its files when cuadrilla made the commit, or the
  worker's own answer. Your own commits, and those that cannot be told, are in `other_commits`.
  `truncated` says that a list of commits was cut, and `unreadable` names the worktrees whose
  commits could not be read (`agent_id`, `error`).
- `GET /api/live?chat=<chat id>` pushes the record and the checklists as server-sent
  events: next to the state,
  `event: checklists` with `{"chat_id", "checklists", "checks"}` (`checks`: as `/steps` gives
  it, below), once when the stream opens and then on each change; and `event: record`, first with the record's latest 200 entries,
  `{"chat_id", "entries", "more"}`, then with only the entries that are new or changed since,
  `{"chat_id", "entries"}`: one with an `id` you have replaces it. A stream opened again starts
  with the latest 200 again.
- `GET /api/projects/<name>/chats/<chat id>/outcome`: what happened in the chat: `said`, the lead's
  last sentences (Markdown), or why its last turn failed (`ended`: how that turn did); `repos`, those
  the chat changed, with their commits, lines, files not committed and pull request; `checks`, as in
  `steps`; `tests`, the agents' last test run since their last edit; `diagram`, how many parts are
  `added`, `modified` and `removed` in the drawing of what the chat changed, null without one; and `next`, the one next step:
  `test`, `open_pr`, `merge`, `mark_done`, or null when what is left is none of these. It asks the Git
  host each time.
- `GET /api/projects/<name>/chats/<chat id>/steps`: `run`, the chat's latest
  [workflow run](workflows.md#watching-a-run), and `checks`, the latest checks of whether its work
  is done: `state` (`running`, `passed`, `failed`, `waiting` on you, or `let` when you let it go
  on), `attempt` of `tries`, and `checks`, each with its `name` (`command`, `review`, `preview` or
  `owner`), `text` (the command), `state` and `note` (why it failed). Either is `null` when there
  is none.
- `POST /api/projects/<name>/chats/<chat id>/rename` with `{"title": "..."}` (at most 200
  characters); the reply has the `chat`. A title you give is never replaced.
- `POST /api/projects/<name>/chats/<chat id>/archive` with `{}`: refused while a turn of the
  chat is queued or running; for unmerged work of any of its agents the reply is
  `{"confirm": "…"}` and nothing changes, until the request is repeated with
  `"confirm": true`. The lead is archived and its team's dev servers stop; a message to the
  chat, or `POST /api/agents/<chat id>/restore`, brings it back. Its worktrees are removed once
  their work is merged or pushed
  ([finished chats](configuration.md#chats-done-by-themselves-done_after_days)).
- `POST /api/projects/<name>/chats/<chat id>/done` with `{}` marks the chat done; the reply has
  the `chat`. With agents at work the reply is `{"confirm": "…"}` and nothing changes, until the
  request is repeated with `"running": "stop"` (stop them) or `"running": "wait"` (the chat is
  done once they finish). Refused while the chat waits for your answer. A message to the chat,
  an answer included, takes the mark off.
- `POST /api/projects/<name>/chats/<chat id>/working` with `{}` moves a chat in review, or a done
  one, back to `working`, until its agents have worked again; the reply has the `chat`.
- `POST /api/projects/<name>/chats/<chat id>/snooze` with `{}` takes the chat off the list for a
  week; `{"until": "2030-01-31"}` until that day begins, or until a date and time, in this
  machine's time zone; `{"until": null}` ends the snooze, and so does a message to the chat. Its
  `state` goes on changing meanwhile, and its questions still show in the inbox. The reply has
  the `chat`.
- `POST /api/projects/<name>/chats/<chat id>/delete` with `{}`: the reply is `{"confirm": "…"}`,
  what is lost, and nothing changes, until the request is repeated with `"confirm": true`. Then
  the chat's record, its agents, their worktrees and their local branches are deleted, merged or
  not; remote branches and pull requests stay. Refused while a turn of the chat is queued or
  running.
- In a [folder without Git](concepts.md#folders-without-git), for its chats' copies:
  - `GET /api/projects/<name>/chats/<chat id>/snapshots`: `{"snapshots": [...]}`, the latest 200,
    newest first, each with its `id`, `at`, `label`, `agent` and `run` (`null`: something you
    did) and `files`, those that differ from the one before.
  - `POST …/chats/<chat id>/undo` with `{"path": "src/a.py"}` puts one file back as it was when
    the folder was copied (or last applied to); with `"to": "<snapshot id>"`, as that snapshot
    has it. The reply has the `path` and `snapshot`, the state before, to undo it with.
  - `POST …/chats/<chat id>/apply` with `{}` writes the chat's changes to the folder, or only
    those of `"paths": [...]`: `{"applied": [...], "too_large": [...]}`. When a file changed in
    the folder since it was copied, the reply is `{"confirm": "…"}`, which files, and nothing is
    written, until the request is repeated with `"confirm": true`.
  - `GET /api/projects/<name>/applied`: `{"files": [{"path", "chat_id"}]}`, the folder's files that
    a chat's apply wrote or deleted, each until it changes again; the last 1000 applied.
  - `POST /api/projects/<name>/init-git` with `{}` makes the folder a Git repository:
    `{"project", "branch", "agents", "left_out"}`, `agents` those whose copies became worktrees,
    `left_out` what was not committed. Refused while a turn of the project is queued or running.
- `GET /api/projects/<name>/new-pull-request`: what a pull request between two branches would bring,
  with no chat. `?head=<branch>&base=<branch>` names them (default: by the project's branch
  flow) and `&fetch=1` fetches first. `{"head", "base", "branches", "bases", "unfetched",
  "repos"}`: `branches` can be `head`, and `bases` can be `base`; `unfetched` names the repositories
  whose remote gave no answer. Each of `repos` has its `name` (`null`: the folder's own), `commits`
  (the last 200, the oldest first), `count`, `files`, `unpushed` (commits that stay out), `push`
  (the remote lacks `head`, which is pushed first), `pull_request` (the open one there is),
  `blocked` (why there is nothing to open), `error` (why that can't be told) and `release` (it is the
  work branch into the release branch).
- `POST /api/projects/<name>/new-pull-request` with `{"head", "base", "title", "body", "draft",
  "repo"}` opens one, in one repository: `{"pull_request": {"number", "url", "state", "draft",
  "base", "opened"}}`; `opened` is `false` for one that was open already. One that would bring
  nothing is refused. Only the app can call it when it started the service.
- `POST /api/projects/<name>/new-pull-request/draft` with `{"head", "base", "repos"}` (`repos`: the
  names, default all): `{"title", "body"}`, written from the commits by the quick model of the
  project's program. Claude Code and Codex have one.
- `GET /api/ports/<port>`: who holds a port now: `{"port", "holder"}`. `holder` is `null` for a
  free port, else it has the `chat`, its `title` and `project`, `started_by`, and the program's
  `name` and `pid`; `chat` is `null` for a program of no chat.
- `POST /api/agents/<id>/environment` with `{}`: `{"env": {...}}`, the variables a terminal of the
  agent's chat gets, its ports among them.
- `GET /api/capabilities` (`?project=<name>` adds the project's settings): every capability
  with its settings and status, as `cuadrilla capabilities --json`. `POST /api/capabilities`
  with `{"name": "chrome", "state": true, "project": "<name>", "role": "<role>"}` (`state`
  `false`: off, `null`: inherit; `project` and `role` optional) sets one and returns the
  listing of that scope.
- `GET /api/diagrams`: the [Diagrams](capabilities.md#diagrams-diagrams) capability as Settings
  shows it: `{"on", "installed", "installing", "error", "works_with", "needs", "node"}`; `node` is
  `{"version", "problem"}`. `POST /api/diagrams` with `{"on": true}` turns it on for every project and
  answers while it installs, so read it again until `installing` is `false`; `{"on": false}` turns it
  off.
- `GET /api/agents/<id>/diagrams`: the diagrams a chat's lead had drawn, `{"diagrams": [{"name",
  "title", "file", "drawn_at", "parts", "links", "bases"}]}`; of what a chat changed, `bases` is what each repository
  was compared with, and a part's `lines` how many of its files' lines changed. `GET /api/agents/<id>/diagrams/<name>`: `{"page"}`,
  the file of one's page. `GET /api/projects/<name>/map/<view>`: the
  same for a view of [the project map](capabilities.md#the-project-map); the page is drawn first where it
  isn't yet, which needs Diagrams on.
- `GET /api/projects/<name>/map`: the map, `{"diagrams", "repos", "known", "stale", "chat", "drawing",
  "problem"}`. Each part of its `diagrams` also has its `source` and the `chats` that changed it. `repos` is
  `[{"name", "branch", "commit", "behind"}]`: the commit it was read at, and how many commits ago.
  `known` is `false` for a map written by hand, `chat` is the one that draws it, and `problem` says why it
  can't be drawn. `POST` with `{}` has it drawn, or drawn again: `{"chat"}`. In
  `/api/state` a project's `map` is when its map last changed, or `null`.
- `POST /api/agents/<id>/capabilities` with `{"chrome": true}` (`false`: off, `null`: inherit):
  the agent's own setting; the reply has the agent's `capabilities` and `running`, whether a
  turn runs now (the change applies from the next one). `POST /api/agents` takes
  `"capabilities": {"chrome": true}` for a new agent. A refused change is a 400 with
  `{"error": "…"}`.
- `POST /api/agents` takes `"workflow": "<name>"` for a new lead, as `spawn --workflow`; an
  unknown one is a 400 with `{"error": "…"}`.
- `POST /api/agents` with `"role": "lead"`, `"worktree": true` and no `"name"` starts a task whose
  chat is titled from its `task`, as a new chat is from its message.
- `POST /api/agents/<id>/compact` with `{"instructions": "..."}`.
- `GET /api/cost?by=project|day|agent|model|role&since=YYYY-MM-DD&until=YYYY-MM-DD&project=<name>`:
  the cost report (with `days`, every local day of the range, and `series`, the spend per day
  and group) and the budgets with their state, as the **Cost** view shows them.
- `GET /api/agents/<id>/inbox`: the agent's waiting messages (neither delivered nor
  withdrawn), oldest first; `GET /api/teams/<lead-id>/messages`: every message of that lead's
  team, oldest first. `GET /api/agents/<id>/events` names the agent's `team_lead` (`null`:
  none). An unknown id is a 400.
- `POST /api/settings/switch` with `{"key": "keep_awake", "on": false}` turns one global on/off
  setting on or off ([configuration.md](configuration.md#settings)) and keeps every other one.
- `GET /api/ledger`: the desktop app's token ledger (`core/ledger.py`): the spend per task,
  agent and the last 14 days (each task with its `estimate_usd`), the week's spend against
  the weekly limit, and flags: `lead_context` (a lead's context keeps growing) and
  `task_estimate` (a task spent past its estimate).
  `GET /api/usage?since=YYYY-MM-DD` is what the days since were spent on (`core/usage.py`): the
  total, the chats, the agents' time, the spend per day and program, each workflow with the
  average cost of a chat merged with it, and the budgets. `POST /api/budgets` with
  `{"project": "<name>", "amount_usd": 25, "period": "month", "warn_at": 80, "hard_stop": false}`
  (what is left out stays) sets a project's budget, the global one without `project`;
  `POST /api/budgets/remove` removes it.
  `POST /api/ledger/limit` with `{"limit_usd": 40}` (`null`: none) sets the weekly limit, the
  global setting `weekly_limit_usd`.
- `GET /api/agents/<id>/code/changes`, `…/code/patch?path=<path>`, `…/code/tree` and
  `…/code/file?path=<path>`: the code view (`web/code_api.py`). Besides the Host check, these
  refuse a request whose `Origin` or `Sec-Fetch-Site` names another site, GET included. For a copy
  of a folder without Git the changes are counted from the folder as it was copied; `changes` and
  `patch` take `?since=<snapshot id>` to count them from a snapshot. In a folder with several
  repositories a file is named with its repository's directory, `frontend/src/app.ts`, here and in
  every route below; `changes` also has `repos`, those the chat changed, each with its `name`,
  `branch`, `base`, `files` (how many), `added` and `removed`, and `commits` has the commits of all
  of them, each with its `repo`, and `repos` with whether each branch is pushed. `unreadable` names the
  repositories that could not be read; `since` is about the folder's other files alone.
  `…/code/commits` lists the branch's commits since it left its base, newest first, each with
  the files it changed, and whether the branch is pushed: `upstream` is the remote-tracking
  branch it is compared with (its upstream, else the remote's branch of the same name) and
  `unpushed` the commits not there, both `null` when there is none. It asks the remote nothing:
  it goes by what was last fetched or pushed.
  `POST /api/agents/<id>/code/revert` with `{"path": "src/app.ts"}` puts one changed file of a
  repository's worktree back as its base has it, as an uncommitted change (the index is left
  alone): `{path, snapshot}`, where `snapshot` names what the file held before, kept in the
  repository for about two weeks. The same request with `"to": <snapshot>` puts that back. Each file
  is reverted on its own: renames are not followed, so reverting a renamed file's new name
  removes it, and its old name stays deleted until that one is reverted too. A
  folder without Git undoes a file of the chat's copy instead
  (`POST /api/projects/<name>/chats/<id>/undo`).
- `GET /api/agents/<id>/code/uncommitted`: what is not committed in the chat's worktree, whatever
  its base: `repos`, each with its `name` (`null` when the project is one repository), `branch` and
  `files`, and a `message` drafted from the chat. A file is as in `changes`, with a `version` and
  `secret`, true for a new file whose name says that it holds one (`.env`).
  `…/code/uncommitted/patch?path=<path>` has one file's `hunks`, numbered by `index`, and `splits`,
  whether some of them can be committed without the others. A new, deleted or binary file, one that
  a Git filter changes (Git LFS) and one too long to show go whole.
  `POST /api/agents/<id>/code/commit` with
  `{"message": "Fix the login", "files": [{"path": "src/app.ts", "version": "…", "hunks": [0, 2]}]}`
  commits those hunks, or without `hunks` the whole file, on the chat's branch:
  `{commit, branch, repo, files}`. The files are of one repository; the rest stays in the worktree,
  and what was staged of other files stays staged. The project's hooks run. A file that changed since its
  `version` was read is refused, and then nothing is committed.

## The desktop app

In the desktop app a chat is one task: you say what you want, agents do it, and you land the result.
This section is how to follow a chat, bring its work in, and do the rest of your Git work, by hand or
by asking. Every view and button is in
[apps/desktop](../apps/desktop/README.md), and the app's words are in the
[glossary](concepts.md#glossary).

### Reading a chat

The header says how the chat stands: *Working*, *Waiting on you*, *Ready to test*, *In review* or
*Done*.

- **What happened** comes first once the chat is in review or done: how the work ended, what changed in
  each repository, the checks that passed, failed or didn't run, and what is still open; with
  [Diagrams](capabilities.md#the-plan-and-what-changed) on, **What changed** opens the drawing of it. Its button is
  the one next step, such as **Test it in the Preview**, **Commit the changes** or **Land**. To have
  something done differently, **Ask for changes**.
- **Each agent's turn is a group**, headed by the agent's name, what it is for, how long it took and
  when. It is open while the agent works, then folds to its last message; click its head to open
  it. A worker's result is a card with its summary, commits and tests.
- **Showing**, over the conversation, picks whose you read: **Everyone**, **Lead only** or one agent.
  **Fold all** folds every turn.
- **Team**, a tab once the chat has more than one agent, has a card for each: what it is for, what it
  changed, how long it worked and what that cost. Click one for its result, commits, files and
  messages, and the brief it was given. **All messages** has what the agents told each other.
- **When it waits for you**, a bar over the conversation leads to the plan to read or the question to
  answer.

More: [the Chat tab](../apps/desktop/README.md#the-chat-tab) and
[the Team tab](../apps/desktop/README.md#the-team-tab).

### Quick actions

Not every request is a coding task. Ask a chat for a Git command or a pull request and its lead does it
on your own checkouts, in one repository or in each, with no workers and no worktree:

- "Open a PR from develop into main."
- "Make a branch called `new-prices` off develop in both repos."
- "Cherry-pick the last commit onto `hotfix`."
- "What changed in backend this week?"

A question is answered at once. What changes something shows a **card** first: what will run, in which
repositories, and what is skipped and why. Confirm it, or press **Cancel**; nothing runs until you do. Your
[automation profile](configuration.md#automation-profile) can allow an action without a card.

Nothing is pushed by force, a protected branch takes pull requests only, and a conflict refuses the
action before a branch moves. To resolve it, [do the move yourself](#moving-work-between-branches).
Every action and its rules: [agents.md](agents.md#quick-actions).

### Committing to a branch

For changes in your own checkout, open **Source control** and pick **Your checkout** in the menu at the
top. Each repository has a card.

1. Tick the files to commit. In a folder of several repositories, untick a repository to leave it out.
2. **Commit to** is the branch checked out. Pick another, or **New branch from…** any branch or commit,
   and you switch to it with your changes. If they conflict with what that branch has, it names the
   files and nothing changes.
3. Write the message: one for all, or tick **A message for each repository**.
4. Press **Commit**, or pick a way in **Commit and push ▾**:

| Way | What it does |
|---|---|
| **Commit and push** | pushes to the branch's remote; a new branch gets one the first time |
| **Commit and push to another branch…** | pushes to another remote branch, or a new one |
| **Commit, push and open a pull request** | also opens one into the branch you pick, with the commit's message as its text |
| **Commit only** | commits; push later with **Push**, on the repository's row |

A chat's branch can't be picked here, as its agents work on it in a worktree; commit its changes in the
chat or in its own section. More: [Commit and push](../apps/desktop/README.md#commit-and-push).

### Pull requests between branches

To open a pull request without a chat, press **New pull request**, beside the name of the Source control
view. Pick the branch it is **From** and the one it goes **into**, and tick the repositories. Each says how
many commits and files it would bring, or why there is nothing to open.

Write the title and description, or press **Draft with Lead** to have them written from the commits. A
branch is taken as the remote has it: commits you haven't pushed stay out, and the row says how many.
It works with GitHub and GitLab.

### The branch flow

If your work gathers in one branch and is released from another, say so once, in the project's settings
under **Branch flow**. For each repository, pick:

- the **work branch**, such as `develop`: new chats start from it, and Land offers it first;
- the **release branch**, such as `main`: where it isn't also the work branch, agents can't push to it.

While the work branch is ahead, **Release** is in the top bar, unless you turn that off. It opens one pull request into the release
branch in every repository with something to release. What holds when you pick nothing, and when a
skill names another branch: [automation.md](automation.md#where-chats-start-and-land).

### Landing work

A chat's work stays on a branch of its own until you land it. **Land** is in the chat's header, in What
happened, in the Pull request tab and in Source control. It lands commits only: files that aren't
committed stay in the chat, and the panel says how many. Pick a way; each says first what it will do:

| Way | What it does | Pick it when |
|---|---|---|
| **Open a pull request** | pushes the chat's branch and opens a pull request, or a merge request on GitLab, with a drafted title and description | someone reviews the work, or the base is protected |
| **Merge into `main`** | merges the branch with a merge commit and pushes `main`, where there is a remote; no pull request | you work straight on `main` |
| **Push to `main`** | moves `main` on to the branch, with no merge commit | the same, and `main` hasn't moved since |

`main` stands for the chat's base. The panel starts on the way your
[profile](configuration.md#how-work-lands) names. In a folder of several repositories, a merge or a push
lands every changed one in one go, and you tick those that get a pull request.

Once a pull request is open, the **Pull request** tab has its comments and checks, and **Merge into
`main`** there merges it on GitHub or GitLab. On a draft the button is **Mark ready and merge**.

**Stacks.** To build one chat's work on another's, pick the other chat's branch as the base in the Land
panel. When the chat below lands, the one on top goes where that went.

Nothing is ever forced, and a protected base refuses a merge or a push. All the rules:
[automation.md](automation.md#landing-work-yourself).

In a [folder without Git](concepts.md#folders-without-git) there is nothing to merge: **Apply to
folder**, in the Changes tab, writes the chat's changes into your files.

### Moving work between branches

Any branch's work can go to any other, a chat's or yours. In Source control's **History**, open a
branch's menu with a right-click or its **⋯**; the menu of a chat has the same.

| Action | What changes | Pick it when |
|---|---|---|
| **Merge into…** | the branch you pick gets the work | a branch is done, or needs what another one has |
| **Rebase onto…** | the branch's own commits are made again on top of the one you pick | you want it to start from there |
| **Cherry-pick onto…** | the branch you pick gets a copy of the commits you leave ticked | only some of them should go |

To pick one commit, drag it in History onto a branch, or use its own menu. A dialog says what will
happen, and which files conflict, before anything does. Nothing is pushed.

It is refused while an agent works in the worktree that has the branch, and for a protected branch.
When files conflict, the same **Conflicts** view opens as below: in the chat for a chat's branch, else in
Source control for your checkout.

### Resolving conflicts

When the chat and its base changed the same lines, the Land panel says how many files conflict.

1. Press **Resolve the conflicts**. The base is merged into the chat's branch, in the chat's own
   worktree, and the **Conflicts** tab opens. Your checkout isn't touched.
2. For each conflict, **Keep yours** (the chat's side), **Keep theirs** (the base's), **Keep both** or
   **Edit the result**. Or press **Let an agent resolve them** and review what it wrote; **Undo what it
   did** puts the conflicts back.
3. **Mark this file resolved**, for each file.
4. **Finish the merge** commits it on the chat's branch. That lands nothing yet: press **Land** again.

**Abort the merge**, in the chat's header, puts everything back as it was before. Until you finish or
abort, cuadrilla checks, commits, pushes and merges nothing of the chat.

Source control shows the same view for a merge, a pull, a rebase or a cherry-pick that conflicts in your
own checkout.
No agent is offered there, as agents don't work in your checkout. More:
[Conflicts](../apps/desktop/README.md#conflicts).

## Upgrading

The dashboard's settings show the installed version, and `cuadrilla version` the version and
the kind of install. cuadrilla ships as a Mac application on its GitHub Releases, not on a
package index ([releasing.md](releasing.md)). The app is upgraded by replacing it with the
new release's; its next launch sets the service up again. A checkout is upgraded as below.
An upgrade has three parts.

**Before.** Run `cuadrilla upgrade` (or `cuadrilla upgrade --dry-run` first, which changes
nothing). It refuses while any turn is queued or running: wait for them (`cuadrilla ps` shows
no agent `running` or `waiting`) or `cuadrilla stop` the agents. Then it backs the state up and
prints where, with the command that brings it back, for example:

```
backup: /home/dev/.orchestrator/backups/20261113T142530Z
  to go back: `cuadrilla state restore 20261113T142530Z --yes`
```

**The upgrade.** `cuadrilla upgrade` prints the command for the kind of install it found, with
paths quoted for the shell:

| install | upgrade |
|---|---|
| `uv tool install --editable '.[app,menubar]'` from a checkout | in the checkout: `git pull` (or update its branch as you do), then the same `uv tool install --editable` line with the extras the install has |
| a checkout used with `uv run` (cuadrilla runs in the checkout's own `.venv`) | in the checkout: `git pull`, then `uv sync` with the extras you synced with ([CONTRIBUTING.md](../CONTRIBUTING.md#setup)) |
| a checkout installed editable into another environment | in the checkout: `git pull`, then `<python> -m pip install -e .` with that environment's Python and the extras you installed (`uv pip install --python <python> -e .` where it has no pip) |
| the Mac app's own environment (installed from `cuadrilla.app/Contents/Resources/agentd`) | download the new release's `.dmg` from the Releases page and replace the app; quit it first |

A package installed from a file or URL is installed again from there. A package from an index
is not this project's: `upgrade` names no index command, and says to download cuadrilla from
its Releases page or install it from a checkout instead. An
environment without the distribution `agentd` (an install from before it was renamed) takes
the steps of [Upgrading to the distribution name `agentd`](#upgrading-to-the-distribution-name-agentd).

**After.** Processes that started before the upgrade keep running the old code until they are
restarted. `cuadrilla upgrade` lists the ones it finds for this home, with how to restart each:

- the background service, if it is installed: `cuadrilla service install` again, with the
  `--host` and `--port` of its unit, which it prints; this restarts it;
- an open `cuadrilla app` window (found by the lock it holds): quit it and open it again; its
  own dashboard server stops with it;
- the menu-bar item (found the same way): quit it and start `cuadrilla menubar` again;
- a dashboard server recorded as running that is neither the service's nor the window's: a
  `cuadrilla web` started by hand, to stop (Ctrl-C) and start again;
- the launcher, if it is installed: `cuadrilla app install` again, which records the new
  version and the install's Python.

What it cannot see it names in words: an open `cuadrilla chat` (leave it, and continue with
`cuadrilla chat --continue`), and a `cuadrilla web` started by hand that is not the last
dashboard server started (only that one is recorded). Then check the version with
`cuadrilla version`, and in the dashboard's settings once the page is reloaded.

**Going back.** Install the previous version (in the checkout, check out the earlier commit
and install or sync as above), restart as above, and if the newer version
changed the state in a way you want undone, restore the backup:
`cuadrilla state restore <name> --yes`.
Schema changes are additive, so an older version opens a database a newer one has used
([backups and versions](state.md#backups-and-versions)).

## Upgrading from `openfleet`

The product and its command were `openfleet`; they are now `cuadrilla`
([ADR 0004](adr/0004-working-name.md)). For one release `openfleet` still works: it runs the
same command and prints a one-line notice on stderr. The release after that removes it. The
home `~/.orchestrator`, its projects and agents, and every internal name stay as they are.

The background service's label and the launcher's name come from the product's name, so they
change too (`local.cuadrilla.web`, `cuadrilla.app`), and the new command cannot remove the old
ones. For an install from the checkout:

1. Before you update the checkout, with the old command: `openfleet service uninstall` and
   `openfleet app uninstall`, for whichever you installed. Quit `openfleet menubar` if it runs.
2. Update the checkout, then in its `services/agentd`:
   `uv tool install --python 3.14 --editable '.[app,menubar]'`, with the extras you installed
   before. The distribution is still `agentd`, so this replaces the tool and adds the command
   `cuadrilla` next to the alias.
3. `cuadrilla service install` (with the `--host` and `--port` you used) and
   `cuadrilla app install`. Start `cuadrilla menubar` again if you use it.

An open `openfleet chat` session keeps working through the alias; continue it with
`cuadrilla chat --continue`, which allows `Bash(cuadrilla *)`. Your own scripts and aliases that
call `openfleet` need the new name before the alias goes.

**The Mac app** is now `cuadrilla.app`. Move `openfleet.app` to the Trash and install the new
one: it sets up its Python environment again, in `~/Library/Application Support/cuadrilla`,
on its first launch. Then the old `~/Library/Application Support/openfleet` and the link
`/usr/local/bin/openfleet` can be removed; **Install Command Line Tool…** links
`/usr/local/bin/cuadrilla`.

## Upgrading from `orch`

The command used to be `orch` (then `spartito` and `openfleet`); it is now `cuadrilla`, and `orch` is gone
(there is no alias). The internal names keep theirs: the home `~/.orchestrator` with
`orch.db`, the `ORCH_*` variables, the `orch` MCP server and its `mcp__orch__…` tools and the
agents' `orch/` branches. The Python package, then `orchestrator`, is now `agentd`.

An install from before the rename is the tool `orchestrator` (`uv tool list`), whose `orch`
script imports the package `orchestrator`, so it stops working once the checkout has the new
code. Replace it with the steps of
[Upgrading to the distribution name `agentd`](#upgrading-to-the-distribution-name-agentd):
`uv tool uninstall orchestrator` removes `orch` with the old tool, the next step installs
`cuadrilla`, and the service and the launcher are installed again for the new environment.
Until then the command is `orch`: run `orch ps` in step 1, before you update the checkout.

- **An open `orch chat` session** was allowed `Bash(orch *)`, and `orch` no longer exists.
  Leave it and continue it with `cuadrilla chat --continue`, which allows `Bash(cuadrilla *)`.
  Its conversation still shows `orch …` commands: if it tries one, tell it the new name.
- **Your own scripts, aliases and notes** that call `orch` need the new name.

## Upgrading to the distribution name `agentd`

The checkout installs itself as the Python distribution `agentd`, with the import package
`agentd` and the command `cuadrilla` ([ADR 0004](adr/0004-working-name.md)). Before, the
distribution was `spartito` (and earlier `orchestrator`), the import package `orchestrator` and
the command `spartito` (earlier: [Upgrading from `orch`](#upgrading-from-orch)). The home
and every internal name stay. uv names a tool after its distribution, so
`uv tool install --editable` installs into a new tool directory, `<tool dir>/agentd`
(`uv tool dir` shows the tool directory), next to the old `<tool dir>/spartito` or
`<tool dir>/orchestrator`. The background service and the launcher run the old environment's
Python with `-m orchestrator`, so they need a reinstall too.

Once the checkout has the new code, the old install stops working: its command, service and
launcher import the package `orchestrator`, which is gone. So:

1. Before you update the checkout, wait until no agent works: `spartito ps` (with the
   command's older name: see [Upgrading from `orch`](#upgrading-from-orch)) shows no agent `running` or `waiting`. Leave open chat sessions, and quit the window and the
   menu-bar item. Then, with the old command, remove what it installed under the old name (the
   new name gets its own label and launcher, which do not replace these):
   `spartito service uninstall` and `spartito app uninstall`.
2. Update the checkout, then remove the old tool: `uv tool uninstall spartito` (or
   `orchestrator`, whichever `uv tool list` shows).
3. In the checkout's `services/agentd`: `uv tool install --python 3.14 --editable '.[app,menubar]'`,
   with the extras you installed before.
4. `cuadrilla service install`, with the `--host` and `--port` you used: it rewrites the unit
   with the new environment's Python and `-m agentd`, and restarts the dashboard.
5. `cuadrilla app install`: the launcher under its new name, with a new copy of Python and its
   record.
6. Check: `uv tool list` shows `agentd` with the executable `cuadrilla`;
   `cuadrilla service status` shows that the web UI answers. Start `cuadrilla menubar` again
   if you use it, and continue a chat with `cuadrilla chat --continue`.

Between steps 2 and 5, the processes started from the old environment cannot start anything
new, because its Python and its package are gone:

- **A running turn** finishes normally. A turn its runner starts next (a queued message)
  fails at once with an error naming the old environment or the package `orchestrator`: send
  the message again.
- **The dashboard service** still serves the page, but starting a turn fails with an error
  and leaves the agent `waiting` with no runner, and later messages queue behind that turn.
  Run `cuadrilla stop <agent>`, then send again. If the service stops, launchd or systemd
  cannot restart it before step 4.
- **The launcher** names the removed environment: it reports that Python changed since
  `cuadrilla app install`, does not open, and posts no notifications until step 5.
- **A Claude Code agent in a running turn** has an MCP server from the old environment: its
  `spawn` and `send` calls fail and leave the new turn `waiting` (`cuadrilla stop`, then again),
  and writes to its memory directory are refused until the turn ends. Its next turn uses the
  new environment. The same holds for the MCP server of an open `cuadrilla chat`.

In a checkout used with `uv run`, `uv sync` does the same for `.venv`: nothing else to do.
