# MCP servers

> **Phase 1 and connections are built; the rest is a design.** [What works today](#what-works-today)
> describes what you can use now: MCP servers that you add in cuadrilla, given to Claude agents as
> capabilities, their status and signing in to them. Unless it is marked built, everything from [Design of the later phases](#design-of-the-later-phases) on
> is **not built yet**: those commands, options, pages and endpoints do not exist.
> Facts are marked **[documented]** (in the public Claude Code or Codex docs; sources at the
> end), **[observed]** (seen on one machine, with Claude Code 2.1.322 unless
> another version is named) or **[unverified]**.
> The owner has decided the design's open questions; see [Decisions](#decisions). M14 builds part of
> the design, as **connections** ([ADR 0043](adr/0043-beyond-the-code.md)); see
> [What M14 builds](#what-m14-builds).

An *MCP server* gives a coding agent a set of tools, such as a ticket tracker's or a
database's. Every Claude agent runs with `--strict-mcp-config`. It gets cuadrilla's own `orch`
server (lead roles), the servers you added in cuadrilla and turned on for it, and nothing else.
Your own Claude Code MCP servers, plugin servers and claude.ai connectors never reach agents.
The loadout's `mcp = inherit` would give all of them at once; it is honoured only from your
own files (the home's `loadout.toml`, home role files and the packaged roles), never from a
project's own files ([Overrides](configuration.md#overrides-loadouttoml)).

Each MCP server is a [capability](capabilities.md) of its own, named `mcp:<name>`. You turn it
on and off at the same levels as `chrome`: globally, per project, per role and per agent.

- [What works today](#what-works-today)
- [Design of the later phases](#design-of-the-later-phases)
  - [The model](#the-model)
  - [Discovery and status](#discovery-and-status)
  - [Wiring per provider](#wiring-per-provider)
  - [The MCP page, the command and the API](#the-mcp-page-the-command-and-the-api)
  - [Adding and signing in](#adding-and-signing-in)
  - [Safety](#safety)
  - [Storage](#storage)
  - [Phases](#phases)
  - [What M14 builds](#what-m14-builds)
  - [Decisions](#decisions)
  - [Not verified yet](#not-verified-yet)
  - [Sources](#sources)

## What works today

Phase 1 of the [phases](#phases): servers added in cuadrilla, a local command (stdio) or a
remote URL (HTTP), turned on and off as capabilities, and passed to Claude agents' turns; and from
M14, [connections](#connections): a service with its status and your sign-in.

> **A server that needs a key:** type it once with `cuadrilla mcp key NAME`. It goes to your Mac's
> Keychain, and every turn that has the server gets it, also one that the background service
> starts ([Keys](#keys)). A variable without a key must be set where the turn starts
> ([The variables](#the-variables)).

### Adding a server

```sh
cuadrilla mcp add docs-db --command docs-db-mcp --arg --read-only \
  --env 'DOCS_DB_URL=${DOCS_DB_URL}' --reaches "the docs database, read-only"
cuadrilla mcp add remote-docs --url https://mcp.example.com/mcp \
  --header 'Authorization: ${DOCS_TOKEN}'
```

```
$ cuadrilla mcp add docs-db --command docs-db-mcp --arg --read-only --env 'DOCS_DB_URL=${DOCS_DB_URL}' --reaches "the docs database, read-only"
added docs-db (stdio): runs docs-db-mcp on this machine as you, with your files, your network and the environment it is given; the docs database, read-only
it needs DOCS_DB_URL: `cuadrilla mcp key docs-db DOCS_DB_URL` keeps its value in the keychain
it is off until a level turns it on: `cuadrilla mcp on docs-db` (globally; --project P, --role R or --agent A for less)
```

- **The name**: letters, digits, `_` and `-`, at most 64 characters, starting and ending with
  a letter or digit and without `__` (`docs_db` and `docs-db` work; `_docs`, `docs_` and
  `docs__db` do not). Claude Code reads a tool name `mcp__<server>__<tool>` up to the second
  `__`, so no server's tools can then pass for another server's. The names of cuadrilla's own
  `orch` server and of the desktop app's browser tools (`preview`, the
  [`preview` capability](capabilities.md#preview-preview-browser-tools)), and the names Claude
  Code reserves (`claude-in-chrome`, `computer-use`, `workspace`), are refused, and so is a name
  in use: remove that server first. The server's
  tools are `mcp__<name>__<tool>` in the agent's turn.
- **A command or a URL**, exactly one of them. `--command` runs a local server on stdio, with
  `--arg` (repeatable, in order) and `--env NAME='${VAR}'` (repeatable). `--url` is a remote
  server over HTTP (`http://` or `https://`, without a user name or password in it), with
  `--header 'Name: ${VAR}'` (repeatable).
- **Arguments** are stored and shown as written. One that starts with `-` is taken as the
  value: `--arg --read-only` and `--arg=--read-only` both work.
- **No secret is stored in the database.** Three things are checked: every `--env` value, every `--header`
  value and every query parameter value of the URL (`?team=${DOCS_TEAM}`) must be exactly one
  `${VAR}` reference. A literal value is refused (`put the value in an environment variable of the
  service and write ${VAR}`), and so are `${VAR:-default}` and text around the reference.
  For a header such as `Authorization: Bearer …`, put the whole value, `Bearer` included, into
  the variable. The command, the arguments and the URL's path are stored as given and not
  checked: keep secrets out of them. A URL with a fragment (`#…`) is refused. Where the
  values come from: [Keys](#keys) and [The variables](#the-variables).
- **`--reaches`** adds your own line on what the server reaches, after the one cuadrilla
  writes; one line, at most 300 characters.
- **A new server is off** at every level until you turn it on.
- **Only you add and remove servers.** `cuadrilla mcp add` and `cuadrilla mcp remove` are
  refused in every agent's turn, the orchestrator agent's included, and in a `cuadrilla chat`
  session, whose model may run `cuadrilla` commands without asking: run them in your own
  shell. Agents have no MCP tool for them: a server decides what code runs, and with whose
  credentials.

A server cannot be edited: remove it and add it again (its levels go with the removal).

### Listing and showing

```
$ cuadrilla mcp --project my-app
  NAME         TRANSPORT  TARGET                   GLOBAL         PROJECT  LAST STATUS
  docs-db      stdio      docs-db-mcp              off (default)  on       connected
  remote-docs  http       https://mcp.example.com  off (default)  inherit  -
role reviewer: mcp:docs-db off (final)
role tester (my-app): mcp:docs-db on
```

`TARGET` is the command, or the URL's origin only (scheme, host and port: no path and no
query). `GLOBAL` and `PROJECT` are the levels as in `cuadrilla capabilities`, and the lines
below the table are the roles' settings. `LAST STATUS` is the server's status at the latest
turn that recorded one for it ([Its status](#what-the-agents-turn-gets)) or at a check since, such as
`connected`, `needs-auth` or `skipped: DOCS_DB_URL is not set`; `-`: none yet.
`cuadrilla mcp --refresh` checks every server now: it starts the local ones and connects to the
others. Without servers, the command says how to add one.

`cuadrilla mcp login remote-docs` signs in to a remote server and waits for you
([Connections](#connections)). The first time it needs `--also-claude-code`, your word that the
server may also go into your own Claude Code configuration. Both are yours alone, as `add` is.

```
$ cuadrilla mcp show docs-db --project my-app
name         docs-db  (capability mcp:docs-db)
transport    stdio
command      docs-db-mcp
args         --read-only
env          DOCS_DB_URL=${DOCS_DB_URL}
keys         DOCS_DB_URL set
reaches      runs docs-db-mcp on this machine as you, with your files, your network and the environment it is given; the docs database, read-only
global       off (default)
project      on
last status  connected
roles        reviewer off (final), tester (my-app) on
agents       fix-login-3f2a on
```

`agents` lists the agents whose own setting names the server. `--json`, on the list and on
`show`, gives each server's capability entry (as in `cuadrilla capabilities --json`) with
`kind: "mcp"`, `server`, `origin` (`cuadrilla`), `transport` (`stdio` or `http`),
`definition` as shown above (stdio: `command`, `args`, `env`; HTTP: `url`, the origin only,
and `headers`), `reaches`, `own_reaches` (your line, or `null`), `keys` (each variable it names, with `set` and `set_at`), `tools` (`null`: all of
them), `last_status`, the levels (`global`, `roles`, and with `--project` `project` and
`project_roles`) and `agents` (`{agent id: true|false}`).

`cuadrilla capabilities` lists the servers too, in a section of their own under their
capability names (`mcp:docs-db`).

### Turning a server on

```sh
cuadrilla mcp on docs-db                                # every agent
cuadrilla mcp on docs-db --project my-app               # the agents of my-app
cuadrilla mcp off docs-db --role reviewer               # reviewers never get it
cuadrilla mcp on docs-db --role tester --project my-app # the testers of my-app
cuadrilla mcp on docs-db --agent fix-login-3f2a         # this agent
cuadrilla mcp inherit docs-db                           # back to the level above
```

`cuadrilla mcp on|off|inherit NAME` is `cuadrilla capabilities on|off|inherit mcp:NAME`, with the
same options and output; `NAME` may be written `docs-db` or `mcp:docs-db`. Every rule of
[capabilities.md](capabilities.md#turning-them-on-and-off) applies: the levels default, global,
project, role and agent; a role's `off` is final; an agent gives only what its own turn has,
also through a `cuadrilla` command run in its turn; only you and the orchestrator agent turn a
server on globally, for a project or for a role. A new agent gets one with
`cuadrilla spawn --capabilities mcp:docs-db`, or with `capabilities="mcp:docs-db"` in the MCP
tools `spawn_agent` and `send_message`. The dashboard's capability controls (the
**Capabilities** box, an agent's **Settings & usage** section, the new-agent dialog) list each server like any
other capability; adding and removing are on the command line only.

```
$ cuadrilla mcp remove docs-db
removed docs-db; its settings were removed from: global, role reviewer, project my-app
```

Removing a server removes its keys from the keychain first; when that fails (it is locked), the server and
its settings stay. It removes its setting at every level too (global, each project, their roles,
each agent's own), so a later server of the same name starts with none.

### What the agent's turn gets

For a Claude agent whose next turn has at least one server on:

- **One MCP configuration, in a private file.** The turn's servers, and the `orch` server
  where the agent has it, go into one file, `<home>/run/private/mcp-<run id>.json`, passed
  with `--mcp-config <file>`. `--strict-mcp-config` stays (unless the loadout sets
  `mcp = inherit` from your own files, which drops it as before), so nothing else loads.
  The directory has mode `0700`, and the file is created with mode `0600`. It is removed
  when the turn ends, however it ends; files left by runs that are no longer active (a
  killed runner) are removed the next time such a file is written. Empty `args`, `env` and
  `headers` are left out. A turn without servers runs exactly as before, with the `orch`
  server's configuration on the command line.
- **`${VAR}` unexpanded, except for keys.** A variable with a [key](#keys) has its value in the file.
  The file holds the other references as you wrote them, never their
  values, and Claude Code expands them from the turn's environment (observed once with
  Claude Code 2.1.322).
- **A server whose variable is not set is left out.** Before the turn, every `${VAR}` in a
  server's command, arguments, `env` values, URL and header values must have a key or be set in the
  environment the CLI gets; an empty value counts as set. A server with one that is not is
  left out of that turn, and the turn's log line says so:
  `capabilities for this turn: mcp:remote-docs; skipped: mcp:docs-db (DOCS_DB_URL is not set)`
  (with several: `A, B are not set`). When every server of a turn is left out, the turn runs
  as one without servers.
- **Tool search.** With the loadout's default [`tool_search = auto`](configuration.md#tool-search),
  the turn gets Claude Code's tool search: the server's tool schemas are loaded on demand,
  and the `orch` tools of a lead stay loaded upfront (`"alwaysLoad": true` on that server).
- **Each call is held.** Nothing is added to `--allowedTools` for a server. cuadrilla has Claude Code
  ask before every call to it, in every permission mode, and answers by what you let agents do:
  [What agents may do with a server](#what-agents-may-do-with-a-server).
- **A failing server** does not fail the turn: Claude Code waits for it up to `MCP_TIMEOUT`
  (30 seconds by default) and goes on without its tools. **[documented]**
- **Its status.** The turn records, for its own servers, the status Claude Code reports when
  it starts (`connected`, `failed`, `needs-auth`, …), and `skipped: DOCS_DB_URL is not set`
  for a server left out. A server Claude Code does not report has no status. `cuadrilla mcp`,
  `cuadrilla mcp show`, `cuadrilla capabilities show AGENT` and the MCP tool `get_agent` show it
  (`last_status`).

A Codex agent skips every server with the note `codex does not support it`, and an OpenCode
agent with `opencode does not support it`; the setting stays. An OpenCode lead still gets the
`orch` MCP server ([OpenCode](#opencode)).
The agent's log line `capabilities for this turn: …` and `cuadrilla capabilities show AGENT`
name the servers like any other capability.

### What agents may do with a server

Every server you added is a [connection](#connections), for *test* or for *production*. For each project you say
what its agents may do with it. It starts on *Ask before changes*, and one that nobody called a test counts as
production, which always asks.

| Access | Looking something up | Changing something |
| --- | --- | --- |
| `off` | refused: the turn goes without the server | refused |
| `read` | runs | refused |
| `ask`, the default | runs | waits for your card |
| `allow`, for test only | runs | runs |

- **The access decides, not the permission mode.** A read runs on Hands-on, and a change waits on
  Autopilot. While an agent plans, in a step that only reads and in a workflow's trial, every change is refused.
- **A tool is a change until you say otherwise.** It counts as a read when you marked it so, or when its
  server says so (`readOnlyHint`) and you accepted that. A tool that is new, or whose hints changed, is a change
  again until you look at it. So until you have looked at a server's tools, each of its calls asks.
- **What cuadrilla can't see:** Claude Code reports a tool's name and hints, and not its description or its
  arguments. One whose description alone changed stays as you marked it.
- **The card** is in the chat and the Inbox: the service, test or production, the value now and
  after, and the exact call. The connection, the tool and its arguments, and so the new value, come from the
  call, and the card says how many more values the call sets than the one it shows. The setting's name, the value now and what it affects are the agent's words (`describe_change`,
  [agents.md](agents.md#changes-outside-the-code)).
- **No other hook runs in such a turn.** A hook in a repository's `.claude/settings.json`, in a plugin or in your own
  settings could answer Claude Code's question before you do. So a turn with a connection runs cuadrilla's own hooks and
  nobody else's: a hook you rely on, such as one that refuses a command, is off in it. Where that can't be had, because an
  organization manages Claude Code's settings on the computer, the turn doesn't start, and says why.
- **No protection from a repository you don't trust.** Its `.claude/settings.json` can set environment variables for
  Claude Code, and so for the programs it starts, a server's too.
- **Yours alone.** You answer the card in the desktop app, and the access can't be changed by an agent, a skill, a role or
  any file of a repository. A skill that would have it used without asking has a warning in Skills and tools,
  and no effect.
- **Only these calls.** A command in an agent's shell, such as `az` or `curl`, reaches the same service with no card, by the
  profile's permissions.

The settings screen for this comes with #876. Until then you set it through the
[API](#the-api-of-connections), which takes it with the desktop app's secret only.

### Keys

```sh
cuadrilla mcp key docs-db               # asks for the value without showing it, or reads it from a pipe
cuadrilla mcp key docs-db DOCS_DB_URL   # when the server names more than one variable
cuadrilla mcp key docs-db --remove
```

- **Where it is kept.** In the macOS Keychain, in your login keychain under `cuadrilla`, the server's name and the
  variable. On Linux in the Secret Service, when `secret-tool` (libsecret) is installed; without
  it there are no keys, and the variable comes from the environment. The database says that a key is set and
  when, never what it is. Another home (`ORCH_HOME`) has keys of its own.
- **What a key can be.** One line of plain letters, digits and signs, from 8 to about 3,700 characters,
  without `${`. For a header such as `Authorization: Bearer …`, `Bearer` is part of it.
- **Setting it again** replaces it, from the next turn on. Only you set and remove keys: it is refused in
  agents' turns and in a `cuadrilla chat` session, and a service that the desktop app started takes one from the
  app only. A service started without the app can't tell who calls its API, and an agent that hides
  that it is one can run the command: a guard rail, as for `cuadrilla mcp add`. Nothing gives a key back.
- **What a turn does with it.** As the turn starts, cuadrilla reads the keys of the servers it has, and
  writes each one in the turn's private file in place of its `${VAR}`. It isn't in the turn's environment, so a
  command the agent runs doesn't inherit it. A key wins over a variable of the same name.
- **Where it can still be seen.** A key in `--env` is in that server's own environment, and one that you wrote in an
  argument is on its command line. Agents run as you: one that goes looking can read the private file while
  the turn runs, or ask the Keychain as you would. Give a server a key that can do no more than it needs.
- **What is kept of the turn.** The key is replaced by `[redacted]` in the program's raw output, the agent's log, the
  chat's record and the answer, also when the server itself returns it. Not covered: a part of a key, such as the password of a
  database address, and a key that an agent writes in a message to another agent or in a file.
  When a turn's process is killed outright, its private file stays until the next turn with servers, and its
  `stderr.log` isn't cleaned.
- **When it can't be read.** The server is left out of the turn, and its status says why:
  `skipped: no key DOCS_DB_URL for docs-db: the keychain is locked, or refused it`, or `… it is not in the
  keychain any more; set it again`.

The app's own keys (Linear, Deepgram) stay as they are, encrypted by the app: only the app can read those,
and the service must read these without it.

The API, which the desktop app's page (#876) uses:

| endpoint | does |
|---|---|
| `POST /api/mcp/servers/<name>/keys` | `{"variable", "value"}`: sets or replaces a key (owner only); answers with the server's entry |
| `POST /api/mcp/servers/<name>/keys/remove` | `{"variable"}`: removes it (owner only) |

### The variables

A variable without a [key](#keys) comes from the environment. A turn's CLI gets the environment of the process that queued the turn, and a `${VAR}` must be
set there:

- a message sent from the dashboard: the environment of the process that serves it, either
  `cuadrilla web` (the shell it was started from) or the background service
- `cuadrilla spawn`, `cuadrilla send` or `cuadrilla ask` in a shell: that shell's
- what an agent starts or sends, and the notification its turn's end sends its parent: that
  agent's turn's

**The background service keeps only a few variables** of the shell it was installed from:
`PATH`, `LANG`, `LC_*`, `ORCH_*`, `CLAUDE_CONFIG_DIR` and `CODEX_HOME`
([desktop.md](desktop.md#background-service)). A variable such as `DOCS_DB_URL` therefore
does not reach the turns it starts, nor the turns those agents start, and they leave the
server out with the note `DOCS_DB_URL is not set`. Variables named `ORCH_…` are kept, but
they are written into the service's unit file, which other users of the machine can read:
keep secrets out of them. Give the server a [key](#keys) instead.

What works today:

- a server that references no variable, or whose variables all have a key, in every turn
- a server with other variables in turns queued from a dashboard you started with `cuadrilla web`
  in a shell that has them set, or from such a shell with `cuadrilla spawn`, `send` or `ask`
  (and in what those agents start in turn)

### Connections

A **connection** is an MCP server that you connect for a project: a service such as WorkOS, for test or
for production ([ADR 0043](adr/0043-beyond-the-code.md)). The page for it in the desktop app is not built
yet (#876); what it uses is the [API](#the-api-of-connections).

- **Services ready to pick:** WorkOS, Azure, Microsoft Foundry, Vercel, Supabase and Sentry, listed in
  [`services.json`](../services/agentd/src/agentd/services.json) with their address, what they reach and
  how they sign in. Any other server is connected by its address or its command, under the same rules as
  [`cuadrilla mcp add`](#adding-a-server). Microsoft Foundry is listed but can't be connected yet: it
  refuses the sign-in Claude Code offers ([the spike](research/connections.md)). Azure is a program on your
  machine that uses your `az login`.
- **Test or production** is always asked. One service can be connected twice, once for each, and each has
  a sign-in of its own. A server added with `cuadrilla mcp add` counts as production.
- **Who has it:** the leads of that project, from their next turn; not their workers, and not your other
  folders unless you say so. `cuadrilla mcp on` is unchanged: it reaches every agent of its level.
- **Only with the strict loadout:** signing in puts the server in your own Claude Code configuration, so an
  agent whose loadout has `mcp = inherit` gets it from there, as all your servers.
- **Status:** connected, needs sign-in, failed with the reason, off, or not checked yet. cuadrilla asks
  Claude Code, which starts or connects to that one server, without a model. It happens when the page
  opens, for what wasn't checked in the last ten minutes, and on **Check now**; never in the background.
  A turn that starts with the server updates it too. `cuadrilla mcp` shows the same status.
- **Signing in** is for servers at an address. cuadrilla runs `claude mcp login` on a pseudo-terminal: your
  browser opens, and you have five minutes. Claude Code keeps the sign-in; cuadrilla throws away what
  the command prints, and never reads, stores or passes on a token. Claude Code signs in only to
  servers of its own configuration, so cuadrilla first adds the server there, and asks you before it
  does: **your own Claude Code sessions will see it too**. Use the status to see how it went.
- **A program** (stdio) has a sign-in of its own, such as `az login`: run it in a terminal, then check again.
- **A server with a [key](#keys)** has no sign-in: a check uses the key as a turn does, and a wrong one is
  replaced, not signed in to.
- **Disconnecting** removes the server, its keys and every level that names it, and what waits for it in the Inbox.
  If cuadrilla added it to your Claude Code configuration, it signs out and removes it there; one you
  had there before stays as it was. When Claude Code can't, the answer says what to run.

### A sign-in that runs out

When a call fails because the service wants you to sign in again, or a turn starts without a connection
that has worked before:

1. The turn says `WorkOS (test) needs you to sign in again.` and goes on with what doesn't need it.
2. The Inbox gets one item for each agent, with **Sign in** and **Go on without it**.
3. **Sign in** opens your browser. Once the service answers again, the item closes and the agent gets a
   message to go on with what needed it. A sign-in that doesn't work leaves the item there. Signing in
   any other way does the same, once a check or another turn finds the service connected.
4. Until you answer, the chat waits for you, as with any question: its workflow's next step and its
   [done means](automation.md) checks don't start, overnight too. After **Go on without it** the agent
   isn't asked again until the service has worked since.

Only you answer it: [overnight mode](overnight.md) leaves it for you. Only Claude Code's own error for a call
to that server counts, not a text that a tool returns.

### The API of connections

Every one of these needs the owner's secret when the desktop app started the service
([ADR 0028](adr/0028-permissions-per-harness.md)), reading included, and is refused in an agent's turn.

| endpoint | does |
|---|---|
| `GET /api/projects/<name>/connections` | `{project, connections, services}`. A connection: `name`, `service`, `title`, `line`, `environment`, `project`, `transport`, `target`, `reaches`, `state` (`connected`, `needs_sign_in`, `failed`, `off`, `unchecked`, `signing_in`), `why`, `checked_at`, `signs_in` (`browser`, `key` or `program`), `keys` (each `variable`, whether it is `set`, and `set_at`), `sign_in_command`, `in_claude_code`, and [what agents may do](#what-agents-may-do-with-a-server): `access`, `always_asks` (it is for production) and `tools`, those a turn has seen, each `name`, `says`, `mark`, `reads`, `look` (you have yet to look at it) and `said`. A service: `id`, `title`, `line`, `target`, `signs_in`, `sign_in_command`, `unavailable` (why it can't be connected, or null) and `connected` (its environments). Checks nothing. |
| `POST /api/projects/<name>/connections` | Connects `{"service": "workos", "environment": "test"}`, or `url` with `headers`, or `command` with `args` and `env`, with a `title`. `"every_project": true` for the leads of every folder. Returns the connection. |
| `POST …/connections/check` | Reads the statuses that are older than ten minutes; with `"now": true` all, with `"connection": NAME` that one. Returns the list. |
| `POST …/connections/<connection>/sign-in` | Starts the sign-in and returns at once, `signing_in`. Without `"claude_code": true` it is refused while the server isn't in your Claude Code configuration. |
| `POST …/connections/<connection>/cancel` | Stops a sign-in under way. |
| `POST …/connections/<connection>/access` | Sets `access` (`off`, `read`, `ask` or `allow`) for this project's agents, and `environment` for every project. Returns the connection. |
| `POST …/connections/<connection>/tools` | Says which `tools` only look things up: a list of `{name, said, mark}`, `said` as it was listed, and `mark` `read`, `change`, or null to take the server's word. Returns the connection. |
| `POST …/connections/<connection>/disconnect` | `{removed, note}`; `note`: what is left for you to do, or null. |

### Safety in phase 1

- **What it reaches.** cuadrilla writes each server's `reaches` line, shown in the lists and in
  `cuadrilla mcp show`, and adds your own `--reaches` after it. A stdio server runs its command
  on this machine as you, with your files and your network. An HTTP server receives the
  agent's tool calls, and what they carry, with the credentials its headers give.
- **The whole environment.** A stdio server inherits the turn's whole environment, and the
  entry's `env` adds to it (observed once with Claude Code 2.1.322): every variable of the turn
  reaches every stdio server of that turn. A [key](#keys) reaches its own server only.
- **Prompt injection.** Tool results are text the model reads: a ticket, a page or a database
  row can carry instructions aimed at the agent. Turn a server on only where its results can
  be trusted, and prefer read-only servers and accounts.
- **A change waits for you,** in every permission mode:
  [What agents may do with a server](#what-agents-may-do-with-a-server).
- **No escalation.** Adding and removing are yours alone, in your own shell: refused in
  agents' turns and in a `cuadrilla chat` session; turning on follows the capability rules
  ([capabilities.md](capabilities.md#giving-capabilities-from-agents)).
- **A guard rail, not a sandbox.** An agent with a shell can still edit cuadrilla's home or your
  Claude Code configuration, as it can every other setting.

### Limits of phase 1

- Only servers added in cuadrilla. Your own Claude Code servers, plugin servers and claude.ai
  connectors are not listed and cannot be given to agents (phases 2 and 9).
- No tool list or token cost per server (phase 3), and no per-server tool allowlist: an agent
  that has a server gets all its tools (phase 5).
- A server at an address signs in only as Claude Code can: the service must let it register itself.
  Microsoft Foundry doesn't.
- No page for MCP servers yet (#876).
- Codex agents skip every server (phase 8), and so do OpenCode agents
  ([OpenCode](#opencode)).
- The background service passes no variable other than its few on to turns: a server that
  references one needs a [key](#keys) ([The variables](#the-variables)).

## Design of the later phases

**Not built.** The sections below are the design of phases 2 to 9: the commands, options,
pages and endpoints they describe do not exist yet. Phase 1 above was built from parts of
it; where the two differ, [What works today](#what-works-today) describes the code.

## The model

### An MCP server entry

| field | what |
|---|---|
| `name` | the server's name, as Claude Code knows it (`jira`, `docs-db`); its tools are `mcp__<name>__<tool>` |
| `origin` | where the definition comes from: `cuadrilla` (added in cuadrilla), `claude-user`, `claude-local` (one project), `claude-project` (a repository's `.mcp.json`), `plugin`, `connector` (claude.ai) |
| `transport` | `stdio` (a command), `http`, `sse`, `ws`, or `connector` |
| `definition` | stdio: `command`, `args`, `env`; remote: `url`, `headers`. Stored only for `origin = cuadrilla`; the others are read from Claude Code's configuration when a turn starts |
| `reaches` | one line on what it can reach (see [Safety](#safety)) |
| `tools` | the allowlist: the tool names agents get, or none (all tools) |
| `pin` | for `claude-project` only: a hash of the definition's shape when the owner turned it on |

### Each server is a capability

**Decided** ([question 12](#decisions)): every MCP server is a capability named `mcp:<name>`
(`mcp:jira`), in the same registry and with the same levels as `chrome`. A second registry
with the same levels is not recommended.

The existing code makes this cheap. These already work on capability names and need no
copy:

- the level resolution (`capabilities.resolve`)
- the no-escalation rules (`core/grants.py`)
- the settings keys `capabilities` and `role_capabilities`
- the agent column `agents.capabilities` and the per-turn record `run_meta.capabilities`
- the turn's log line `capabilities for this turn: …`
- `cuadrilla capabilities …`, `spawn --capabilities`, and the MCP tools `spawn_agent`,
  `send_message`, `get_agent` and `list_agents`
- the JSON API and the dashboard's inherit / on / off controls

Three things change:

1. **Names.** `capabilities.NAME` also accepts `mcp:` followed by a server name (letters,
   digits, `_`, `-`, at most 64 characters). Older code reads such entries as unreadable,
   so for it they are off.
2. **A dynamic registry.** The static entries (`chrome`, plugins from `ORCH_CAPABILITIES`)
   are joined by entries built from the store and from discovery each time the registry is
   read. Every `REGISTRY` lookup goes through a function that takes the store.
3. **Wiring.** `Wiring` gets a field `mcp_servers` (name → definition) and a field
   `disallowed_tools`. A provider merges every turn's `mcp_servers` with the `orch` server
   into one MCP configuration (see [Wiring](#wiring-per-provider)). One `--mcp-config` flag
   per server would also work in principle, but merging is safer.

Every rule of [capabilities.md](capabilities.md) applies unchanged:

- the levels default → global → project → role → agent
- a role's off is final
- agents can give only what their own turn has
- only the owner or the orchestrator agent turns a server on globally, for a project or for
  a role

### Unsupported providers and servers

- A server that is on but that the agent's provider cannot carry is skipped with a note, as
  for `chrome` (`codex does not support it` until the Codex phase).
- claude.ai connectors and plugin servers are listed with their status, but turning one on
  is refused (`connector servers cannot be given to agents yet`) until phase 9. For
  connectors there is a way, observed once: one connector given alone as a copied entry (see
  [claude.ai connectors](#claudeai-connectors)). For plugin servers no way has been checked
  yet.

## Discovery and status

### What cuadrilla knows about, and from where

| origin | inventory | status |
|---|---|---|
| `cuadrilla` | its own table | probe |
| `claude-user`, `claude-local` | `~/.claude.json` (`mcpServers` at the top level; per project under `projects.<path>.mcpServers`), honouring `CLAUDE_CONFIG_DIR` | `claude mcp list` |
| `claude-project` | `.mcp.json` in the project's main checkout | `claude mcp list` |
| `plugin` | names `plugin:<plugin>:<server>` in `claude mcp list` | `claude mcp list` |
| `connector` | names `claude.ai <Name>` in `claude mcp list`; the entry (`type`, `url`, `id`) only in the MCP status of a session without strict mode | `claude mcp list` |

The file locations and scopes are **[documented]**. cuadrilla reads these files only for the
names, the transport and the field *names*. It keeps no values. Lists and API answers show
definitions redacted, the way `claude mcp get` shows plugin servers: `env` as
`NAME=[REDACTED]`, header values hidden, URLs as origin only.

### Status: `claude mcp list`

**Built for the servers added in cuadrilla (#872), in another way:** Claude Code is started with that one
server and asked with the status control request, which gives the reason of a failure and needs no reading
of printed lines ([Connections](#connections)). What follows is the design for finding your own servers.

What the CLI offers:

- `claude mcp list` and `claude mcp get NAME` have no `--json` option. **[observed]**
- `claude mcp list` prints one line per server with a status, such as `✔ Connected`,
  `! Needs authentication` or `✘ Failed to connect`. A failure in that list does not make
  the command fail. **[documented]**
- Statuses that come from configuration need no connection: `⏸ Pending approval`,
  `⊘ Disabled for this project` and `✘ Blocked by enterprise managed policy`.
  **[documented]**
- Approved servers are health-checked. Listing therefore starts stdio servers and connects
  to remote ones; unapproved `.mcp.json` servers are not started. **[documented]**
- Here it ran in about 10 seconds and exited 0. It listed only claude.ai connectors, about
  half of them connected and half needing authentication. **[observed]**

What cuadrilla does:

- It runs `claude mcp list` with the project's main checkout as the working directory,
  because local and project scope depend on the directory.
- It parses each line as `NAME: TARGET - STATUS` and reads the status by its leading mark.
  A line it cannot parse gives `unknown` for that server; a failed run gives `unknown` for
  all, with the reason.
- It keeps the result in a cache table and stores no failure detail beyond one line.
- It runs on demand: when the MCP page opens and the cache is older than 10 minutes, on
  **Check now**, and with the planned option `--refresh` of `cuadrilla mcp`. Never in a background loop: each run
  connects to every server you have.

States shown:

| state | from |
|---|---|
| `connected` | `✔` |
| `needs auth` | `!` (`Needs authentication`) |
| `failing` | `✘` (with the one-line detail, which Claude Code already redacts) |
| `pending approval` | `⏸`: a `.mcp.json` server not approved in Claude Code |
| `disabled` | `⊘`, or blocked by policy |
| `not configured` | a remote server with an empty URL |
| `unknown` | not checked yet, or the output could not be read |

### Tools and token cost: the probe

cuadrilla measures one server with a *probe*. The probe starts `claude -p` with
`--input-format stream-json --output-format stream-json`, in an empty temporary directory,
with the agent loadout's flags. It passes `--strict-mcp-config` and an MCP configuration
holding only that server, and sends no user message. cuadrilla already uses the same protocol
for the model list (`initialize`, **[observed]**, no model request). The probe sends three
control requests, then closes stdin:

1. `initialize`
2. MCP status: the SDK's `mcpServerStatus()`, which returns `name`, `status`
   (`connected`, `failed`, `needs-auth`, `pending`, `disabled`), `error` and `tools`
   (name, description and the read-only / destructive / open-world hints). **[documented]**
   for the SDK.
3. Context usage: the SDK's `getContextUsage()`, which returns `mcpTools` with `tokens` and
   `isLoaded` per tool, plus a deferred-tools category. Claude Code computes it with
   token-counting API requests, which are not in the message stream and not billed on the
   Anthropic API. **[documented]** for the SDK.

The CLI docs list neither request. Request 2 was observed with Claude Code 2.1.322, once,
with no user message and no model request **[observed]**:

- The request is `{"type": "control_request", "request_id": "…", "request": {"subtype":
  "mcp_status"}}` on stdin, after `initialize`.
- The answer is a `control_response` whose `response.mcpServers` holds one entry per server,
  with the keys `name`, `status`, `scope`, `source`, `transport`, `config`,
  `sessionProxied`, and for a connected server `serverInfo` and `tools`. A tool had the keys
  `name` and `annotations`, and no description.
- A server still connecting is `pending`; asking again a few seconds later gives its final
  status.
- Without a user message no `system`/`init` event arrives, so the probe relies on the
  control requests, not on the init event.

The wire name of request 3 is **[unverified]**: the SDK's source sends it as
`get_context_usage`, and it was not tried.

What the probe gives per server:

- the tool count and each tool's read-only or destructive hint (for the allowlist editor)
- a measured token cost, *listed* (`isLoaded`) and *deferred*

The cache keys on the definition's hash and the CLI version. A probe starts the server, so
it runs only on demand (**Measure**) and after a server is added. It never runs for a
`claude-project` server that is not approved.

**Fallback.** If the probe fails, the page shows the tool count from the last status and
`~N tokens (estimate)`. The estimate counts the characters of the tool names and
descriptions divided by 4, and is labelled as an estimate: schemas are not in the status, so
it is low. cuadrilla does not write an MCP client of its own. It could not reach an OAuth
server without handling the token, which cuadrilla must never do.

## Wiring per provider

### Claude

A turn with `mcp:docs-db` (stdio, from cuadrilla) and `mcp:jira` (remote, from your user
scope, limited to three tools):

    claude -p … --tools Bash,Read,Edit,Write,Glob,Grep,ToolSearch \
      --strict-mcp-config \
      --mcp-config <runtime dir>/mcp-<run>.json \
      --allowedTools mcp__orch \
      --disallowedTools mcp__jira__create_issue,mcp__jira__delete_issue,…

The file, mode `0600`, outside the logs, removed when the turn ends:

    {"mcpServers": {
      "orch":    {"command": "…", "args": ["-m", "agentd.mcp_server"], "env": {…},
                  "alwaysLoad": true},
      "docs-db": {"command": "docs-db-mcp", "args": ["--read-only"],
                  "env": {"DOCS_DB_URL": "${DOCS_DB_URL}"}},
      "jira":    {"type": "http", "url": "https://jira.example.com/mcp"}
    }}

**Strict mode stays.**

- `--strict-mcp-config` skips the servers of `.mcp.json`, `~/.claude.json` and plugins, and
  loads only `--mcp-config`. **[documented]**
- Without it, a `-p` run loads a repository's `.mcp.json` servers without asking.
  **[documented]**
- Without it, a repository's server takes precedence over your user-scope server of the same
  name. **[documented]**
- Allow and deny lists cannot fix this: their `serverName` entries are not a security
  control, by the docs' own account.

So every chosen server is copied into the turn's configuration.

**A file, not the command line.** A definition copied from your configuration can hold
literal secrets: `claude mcp add -e KEY=value` stores the value in `~/.claude.json`. A
command line is visible to every process on the machine, so the configuration goes into a
private file. cuadrilla does not store it, log it or show it. Configurations with the `orch`
server only stay inline, as today.

### claude.ai connectors

Observed once with Claude Code 2.1.322, through the control requests of the probe, with no
user message and no model request, in a headless session with the agents' flags
(`--setting-sources project,local`) **[observed]**:

- Without `--strict-mcp-config`, every claude.ai connector of the account is in the MCP
  status, with `scope` `claudeai`, `config.type` `claudeai-proxy` and the config keys
  `type`, `url` and `id`. Connected ones list their tools; the others are `needs-auth`.
- With `--strict-mcp-config`, and no `--mcp-config` or one with other servers only, no
  connector is present. Strict mode keeps connectors out of agents' turns, as wired today.
- With `--strict-mcp-config` and an `--mcp-config` holding one entry, a connected
  connector's `claudeai-proxy` entry copied as reported and under its reported name
  (`claude.ai <Name>`), that connector is the only server: `connected`, with `scope`
  `dynamic` and all its tools listed. None of its tools was called.

Neither behaviour is in the docs. They describe `--strict-mcp-config` only for configured
servers, and they name `ENABLE_CLAUDEAI_MCP_SERVERS=false` and the setting
`disableClaudeAiConnectors` as the switches that stop Claude Code from fetching connectors
(**[documented]**, not tested). Phase 9 therefore checks the behaviour again for each new
Claude Code version.

The entry is read from the MCP status of a session without strict mode, which also starts
your user-scope servers (as `claude mcp list` does). Its `url` and `id` are account data and
are handled like a definition from `~/.claude.json`: copied into the turn's private file,
never logged or shown.

The key need not be the reported name. Observed once with Claude Code 2.1.322, without a
model turn: the same entry under a key with no spaces or dots (`docs`) connects too, with
the same tools **[observed]**. cuadrilla's own name can therefore be the key.

That session most likely wrote to `~/.claude.json`: the file changed within a second of its
start, by a size that fits one new entry in a list of connector names. Other sessions also
write the file, so this is inferred from timing, not proven **[observed]**. A connector under
a new key may therefore leave a trace in your Claude Code configuration.

A call through such an entry works. Observed once with Claude Code 2.1.322, in one headless
model turn **[observed]**:

- The flags were `--strict-mcp-config`, one `claudeai-proxy` entry under the key `docs`,
  `--tools ToolSearch`, `--permission-mode default`, and `--allowedTools` naming one
  read-only tool of the connector.
- The turn's `system`/`init` event listed the connector as `connected`, and its tools as
  `mcp__docs__<tool>`: the key, then the connector's own tool names.
- The allowed tool was called once, without an error, and returned text. No other MCP tool
  was called, and no permission was denied.

**Same name and URL.** Claude Code stores OAuth sign-ins per server.
cuadrilla keeps the server's name and its `type`, `url` and `headers` exactly as configured,
so that the copy finds the stored sign-in. The name, the URL and the headers are all part of the
key: with another one of any of them the turn reports `needs-auth` (Claude Code 2.1.358,
[the spike](research/connections.md)). **[observed]**

**Tool search.** With a restricted `--tools` list and no `ToolSearch` in it, Claude Code
loads every MCP tool's schema into every request. The docs say so: leave it out of
`--tools`, "MCP tools load upfront instead". **[documented]**

The prompt tokens of a turn's first request, in real headless turns with `--model sonnet`,
one measurement each **[observed]**:

| agent | prompt tokens |
|---|---|
| worker without a capability | 8,457 |
| worker with `chrome`, its 20 tools listed upfront (as today) | 20,015 (about +11,600) |
| worker with `chrome` and `ToolSearch` in `--tools` | 11,311 (about +2,900) |
| lead (16 `orch` tools), as wired today | 14,121 |
| lead with `ToolSearch` (the `orch` tools deferred too) | 9,855 |
| lead with `chrome` and `ToolSearch` | 12,054 |
| lead with `chrome`, `ToolSearch` and `"alwaysLoad": true` on the `orch` server | 16,939 |

What else these turns showed **[observed]**:

- Deferral works in headless stream-json turns when `ToolSearch` is in `--tools`. Deferred
  tools were found and called without errors, with one extra request before a tool's first
  use.
- The stream's `system`/`init` event lists the MCP tools whether they are deferred or not.
  Only the token count shows the difference.
- `ENABLE_TOOL_SEARCH` is not needed. Unset, tools are already deferred; `true` cannot
  replace the `--tools` entry; `false` removes `ToolSearch` even when `--tools` names it;
  `auto` loads tools upfront below the documented 10% threshold.
- `alwaysLoad: true` on one server keeps its tools upfront while the other servers' tools
  stay deferred. `alwaysLoad` is accepted on every server type. **[documented]**

The changes, built separately as [phase 0](#phases):

- A turn where a capability that brings MCP tools is on (`chrome`, or any MCP-server
  capability) adds `ToolSearch` to a restricted `--tools` list.
- The `orch` server gets `alwaysLoad: true` on such a turn, so a lead's own tools stay
  upfront and need no search step.
- The loadout key `tool_search` chooses: `auto` (the default) does the above, `always` adds
  `ToolSearch` on every turn with MCP tools and defers the `orch` tools too, and `never`
  adds it on no turn.

**Allowlists.**

- `--disallowedTools` with a bare tool name removes that tool from the model's context.
  **[documented]** It does so for the `chrome` tools. **[observed]**
- Allow rules take an `mcp__<server>__…` prefix and globs after it; deny rules accept full
  globs. **[documented]**
- Nothing in a `--mcp-config` entry restricts a server's tools. **[documented]**: the only
  per-tool policy is for in-process SDK servers.

An allowlist therefore becomes a deny list: every tool of the last probe that is not on the
allowlist. A tool the server adds after the last probe would get through. Two guards:

- the turn records the tools the CLI reported, and the page flags tools it has not seen
  before
- an optional `PreToolUse` hook refuses any `mcp__<server>__…` call that is not allowed. It
  uses the hook mechanism the memory guard already has, with its canary. When hooks are off,
  the server is skipped, so the allowlist fails closed.

**Permissions.** (For a connection, its access decides instead:
[ADR 0043](adr/0043-beyond-the-code.md#who-allows-it).) An allowlisted tool is *available*, not *approved*. As for `chrome`, nothing
is added to `--allowedTools`. In `auto` mode (cuadrilla's default), an MCP call that no rule
matches goes to the classifier. **[documented]** In a `-p` run without a mode it is denied.
**[documented]** Tools a server marks as needing user interaction, and connector tools your
organization set to `ask`, are always denied in `-p`. **[documented]**

**When a server fails.**

- With `--mcp-config` and `-p`, Claude Code waits for pending servers up to `MCP_TIMEOUT`
  (30 s by default). **[documented]**
- If a server still fails, the run goes on without its tools. **[documented]**
- With tool search, the model is told which server failed, or that it needs sign-in.
  **[documented]**

A failing server can therefore delay a turn by up to 30 s, but it does not fail the turn.
The runner reads the `mcp_servers` statuses of the stream's `system`/`init` line and records
them with the turn. An agent's line then shows, for example,
`jira: on · needs auth at the last turn`.

### Codex

What Codex offers:

- `[mcp_servers.<name>]` with `command`, `args`, `env`, `env_vars`, `cwd`, `url`,
  `bearer_token_env_var`, `env_http_headers`, `enabled_tools`, `disabled_tools`,
  `default_tools_approval_mode`, `required` and the timeouts. **[documented]**
- `-c mcp_servers.<name>.…` overrides work under `--ignore-user-config`. **[observed]**:
  cuadrilla's `orch` server is wired this way today.
- `codex mcp list --json` gives machine-readable output. **[documented]**
- `codex mcp login NAME` signs in to an HTTP server. **[documented]**

`enabled_tools` is a real allowlist, so Codex needs no deny list.

A token from `codex mcp login` is found for a server defined only through `-c`, under
`--ignore-user-config`, if its name and URL are the same (Codex 0.180.0, with sign-ins kept in a file
and no tool called; [the spike](research/connections.md)). **[observed]**

What is open:

- `codex exec` rejects MCP calls that need approval without a reviewer. cuadrilla's code says
  so in a comment and sets `approve` for the `orch` server for that reason. A user server
  would therefore run either with no approval gate (`approve`) or not at all.
- Whether it is found too when Codex keeps its sign-ins in the Keychain. **[unverified]**

Codex is therefore a later phase. Until then a Codex agent skips MCP-server capabilities
with a note.

### OpenCode

What is built:

- A lead's `orch` MCP server is a local server in the turn's `OPENCODE_CONFIG_CONTENT`:
  `mcp.servers.orch` with `type: "local"`, the command as one array, its `environment`,
  `cwd`, `codemode: true` and `timeout.execution` of an hour (in milliseconds). opencode
  accepts it without warnings and starts the server with the `{env:NAME}` values of its
  `environment` resolved. **[observed]** A call as long as the hour was not tried.
- The content loads after a project's `opencode.json`: a project's `orch` server is
  replaced whole by cuadrilla's, so an extra `environment` variable of the project's does not
  reach it. **[observed]**
- A policy and the permission `orch_*` allow the server; with `mcp = strict` an `mcp.use`
  policy refuses every other server, and a project's extra server is not started.
  **[observed]**
- The model calls the server's tools through opencode's Code Mode
  (`await tools.orch.list_agents()`); the agent's log names the tools each call made.
  **[observed]**
- The translation of an added server is built and tested, but not used yet: `command` and
  `args` become one `command` array, `env` becomes `environment`, and a `url` gives
  `type: "remote"` with its `headers`. `${NAME}` becomes opencode's `{env:NAME}`, and
  `${NAME:-default}` becomes `{env:NAME}` when the turn's environment has the variable, else
  the default as written. When the user's global opencode config is moved away for the turn,
  a local server gets the user's own `XDG_CONFIG_HOME` in its `environment`.

What is open: an added server would run without an approval gate, as with Codex, so OpenCode
waits for the same decision. Before added servers are carried, a literal value of a server's
`env` or `headers` must also stay out of `OPENCODE_CONFIG_CONTENT`, which every agent
command inherits: today only a value the CLI's own environment holds becomes `{env:NAME}`. Until then an OpenCode agent skips MCP-server capabilities with
a note.

## The MCP page, the command and the API

### The dashboard page (planned)

A new page at `#/mcp`, opened from a new button in the side bar's header. It has a project
picker (*All projects* / a project), because local scope, `.mcp.json` and the project level
depend on it. Its parts:

- **Header.** When the status was last checked, **Check now**, **Add server**.
- **Groups.** cuadrilla, Claude Code (user), this project (local and `.mcp.json`), plugins,
  claude.ai connectors.
- **One row per server.**
  - name, origin and transport
  - status chip: `connected`, `needs auth` with a **Sign in** button, `failing` with its
    detail, `pending approval`, `unknown`
  - tools: `12`, or `8 of 12` with an allowlist
  - cost: `~9.8k tokens listed · ~0.3k deferred`, with *estimate* when it is not measured
  - **Measure**
  - the inherit / on / off controls for the global level and, with a project picked, the
    project level, reusing `capabilityRow`
  - a count of roles and agents with their own setting
- **An expanded row.**
  - what it reaches
  - the redacted definition
  - per-role controls (the same rows as the Capabilities box)
  - the agents that have it on
  - the allowlist editor: the tools with checkboxes, their read-only or destructive hints,
    and presets *all* and *read-only only*; tools new since the last check are flagged
- **Plugin servers and connectors.** The level controls are disabled, with the reason.

**Long-lived agents.** Before a change that affects the orchestrator or a lead with a
conversation, the page warns:

> Applies from Maestro's and lead-1c2d's next turn; a running turn keeps its servers. It
> changes their tool list, which may start a fresh prompt cache: the next turn re-reads
> the whole conversation (about 180k tokens for lead-1c2d) at full price.

The background for this warning:

- With deferred tools, Claude Code keeps the tool list from the conversation's first
  request for the whole conversation, so servers coming or going keep the cache.
  **[documented]**
- Without deferral, adding or removing a server's tools invalidates the cache.
  **[documented]**
- Adding `ToolSearch` to an agent that had none changes the tool list once.
- Whether "the whole conversation" holds across cuadrilla's one-process-per-turn `--resume`
  is **[unverified]**, so the warning says *may*.

The text comes from the same place as the model and effort cache hints (`core/setup.py`).

The agent's setup panel keeps one line per capability; MCP servers show under a heading
*MCP servers*. The new-agent dialog lists them with the other capabilities. The agent list's
badges show them.

### The command

**Decided** ([question 12](#decisions)): a group `cuadrilla mcp`, whose `on`, `off` and
`inherit` are the capability commands for `mcp:<name>`. Phase 1 built the list, `show`,
`on`, `off`, `inherit`, `add` and `remove`, and M14 `login` and the status check
([What works today](#what-works-today)); the lines marked *planned* do not exist yet.

    cuadrilla mcp [--project P] [--json]                # built: the list with levels, status
    cuadrilla mcp show NAME [--project P] [--json]     # built: definition (as shown), levels
    cuadrilla mcp on|off|inherit NAME [--project P] [--role R] [--agent A]   # built
    cuadrilla mcp add NAME --command CMD [--arg A]… [--env NAME='${VAR}']… [--reaches TEXT]   # built
    cuadrilla mcp add NAME --url URL [--header 'Name: ${VAR}']… [--reaches TEXT]             # built
    cuadrilla mcp remove NAME                          # built: cuadrilla's own servers only
    cuadrilla mcp --refresh                            # built (M14): check the status now
    cuadrilla mcp tools NAME [--only a,b | --all]      # planned (phase 5): the allowlist
    cuadrilla mcp measure NAME [--project P]           # planned (phase 3): the probe
    cuadrilla mcp login NAME [--also-claude-code]      # built (M14): claude mcp login

`cuadrilla mcp on jira --role tester` is the same as
`cuadrilla capabilities on mcp:jira --role tester`. `cuadrilla capabilities` lists MCP servers
in a section of their own, and `spawn --capabilities mcp:jira` works.

The list as planned once phases 2 to 5 add origins, statuses, tools and cost:

    $ cuadrilla mcp --project my-app
      NAME     ORIGIN       TRANSPORT  STATUS      TOOLS   COST (listed / deferred)  GLOBAL   PROJECT
      docs-db  cuadrilla     stdio      connected   6       ~3.1k / ~0.1k             off      on
      jira     claude-user  http       needs auth  8 of 12 ~6.0k / ~0.2k (estimate)  inherit  inherit
    role reviewer: mcp:docs-db off (final)
    not available to agents yet: 3 claude.ai connectors, 1 plugin server

### The JSON API (planned)

None of these endpoints exists yet (phase 4). M14 built [those of connections](#the-api-of-connections), which
add, remove, check and sign in, and those for [keys](#keys).

| endpoint | does |
|---|---|
| `GET /api/mcp?project=&refresh=` | the list as `cuadrilla mcp --json` |
| `GET /api/mcp/servers/<name>?project=` | one server with its tools |
| `POST /api/mcp/servers` | add (owner only) |
| `POST /api/mcp/servers/<name>/remove` | remove (owner only) |
| `POST /api/mcp/servers/<name>/tools` | set the allowlist (owner only) |
| `POST /api/mcp/servers/<name>/measure` | run the probe |
| `POST /api/mcp/servers/<name>/login` | start the sign-in (owner only) |
| `POST /api/mcp/refresh` | run the status check |

Levels go through the existing `POST /api/capabilities` and
`POST /api/agents/<id>/capabilities` with the name `mcp:<name>`. `/api/state` keeps
`capabilities` and gains nothing heavy: the MCP page fetches its own data.

### What agents see

`get_agent`'s `capabilities.items` gets one entry per server, with (built in phase 1, with
`tools` always `null` until allowlists):

- `kind: "mcp"`
- `origin`
- `tools`: allowed of total, or `null`
- `last_status`: as the last turn reported it

`list_agents` lists the names that are on, as today. Agents get no MCP tools to add, remove,
restrict or sign in to servers.

## Adding and signing in

### Where added servers live

**Decided** ([question 2](#decisions)): in cuadrilla's database (table `mcp_servers`), seen
only by cuadrilla's agents. cuadrilla does not change `~/.claude.json` unless you ask for
exactly that.

| | cuadrilla's table | `claude mcp add` (user or local scope) |
|---|---|---|
| who sees it | cuadrilla's agents | also your own Claude Code sessions |
| removal | `cuadrilla mcp remove` | `claude mcp remove` |
| OAuth sign-in | not possible: `claude mcp login` knows only servers in Claude Code's own configuration **[documented]** | `claude mcp login NAME` |
| secrets | values refused; `${VAR}` references only | whatever was typed, stored in plain text |
| backup | with the database ([state.md](state.md)) | not cuadrilla's |

Rules for added servers:

- `env` and header values must be `${VAR}` references. A literal value is refused:
  `put the value in an environment variable of the service and write ${VAR}`. cuadrilla is
  not a secret store.
- The variable must reach the process that runs the turns. For the background service, that
  is the environment it was installed with ([desktop.md](desktop.md#background-service)).
- `--mcp-config` expands variables, observed once with Claude Code 2.1.322, for a
  configuration file and without a model turn **[observed]**:
  - `${VAR}` and `${VAR:-default}` in a stdio entry's `command`, `args` and `env` values;
  - `${VAR}` in a remote entry's `url` and header values.

  Not checked: a variable that is not set and has no default, and inline JSON instead of a
  file.
- A stdio server inherits the CLI's whole environment, and an entry's `env` adds to it; it
  does not replace it **[observed]**, in the same check. Every variable of the turn reaches
  every stdio server of that turn.
- Phase 1 therefore writes `${VAR}` references into the private file unexpanded and lets
  Claude Code expand them from the turn's environment. The file then holds no secret value.
  As unset variables are not checked, before the turn the runner checks that every
  referenced variable is set, and skips the server with a note (`DOCS_DB_URL is not set`)
  if not. Built in phase 1, where a default (`${VAR:-default}`) is refused altogether.
- Arguments are stored as given, and Claude Code expands `${VAR}` in them too. The form
  warns against putting secrets in them.
- Names must not collide with the `orch` server, with Claude Code's reserved names
  (`claude-in-chrome`, `computer-use`, `workspace`, …) or with a server discovered in your
  configuration.

**OAuth servers.** A remote server that signs in with OAuth must be in Claude Code's own
configuration. Built (M14) where you sign in, not where you add: the API's `claude_code` and the option
`--also-claude-code` of `cuadrilla mcp login` say exactly that:

> Your own Claude Code sessions will see this server too.

Only with it does cuadrilla run
`claude mcp add-json --scope user NAME -`, with the definition on its input, and Claude Code writes its
file. The server stays one of cuadrilla's, which takes it out there when you remove it.

### Signing in

Built (M14, [Connections](#connections)), but for the page. Claude Code runs OAuth itself:

- `/mcp` in an interactive session, or `claude mcp login NAME` in a shell. **[documented]**
- `claude mcp login` works for HTTP, SSE and claude.ai connector servers. **[documented]**
- A `-p` run cannot sign in: sign in first, then the run uses the stored token.
  **[documented]**
- Tokens are kept in the macOS Keychain, or in `~/.claude/.credentials.json`.
  **[documented]**

**Sign in**, step by step:

1. You click **Sign in** on a server with status `needs auth`. The page says that your
   browser will open.
2. cuadrilla runs `claude mcp login NAME` on a pseudo-terminal, with a 5-minute limit. For a
   local-scope server it runs in the project's checkout.
3. Claude Code opens your browser at the server's sign-in page. You sign in, and the browser
   is sent back to Claude Code's local callback.
4. Claude Code stores the token. cuadrilla keeps only the exit code, never the output (it
   holds the sign-in URL), and never reads, stores or passes on a token.
5. cuadrilla checks the status again. The row shows `connected`, or the failure with the
   fallback below.

The fallback: if the browser cannot reach the callback, `claude mcp login` asks for the
redirect URL to be pasted, which needs a terminal. The page then shows the command to copy:
`claude mcp login jira`. Without a terminal the command refuses at once. On a pseudo-terminal it
finishes by itself when the redirect succeeds (Claude Code 2.1.358,
[the spike](research/connections.md)). **[observed]**

An exact copy of the definition in a turn's configuration finds the token. Under another name, or
with another URL or header, it does not (Claude Code 2.1.358). **[observed]**

## Safety

**Reaches.** Every server's `reaches` line is shown wherever it can be turned on:

- `stdio`: runs `<command>` on this machine as you, with your files, your network and the
  environment it is given.
- remote: sends the agent's tool calls, and what they carry, to `<origin>`, with the
  credentials configured for it; the service acts as the account you signed in with.
- an added server: your own line is shown as well.

**Prompt injection.** Tool results are text the model reads. A ticket, a page or a database
row can carry instructions aimed at the agent. The `auto` classifier sees tool calls but not
tool results. A server-side check scans incoming results. **[documented]** Neither is a
guarantee.

**Repositories grant nothing.**

- cuadrilla never reads a server from an agent's worktree.
- A `.mcp.json` server is listed from the project's main checkout, and is off until the
  owner turns it on.
- The owner's on pins the definition's shape: its command, args, URL, and env and header
  names, not their values. When a pulled change alters it, turns skip the server with
  `the definition changed since it was turned on: review it in the MCP page`.
- Strict mode stays, so a repository's `.mcp.json` never loads by itself.

**No escalation.** The rules of [capabilities.md](capabilities.md#giving-capabilities-from-agents)
apply to every `mcp:` name. Adding, removing, allowlists and sign-in are the owner's alone:
not even the orchestrator agent may do them, since they change what code runs and with whose
credentials.

**Who allows a call.** The connection's access: reads run, and a change waits for your card, in every mode
([What agents may do with a server](#what-agents-may-do-with-a-server)).

**A guard rail, not a sandbox.** An agent with a shell can still edit `~/.claude.json` or
cuadrilla's home, as it can every other setting.

**Cost.** A server adds context to every turn of every agent that has it: little when its
tools are deferred, a lot when they are listed.

## Storage

All of it is additive.

- **Settings.** No new keys. The `capabilities` and `role_capabilities` objects take
  `mcp:<name>` entries. Older code ignores them, so for it they are off. Older code that
  writes a scope's settings drops them, because it keeps only the entries it can read. A
  downgrade therefore loses MCP levels, and nothing else.
- **`agents.capabilities`.** The same.
- **`run_meta.capabilities`.** The JSON record gains a key `mcp`, for example
  `{"jira": "needs-auth"}`. Older code ignores it.
- **New table `mcp_servers`** (built in phase 1; `tools` and `pin` stay empty until phases 5
  and 2).
  - `name` (primary key), `origin`, `transport`
  - `definition` (JSON; cuadrilla's own servers only; never with values)
  - `reaches`
  - `tools` (JSON allowlist, or null)
  - `pin` (shape hash, or null)
  - `created_at`, `updated_at`

  Rows for discovered servers carry only the allowlist and pin.
- **New table `connections`** (built in M14): `name` (the server's), `service`, `title`, `environment`,
  `project`, `in_claude` (whether cuadrilla added it to your Claude Code configuration), `status`, `why`
  (one line), `checked_at`, `worked_at` (when it was last seen connected). It took the place of the status in `mcp_checks`.
- **New table `mcp_checks`** (phase 3).
  - `name`
  - `tools` (JSON: name, hints, tokens listed and deferred)
  - `definition_hash`, `cli_version`

  It is a cache that can be deleted.
- The tables are created with `CREATE TABLE IF NOT EXISTS`. Existing databases open
  without a manual step. `tests/test_store.py` covers an old database and the new code, and
  an old code path against a new database.
- **Outside cuadrilla.** `~/.claude.json` is changed only by Claude Code, and only through
  `--also-claude-code` or the API's `claude_code`, and when what they added is removed.

## Phases

Sizes are for one worker each, tests and docs included: **S** about half a day, **M** about
a day, **L** about two days. Every phase ships alone.

| # | phase | depends on | size |
|---|---|---|---|
| 0 | `ToolSearch` and an upfront `orch` server (a separate change, built) | nothing | S, 1 task |
| 1 | cuadrilla's own servers as capabilities, Claude wiring, command (built) | 0 | 3 × M |
| 2 | Discovering your servers and their status | 1 | 2 × M |
| 3 | The probe: tools and token cost | 2 | M, possibly + S |
| 4 | The dashboard's MCP page | 1–3 | L + M |
| 5 | Allowlists | 3 | M + S |
| 6 | Adding from the page | 4 | M |
| 7 | Signing in | 2, 4 | M |
| 8 | Codex | 1, 5 | M + S |
| 9 | claude.ai connectors and plugin servers | 2, 3; plugin servers: owner's verifications | connectors: M (estimate); plugin servers: not estimated |

Phases 0 to 8 come to about 15 to 18 worker-days.

**0. Tool search for agents with MCP tools**

This phase is built as a separate, small change, ahead of the rest of this design.

- Scope: a loadout key `tool_search`:
  - `auto`, the default: on a turn where a capability that brings MCP tools is on, a
    restricted tool list gets `ToolSearch`, and the `orch` server gets `alwaysLoad: true`.
    `chrome` brings MCP tools, and so does every MCP-server capability.
  - `always`: `ToolSearch` is added on every turn with MCP tools, and the `orch` tools are
    deferred too.
  - `never`: `ToolSearch` is not added.
- Files: `loadout.py`, `providers/claude.py`, `tests/test_loadout.py`,
  `tests/test_providers.py`, `docs/configuration.md`, `docs/capabilities.md`,
  `CHANGELOG.md`.
- Risky: the cost of a turn and the cache when an existing agent first gets `ToolSearch`
  (real turns).

**1. cuadrilla's own servers as capabilities, Claude wiring, command**

Built: see [What works today](#what-works-today).

- Scope: the `mcp:` names; the dynamic registry; `Wiring.mcp_servers`; the merged private
  configuration file; the `mcp_servers` table; the init statuses recorded with each turn;
  `cuadrilla mcp` (the list) and `cuadrilla mcp show|on|off|inherit|add|remove` (stdio and
  HTTP, `${VAR}` only);
  `get_agent`.
- Files:
  - new: `src/agentd/mcp.py` (entries, validation, redaction), `core/mcp.py`
  - changed: `capabilities.py`, `core/grants.py`, `store.py`, `service.py`,
    `providers/base.py`, `providers/claude.py`, `models.py` (init statuses), `runner.py`,
    `config.py` (runtime file), `cli.py`, `mcp_server.py`
  - tests: `test_mcp.py`, `test_capabilities.py`, `test_store.py`, `test_providers.py`,
    `test_runner.py`, using fake CLIs on `PATH`
  - docs: this page, `capabilities.md`, `configuration.md`, `usage.md`, `agents.md`,
    `CHANGELOG.md`
- Tasks: (a) domain, store and registry; (b) wiring and the runner; (c) command and docs.
- Wiring: `${VAR}` references stay unexpanded in the private file, for Claude Code to expand
  (see [Where added servers live](#where-added-servers-live)). A stdio server inherits the
  turn's environment (observed once), so it should carry the `ORCH_TURN` mark, and the
  runner's cleanup by that mark should reach it; the cleanup itself is not tested.
- Risky: a variable that is not set and has no default **[unverified]**; every variable of
  the turn's environment reaches every stdio server.

**2. Discovering your servers and their status**

- Scope: read user, local and project scope (names and shapes only); parse
  `claude mcp list`; the `mcp_checks` cache; `--refresh`; wire discovered stdio and remote
  servers through the private file; the pin for `.mcp.json`.
- Files: `providers/claude.py` (or a new `providers/claude_mcp.py` for the readers and the
  parser), `core/mcp.py`, `store.py`, `cli.py`, tests with a fake `claude mcp list`, docs.
- Risky: the list's text format can change between Claude Code versions (keep the parser
  lenient; `unknown` is the fallback); `claude mcp list` connects to everything you have.

**3. The probe: tools and token cost**

- Scope: the control-protocol probe; listed and deferred tokens; the chars/4 fallback;
  `cuadrilla mcp measure`.
- Files: `providers/claude.py`, `core/mcp.py`, `store.py`, `cli.py`, tests with a fake CLI
  that answers the control requests, docs.
- Risky: the control requests' wire names and answers are **[unverified]**; the probe makes
  token-counting API requests.

**4. The dashboard's MCP page**

- Scope: the page, the per-level controls (reusing the capability rows), the measure and
  check-now actions, the long-lived-agent warning, the agent setup's *MCP servers* heading,
  and the HTTP endpoints.
- Files: `web/app.py`, `web/static/app.js`, `web/index.html`, `web/static/app.css`, tests
  of the web API, the node tests of `app.js`, `docs/usage.md`.
- Risky: `app.js` is large and its polls must not reset a focused control (the capability
  work already solved this; reuse it).

**5. Allowlists**

- Scope: `cuadrilla mcp tools`, the editor, deny lists built from the last probe, the
  new-tool flag, and the optional fail-closed hook guard.
- Files: `mcp.py`, `providers/claude.py`, `memory_guard.py` (or a sibling guard),
  `runner.py`, web, tests, docs.
- Risky: a tool the server adds between probes; hooks turned off.

**6. Adding from the page**

- Scope: the add form (stdio or URL, `${VAR}` fields, reaches, *Also add to Claude Code*);
  `claude mcp add-json --scope user` only with that checkbox.
- Files: web, `core/mcp.py`, `providers/claude.py`, tests with a fake `claude`, docs.
- Risky: writing your Claude Code configuration; it must be the checkbox and nothing else.

**7. Signing in**

- Scope: **Sign in** and `cuadrilla mcp login`: run `claude mcp login`, wait, check again;
  the copy-the-command fallback.
- Files: `core/mcp.py`, `providers/claude.py`, web, `cli.py`, tests with a fake `claude`
  (no browser), docs.
- Risky: it needs a pseudo-terminal **[observed]**; it opens your browser, but only on your
  click.

**8. Codex**

- Scope: `-c mcp_servers.<name>.*` wiring with `enabled_tools`; discovery through
  `codex mcp list --json` when `codex_user_config` is on; `codex mcp login`.
- Files: `providers/codex.py`, `core/mcp.py`, tests, `docs/providers.md`.
- Risky: no approval gate in `exec`; whether a token kept in the Keychain is found
  **[unverified]**.

**9. claude.ai connectors and plugin servers**

The connector part is a proposal made after the checks, not decided yet
([question 8](#decisions)).

- Scope, connectors: read each connector's `claudeai-proxy` entry from the MCP status of a
  session without strict mode; turning one on copies the entry, under its reported name,
  into the turn's private file (see [claude.ai connectors](#claudeai-connectors)), keyed by
  its `cuadrilla mcp` name, which works as a key; a check that strict mode still keeps
  connectors out and that a single entry still connects, per Claude Code version.
- Scope, plugin servers: only if a verification shows a way: `${CLAUDE_PLUGIN_ROOT}`
  resolved by cuadrilla.
- Size: connectors M, an estimate; plugin servers not estimated.
- Risky: both connector behaviours are observed, not documented, and may change with a
  Claude Code version.

## What M14 builds

M14 ([build plan](build-plan.md#m14-beyond-the-code)) makes an added server a **connection**: a service
of a project, for test or production, with an access level that says what agents may do in it
([ADR 0043](adr/0043-beyond-the-code.md)). It takes this from the phases:

| # | phase | in M14 | left for later |
|---|---|---|---|
| 2 | Discovering your servers and their status | the status of connections, when the page opens and on **Check now** (#872) | finding the servers of your own Claude Code configuration and of a repository's `.mcp.json`, and the pin |
| 3 | The probe | each connection's list of tools, with what the server says of them (#874, #876) | token cost and `cuadrilla mcp measure` |
| 4 | The dashboard's MCP page | the endpoints (#872), and the page as **Settings › Connections** in the desktop app (#876) | a page in the browser dashboard |
| 5 | Allowlists | nothing as designed: the access level and a mark per tool, read or change, do that work (#874) | choosing single tools, and `cuadrilla mcp tools` |
| 6 | Adding from the page | picking a service or pasting its address, and typing its key (#872, #873, #876) | a form for local commands with their arguments and variables; `cuadrilla mcp add` does that |
| 7 | Signing in | all of it, as the spike finds it works (#868, #872) | |
| 8 | Codex | with the same access and card, or read only (#886). Decision 13 holds until the owner changes it there | |
| 9 | claude.ai connectors and plugin servers | nothing | all of it |

In none of the phases: [keys from the Mac's Keychain](#keys), which the background service can read
(#873, built; decision 3 holds, as only the variable's name is stored), and the record of outside changes (#882).

## Decisions

These were the design's open questions. The owner accepted the recommendations below as the
baseline for implementation on 2026-11-18. Each question is
decided (owner, 2026-11-18, decision 127).
Any of them can still change during implementation, but only with the owner.

1. **Copying definitions from `~/.claude.json` into each turn.** Some hold literal secrets.
   *Decided:* yes, into a private file per turn that is removed when the turn ends,
   never stored, logged or shown. Without it, only `${VAR}`-only definitions could be used.
2. **Where added servers live.** *Decided:* cuadrilla's database, not a file in the
   home; it is backed up with the state.
3. **Refuse literal `env` and header values.** *Decided:* yes, `${VAR}` only.
4. **OAuth servers must be in Claude Code's configuration** (the *Also add to Claude Code*
   checkbox). *Decided:* yes.
5. **Who manages servers.** *Decided:* add, remove, allowlists and sign-in are the
   owner's only. Turning on follows the capability rules, so the orchestrator agent may.
6. **Allowlists per server or per level.** *Decided:* one per server first; per role
   later if needed.
7. **`.mcp.json` servers from repositories.** *Decided:* list them and allow the
   owner's on, pinned by shape.
8. **Connectors.** *Decided:* wait for the two checks (whether `--strict-mcp-config` keeps
   connectors out, and whether one can be given alone) before connectors reach agents.
   The checks are done: strict mode keeps them out, and one can be given alone as a copied
   `claudeai-proxy` entry (observed once, not documented; see
   [claude.ai connectors](#claudeai-connectors)). *Proposal, not decided:* give them one at
   a time this way in phase 9, keep strict mode, and check the behaviour per Claude Code
   version; never through `mcp = inherit`.
9. **How often the status is checked.** *Decided:* when the page opens and the cache
   is older than 10 minutes, and on **Check now**; never in the background.
10. **`ToolSearch` always, or only with MCP tools.** *Decided:* only with MCP tools
    or `chrome`, and the `orch` tools always upfront (`tool_search = auto`). The trade-off
    for leads, from one measurement: deferring the `orch` tools too saves about 4,300
    tokens per request, and costs a search before the first use of each tool. Built as
    phase 0.
11. **Pre-approving allowlisted tools.** *Decided:* no; the permission mode decides,
    as for `chrome`. *Since 2027-01-02:* for a connection's calls its access decides, not the
    mode, as the approved screens show (62 to 64) and
    [ADR 0043](adr/0043-beyond-the-code.md#who-allows-it) says. Being on an allowlist still
    approves nothing.
12. **The command.** *Decided:* `cuadrilla mcp`, mapping to `mcp:<name>`
    capabilities.
13. **Codex.** It has no approval gate in `exec`. *Decided:* support a server for
    Codex only when the owner marks it *runs without approval for Codex*.
14. **Repositories and `mcp = inherit`.** A repository's `.orch/loadout.toml` or
    `.orch/roles/*.md` could set `mcp = inherit`, which gives agents every server,
    including the repository's own `.mcp.json`. *Decided:* a separate fix that
    ignores `mcp = inherit` from project files. Built: it is honoured only from the home's
    `loadout.toml`, home role files and the packaged roles.

## Not verified yet

Each item says how to check it. None needs a model turn unless said; all need the owner's
go-ahead, because they run the real CLI with the owner's login. Some items are no longer on
this list:

- That `ToolSearch` in `--tools` defers MCP tools for agents was observed in real turns (see
  [Wiring per provider](#wiring-per-provider)).
- That `--strict-mcp-config` keeps claude.ai connectors out, and that one connector can be
  given alone as a `claudeai-proxy` entry in `--mcp-config`, were observed once with Claude
  Code 2.1.322, through the MCP status control request and without a model turn (see
  [claude.ai connectors](#claudeai-connectors)).
- The MCP status control request itself was observed then (see
  [the probe](#tools-and-token-cost-the-probe)); the context-usage request remains.
- That `--mcp-config` expands `${VAR}` and `${VAR:-default}`, that stdio servers inherit the
  CLI's environment, and that a connector entry works under a key of your choice, were
  observed once with Claude Code 2.1.322, without a model turn; a tool call through such an
  entry, and the tool names a turn sees, were observed in one model turn (see
  [Where added servers live](#where-added-servers-live) and
  [claude.ai connectors](#claudeai-connectors)).

1. *Settled:* a copied definition finds an OAuth token only with the same name, URL and headers
   ([the spike](research/connections.md)).
2. What `--mcp-config` does with a `${VAR}` that is not set and has no default, and whether
   inline JSON expands like a file. Probe with a fake local stdio server, in a temporary
   directory.
3. The control request for context usage over stream-json, without a user message, and its
   answer. Probe.
4. That the probe's token counting is not billed, or is acceptable, for the owner's login.
5. Whether a resumed conversation (a new process with `--resume`) keeps the cache when a
   server is added or removed, with deferred tools. Real turns.
6. Whether a disallowed MCP tool leaves the deferred list too. Probe with context usage.
7. How the `auto` classifier treats writing or destructive MCP tools. Real turns. Seen once: it ran a
   tool marked destructive without asking, and an `ask` rule held it ([the spike](research/connections.md)).
8. *Settled:* `claude mcp login` needs a terminal, and a pseudo-terminal is enough
   ([the spike](research/connections.md)).
9. Whether `claude mcp list` writes to `~/.claude.json`, and how long it takes with stdio
   servers; and what sessions with servers in `--mcp-config` write there. The file changed
   within a second of the start of such sessions, but other sessions also write it. Needs
   a quiet machine, or a way to see which process writes. A model turn with
   `--no-session-persistence` also created an empty project directory under
   `~/.claude/projects` for its working directory **[observed]**.
10. Codex: how `enabled_tools` and the approval modes behave in `exec`. Real Codex turns.
    *Settled:* a token kept in a file is found for a `-c`-defined server under
    `--ignore-user-config` ([the spike](research/connections.md)); one kept in the Keychain was not tried.

## Sources

Claude Code documentation (read November 2026):

- MCP: <https://code.claude.com/docs/en/mcp>. Scopes and precedence, `claude mcp list`
  statuses, environment-variable expansion, plugin servers, connectors and
  `disableClaudeAiConnectors`, authentication and `claude mcp login`, failures in `-p` runs,
  tool search and `alwaysLoad`.
- CLI reference: <https://code.claude.com/docs/en/cli-reference>. `--mcp-config` and
  `MCP_TIMEOUT`, `--strict-mcp-config`, `--tools`, `--allowedTools`, `--disallowedTools`.
- Permissions: <https://code.claude.com/docs/en/permissions> (MCP rules, tool-name
  wildcards).
- Permission modes: <https://code.claude.com/docs/en/permission-modes> (`-p` without a
  mode, how auto mode decides).
- Prompt caching: <https://code.claude.com/docs/en/prompt-caching> (connecting or removing
  an MCP server, denying a tool).
- Managed MCP: <https://code.claude.com/docs/en/managed-mcp> (allow and deny lists,
  `serverName`).
- Settings reference: <https://code.claude.com/docs/en/settings-reference>.
- Environment variables: <https://code.claude.com/docs/en/env-vars>.
- Credentials: <https://code.claude.com/docs/en/iam> (Keychain, `.credentials.json`).
- Agent SDK: <https://code.claude.com/docs/en/agent-sdk/mcp> and
  <https://code.claude.com/docs/en/agent-sdk/typescript> (`McpServerStatus`,
  `getContextUsage`).

Codex documentation:

- <https://developers.openai.com/codex/mcp>
- <https://developers.openai.com/codex/cli/reference> (`codex mcp`, `--ignore-user-config`)
- <https://developers.openai.com/codex/config-reference> (`mcp_oauth_credentials_store`)
