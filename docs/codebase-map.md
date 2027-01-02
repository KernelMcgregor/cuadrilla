# Codebase map

Where things are in the agent runtime (`services/agentd/`), and where milestones M1 and M2
([build-plan.md](build-plan.md)) plug into it. [architecture.md](architecture.md) explains
the processes and the layers; this file is the index to the code behind them.

References give a file, a line and the symbol on that line. Lines move as the code changes;
the symbol is the stable part, so search for it when a line is off. The lines were checked
against the code when this file was last edited.

All paths are under `services/agentd/src/agentd/`.

- [Runner and process model](#runner-and-process-model)
- [SQLite schema](#sqlite-schema)
- [MCP tools](#mcp-tools)
- [Parent notification](#parent-notification)
- [Worktrees](#worktrees)
- [Roles and loadout](#roles-and-loadout)
- [Model resolution](#model-resolution)
- [Dashboard](#dashboard)
- [Extension points for M1](#extension-points-for-m1)
- [Extension points for M2](#extension-points-for-m2)

## Runner and process model

Every turn is a `run` row and its own detached process, `python -m agentd.runner <id>`.
Nothing runs in between: whoever queues a run starts its runner and may exit.

| What | Where |
| --- | --- |
| Queue a message turn and start its runner | [`core/dispatch.py:181`](../services/agentd/src/agentd/core/dispatch.py#L181) `send` |
| Start a runner process | [`core/launcher.py:37`](../services/agentd/src/agentd/core/launcher.py#L37) `launch` |
| Runner entry point | [`runner.py:1058`](../services/agentd/src/agentd/runner.py#L1058) `main` |
| Wait for the turn, run it, record how it ended | [`runner.py:1077`](../services/agentd/src/agentd/runner.py#L1077) `take_turn` |
| Wait for dependencies and turn order (messages) | [`runner.py:81`](../services/agentd/src/agentd/runner.py#L81) `wait_for_turn` |
| Turn order: who may start now | [`store.py:1323`](../services/agentd/src/agentd/store.py#L1323) `may_start` |
| Take the turn atomically | [`store.py:1370`](../services/agentd/src/agentd/store.py#L1370) `take_turn` |
| Build the CLI invocation and stream its output into events | [`runner.py:201`](../services/agentd/src/agentd/runner.py#L201) `execute` |
| The turn's prompt (`{{result:…}}` filled in) | [`runner.py:242`](../services/agentd/src/agentd/runner.py#L242) `prompt=` in `execute` |
| `{{result:<agent-id>}}` substitution | [`runner.py:126`](../services/agentd/src/agentd/runner.py#L126) `render_prompt` |
| The appended system prompt (role prompt plus a Context section) | [`runner.py:153`](../services/agentd/src/agentd/runner.py#L153) `system_prompt` |
| Budget hard stop before a message turn | [`runner.py:1168`](../services/agentd/src/agentd/runner.py#L1168) `budget_refusal` |
| What every run end goes through | [`core/lifecycle.py:44`](../services/agentd/src/agentd/core/lifecycle.py#L44) `run_ended` |
| What a provider gets for one turn | [`providers/base.py:104`](../services/agentd/src/agentd/providers/base.py#L104) `RunContext` |
| What a provider returns: argv, stdin, env | [`providers/base.py:129`](../services/agentd/src/agentd/providers/base.py#L129) `Invocation` |
| Claude Code's command line | [`providers/claude.py:329`](../services/agentd/src/agentd/providers/claude.py#L329) `invocation` |
| The facade the interfaces use | [`service.py:58`](../services/agentd/src/agentd/service.py#L58) `Orchestrator` |

Run kinds are `message`, `notification` and `compact`
([`models.py:26`](../services/agentd/src/agentd/models.py#L26) `MESSAGE`). An agent has
at most one running run. Messages and compactions keep their queue order
([`models.py:29`](../services/agentd/src/agentd/models.py#L29) `IN_ORDER`); a
notification starts only when no message is ready.

## SQLite schema

One database, `orch.db`, opened by every process in WAL mode. The tables are in the `SCHEMA`
string ([`store.py:43`](../services/agentd/src/agentd/store.py#L43) `SCHEMA`), each
with a comment saying what its columns mean. Columns added later go through the `*_ADDED`
lists ([`store.py:346`](../services/agentd/src/agentd/store.py#L346) `RUN_META_ADDED`,
[`store.py:360`](../services/agentd/src/agentd/store.py#L360) `AGENTS_ADDED`), which
[`store.py:594`](../services/agentd/src/agentd/store.py#L594) `__init__` applies.

| Table | Holds | Line |
| --- | --- | --- |
| `projects` | registered repositories, base branch, default provider | [`store.py:44`](../services/agentd/src/agentd/store.py#L44) |
| `agents` | every agent: role, provider, model, `parent_id`, `cwd`, `branch`, session | [`store.py:51`](../services/agentd/src/agentd/store.py#L51) |
| `settings` | model, effort and switches; `''` global, else per project | [`store.py:73`](../services/agentd/src/agentd/store.py#L73) |
| `runs` | one turn: prompt, status, `depends_on`, result | [`store.py:77`](../services/agentd/src/agentd/store.py#L77) |
| `events` | a turn's log lines | [`store.py:93`](../services/agentd/src/agentd/store.py#L93) |
| `run_usage` | tokens, cost and context per turn | [`store.py:104`](../services/agentd/src/agentd/store.py#L104) |
| `deliveries` | which results each caller already received | [`store.py:118`](../services/agentd/src/agentd/store.py#L118) |
| `run_meta` | turn kind, `sender`, `notify`, `origin`, claimed results | [`store.py:138`](../services/agentd/src/agentd/store.py#L138) |
| `decisions` | questions agents ask the owner | [`store.py:165`](../services/agentd/src/agentd/store.py#L165) |
| `board_items` and the `board_*` tables | the task board | [`store.py:183`](../services/agentd/src/agentd/store.py#L183) |
| `notices`, `notice_steps` | desktop notifications and their trace | [`store.py:201`](../services/agentd/src/agentd/store.py#L201) |
| `budgets` | spend limits | [`store.py:312`](../services/agentd/src/agentd/store.py#L312) |
| `mcp_servers` | MCP servers added as capabilities | [`store.py:330`](../services/agentd/src/agentd/store.py#L330) |
| `connections` | which service a server is, for test or production, and its status | [`store.py:883`](../services/agentd/src/agentd/store.py#L883) |
| `connection_access`, `connection_tools` | what agents may do with each, and which of its tools only read | [`store.py:416`](../services/agentd/src/agentd/store.py#L416) |

An agent's subtree is one recursive query:
[`store.py:578`](../services/agentd/src/agentd/store.py#L578) `subtree_sql`. The rules
for changing the schema are in the `schema-change` skill and `AGENTS.md`.

## MCP tools

The `orch` MCP server ([`mcp_server.py:70`](../services/agentd/src/agentd/mcp_server.py#L70)
`server`) runs once per turn, as a child of the CLI, with the calling agent's id in
`ORCH_AGENT_ID`. Every agent gets it
([`runner.py:397`](../services/agentd/src/agentd/runner.py#L397) `mcp=mcp_server(agent)`);
for an agent that is not a lead the server keeps only the messaging tools and `memory_read`
([`mcp_server.py:863`](../services/agentd/src/agentd/mcp_server.py#L863) `removed_tools`),
and its provider allows only those
([`providers/claude.py:416`](../services/agentd/src/agentd/providers/claude.py#L416)
`--allowedTools`).

| Tool | Where |
| --- | --- |
| `spawn_agent` | [`mcp_server.py:164`](../services/agentd/src/agentd/mcp_server.py#L164) `spawn_agent` |
| `ask_project_lead` (orchestrator only) | [`mcp_server.py:238`](../services/agentd/src/agentd/mcp_server.py#L238) `ask_project_lead` |
| `send_message` | [`mcp_server.py:258`](../services/agentd/src/agentd/mcp_server.py#L258) `send_message` |
| `withdraw_message` | [`mcp_server.py:289`](../services/agentd/src/agentd/mcp_server.py#L289) `withdraw_message` |
| `wait_for_agents` (blocks in the tool call) | [`mcp_server.py:302`](../services/agentd/src/agentd/mcp_server.py#L302) `wait_for_agents` |
| `list_agents` | [`mcp_server.py:327`](../services/agentd/src/agentd/mcp_server.py#L327) `list_agents` |
| `request_decision` | [`mcp_server.py:517`](../services/agentd/src/agentd/mcp_server.py#L517) `request_decision` |
| Tools removed for everyone but the orchestrator | [`mcp_server.py:815`](../services/agentd/src/agentd/mcp_server.py#L815) `ORCHESTRATOR_TOOLS` |

The rest are listing, logs, stop, archive and board tools in the same file. Who may act on
what is decided in [`core/access.py:27`](../services/agentd/src/agentd/core/access.py#L27)
`Caller`: a project agent stays in its project
([`core/access.py:48`](../services/agentd/src/agentd/core/access.py#L48) `project`,
[`core/access.py:59`](../services/agentd/src/agentd/core/access.py#L59) `own`), and
[`core/access.py:138`](../services/agentd/src/agentd/core/access.py#L138) `lineage` gives
an agent's ancestors.

`send_message` today queues a new **turn** on the target (a `runs` row). There is no message
that waits for the target's next turn, and no message between siblings: only an agent with
the MCP server can send, and the reply comes back as a notification to the parent.

## Parent notification

When a child's subtree is idle, its parent gets an automatic `[orch notification]` turn with
the results. The rules are in the docstring of `notify.py` and in
[agents.md](agents.md#notifications).

| What | Where |
| --- | --- |
| Check the parent and ancestors when a run ends | [`notify.py:168`](../services/agentd/src/agentd/notify.py#L168) `run_ended` |
| Queue one notification if due | [`notify.py:127`](../services/agentd/src/agentd/notify.py#L127) `queue_if_due` |
| Walk up the tree | [`notify.py:154`](../services/agentd/src/agentd/notify.py#L154) `notify_ancestors` |
| Runner side: settle, take the turn, claim results, write the text | [`notify.py:223`](../services/agentd/src/agentd/notify.py#L223) `start` |
| The claim, in the transaction that takes the turn | [`notify.py:241`](../services/agentd/src/agentd/notify.py#L241) `_begin` |
| The notification text | [`notify.py:322`](../services/agentd/src/agentd/notify.py#L322) `render` |
| `wait_for_agents`, which shares `deliveries` with notifications | [`core/delivery.py:92`](../services/agentd/src/agentd/core/delivery.py#L92) `wait_for_agents` |
| Whether a subtree is idle | [`store.py:1288`](../services/agentd/src/agentd/store.py#L1288) `subtree_busy` |

## Worktrees

An agent that owns a worktree has a `branch` and a `cwd` of the same name under
`$ORCH_HOME/worktrees/<project>/`: after the chat's title, or its id outside a chat
(`branch_names.py`). The worktree is created when the agent's first turn starts.

| What | Where |
| --- | --- |
| Choose worktree, shared worktree or main checkout | [`core/dispatch.py:91`](../services/agentd/src/agentd/core/dispatch.py#L91) `create_agent` |
| Owns a worktree: has a branch | [`models.py:65`](../services/agentd/src/agentd/models.py#L65) `owns_worktree` |
| Create it on first use | [`runner.py:111`](../services/agentd/src/agentd/runner.py#L111) `prepare_workspace` |
| `git worktree add` | [`git.py:113`](../services/agentd/src/agentd/git.py#L113) `add_worktree` |
| `git worktree remove` | [`git.py:121`](../services/agentd/src/agentd/git.py#L121) `remove_worktree` |
| Where worktrees live | [`config.py:128`](../services/agentd/src/agentd/config.py#L128) `worktrees_dir` |

`share_worktree_with` gives a new agent the other agent's `cwd` and no branch of its own.
Nothing records which paths each sharer owns.

## Roles and loadout

A role is a Markdown file with frontmatter: packaged in `roles/`, overridden in the
project (`.agents/roles/`, `.orch/roles/`, `.claude/agents/`) or the home (`~/.agents/roles/`,
`$ORCH_HOME/roles/`).

| What | Where |
| --- | --- |
| The `Role` fields (`lead`, `worktree`, `provider`, `model`, `effort`, `advisor`, loadout keys) | [`roles.py:82`](../services/agentd/src/agentd/roles.py#L82) `Role` |
| Lookup: project, home, packaged | [`roles.py:417`](../services/agentd/src/agentd/roles.py#L417) `load` |
| Loadout keys (tools, MCP, setting sources, memory, …) | [`loadout.py:63`](../services/agentd/src/agentd/loadout.py#L63) `KEYS` |
| What a role that declares nothing gets | [`loadout.py:79`](../services/agentd/src/agentd/loadout.py#L79) `FALLBACK` |
| Layering: project file, home file, frontmatter, fallback | [`loadout.py:219`](../services/agentd/src/agentd/loadout.py#L219) `resolve` |
| Loadout as Claude Code flags | [`providers/claude.py:271`](../services/agentd/src/agentd/providers/claude.py#L271) `loadout_flags` |
| Capabilities (Chrome, MCP servers) per agent and role | [`capabilities.py:400`](../services/agentd/src/agentd/capabilities.py#L400) `resolve` |
| A PreToolUse hook that confines writes (the `memory` key) | [`memory_guard.py:153`](../services/agentd/src/agentd/memory_guard.py#L153) `refusal` |
| How that hook is installed for a turn | [`providers/claude.py:221`](../services/agentd/src/agentd/providers/claude.py#L221) `memory_settings` |

Skills reach an agent only through Claude Code's own discovery: the `project` setting source
loads the worktree's `.claude/`, and the `Skill` tool must be in `tools`. Every agent of a
role sees the same skills.

## Model resolution

The model and effort of a turn come from, first hit wins: the agent's own value, a task's
workflow role, the `role_models` settings (project, then global), the role file's `model` and
`effort` (for agents of the role's provider), the project's settings, then the global settings.
Tier settings are keyed by **tier** (`orchestrator`, `lead`, `worker`) and provider;
`role_models` by role and provider. Claude's `--advisor` comes from the same layers above the
tiers.

| What | Where |
| --- | --- |
| The tiers | [`settings.py:54`](../services/agentd/src/agentd/settings.py#L54) `TIERS` |
| An agent's tier | [`settings.py:95`](../services/agentd/src/agentd/settings.py#L95) `tier_of` |
| Validate the `role_models` setting | [`settings.py:276`](../services/agentd/src/agentd/settings.py#L276) `clean_role_models` |
| Resolve model, effort and advisor for a turn | [`settings.py:301`](../services/agentd/src/agentd/settings.py#L301) `resolve` |
| Where the runner uses it | [`runner.py:255`](../services/agentd/src/agentd/runner.py#L255) `settings.resolve` |
| What the dashboard and `get_agent` show | [`core/setup.py:151`](../services/agentd/src/agentd/core/setup.py#L151) `effective` |
| Per-agent overrides | [`core/setup.py:197`](../services/agentd/src/agentd/core/setup.py#L197) `set_overrides` |

## Dashboard

A Starlette app with one page (`web/index.html`, `web/static/app.js`) and a JSON API; it
uses only the facade.

| What | Where |
| --- | --- |
| The routes | [`web/app.py:674`](../services/agentd/src/agentd/web/app.py#L674) `Route("/", index)` |
| The polled state of everything | [`web/app.py:160`](../services/agentd/src/agentd/web/app.py#L160) `state` |
| Spawn an agent | [`web/app.py:368`](../services/agentd/src/agentd/web/app.py#L368) `spawn_agent` |
| Message an agent | [`web/app.py:386`](../services/agentd/src/agentd/web/app.py#L386) `message_agent` |
| The agent view the page and tools show | [`core/views.py:81`](../services/agentd/src/agentd/core/views.py#L81) `view` |

The board and code views have their own route lists in `web/board_api.py` and
`web/code_api.py`. M4 replaces the page with the Electron shell; the JSON API is what it
starts from.

`GET /api/live` pushes what `/api/state` returns instead of being polled: server-sent events
(`web/live.py`), an `event: state` whenever the state changes, its `id` a digest of the body,
so a reconnect with that `Last-Event-ID` gets nothing until the next change. With
`?agent=<id>` it also sends `event: events`, that agent's new events after `?after=` (default:
its latest when the stream opens), after the `retry` and the first state frame. With
`?chat=<id>` it also sends `event: checklists`, that chat's checklists and the checks
of its work on each change (`checklists.py`, `done_rounds.py`), and `event: record`, the latest page of its record (`record.py`) and then the
entries that are new or changed. Actions stay on the REST routes.

## Extension points for M1

M1 is the message bus: every agent on a team messages its siblings and its lead (spec,
principle 1). Each point below is where the change starts, not a design.

1. **The messages table.** A new `CREATE TABLE IF NOT EXISTS messages` in
   [`store.py:43`](../services/agentd/src/agentd/store.py#L43) `SCHEMA` (sender,
   recipient, body capped at 2,000 characters, an optional file, queued or blocking, the run
   that delivered it). A table of its own, as `deliveries` and `run_meta` are, so older code
   is unaffected. Store methods sit beside the delivery ones
   ([`store.py:1769`](../services/agentd/src/agentd/store.py#L1769) `claim`).
   A message is not a run: today's `send_message` makes every message a turn.
2. **Messaging tools for workers.** Done (#26): every agent gets the server, an agent that is
   not a lead only `post_message`, `read_inbox` and `list_team`
   ([`mcp_server.py:752`](../services/agentd/src/agentd/mcp_server.py#L752)). Who may
   message whom is [`core/access.py:92`](../services/agentd/src/agentd/core/access.py#L92)
   `team`; the limits are in
   [`core/bus.py:40`](../services/agentd/src/agentd/core/bus.py#L40) `post`.
3. **Delivery at turn start.** Pending messages join the prompt where the runner builds it
   ([`runner.py:242`](../services/agentd/src/agentd/runner.py#L242) `prompt=`), claimed
   in the transaction that takes the turn, as
   [`notify.py:241`](../services/agentd/src/agentd/notify.py#L241) `_begin` claims
   results. A message to an idle agent needs a turn to be read: a new run kind, placed in the
   turn order of [`store.py:1323`](../services/agentd/src/agentd/store.py#L1323)
   `may_start` (and [`models.py:29`](../services/agentd/src/agentd/models.py#L29) `IN_ORDER`).
4. **Blocking delivery.** The sender's tool call waits for the reply, as `wait_for_agents`
   already blocks in a thread
   ([`mcp_server.py:302`](../services/agentd/src/agentd/mcp_server.py#L302)
   `wait_for_agents`, [`core/delivery.py:92`](../services/agentd/src/agentd/core/delivery.py#L92)
   `wait_for_agents`) and gives up when a message waits for the caller. Its refusal to wait
   for an ancestor is the start of the deadlock guard two agents blocking on each other need.
5. **Team awareness.** Done (#38): the system prompt
   ([`runner.py`](../services/agentd/src/agentd/runner.py) `system_prompt`) gets a Team
   section ([`core/bus.py`](../services/agentd/src/agentd/core/bus.py) `team_prompt`: the
   roster with roles and owned paths, and the bus rules) and an Identity section
   ([`runner.py`](../services/agentd/src/agentd/runner.py) `identity_section`: the agent's
   `.agents/identity/<agent-id>.md`). Codex, which has no system prompt on a resumed turn, gets
   the identity at the start of its prompt
   ([`providers/kit.py`](../services/agentd/src/agentd/providers/kit.py) `with_role_prefix`).
   Digests for leads are a variant of
   [`notify.py:322`](../services/agentd/src/agentd/notify.py#L322) `render`.
6. **Ownership enforcement.** A shared worktree is only a shared `cwd`
   ([`core/dispatch.py:91`](../services/agentd/src/agentd/core/dispatch.py#L91)
   `create_agent`). Owned paths need storing (an agents column through
   [`store.py:360`](../services/agentd/src/agentd/store.py#L360) `AGENTS_ADDED`, set by
   `spawn_agent`) and enforcing. The precedent is the memory hook: a PreToolUse hook that
   refuses writes outside an allowed set
   ([`memory_guard.py:153`](../services/agentd/src/agentd/memory_guard.py#L153)
   `refusal`, installed by
   [`providers/claude.py:221`](../services/agentd/src/agentd/providers/claude.py#L221)
   `memory_settings`). The same hook can refuse `git commit` to non-leads (principle 6).
7. **Per-role models.** Done in #19:
   [`settings.py:301`](../services/agentd/src/agentd/settings.py#L301) `resolve` puts the
   role file's `model`, `effort` and `advisor` before the tier settings. #100 added the
   per-role layer in the settings themselves (`role_models`, with `config set --role` and the
   dashboard's Per role tab), above the role file.

## Extension points for M2

1. **Workflows.** A workflow decides the lead's model, the workers' models and advisor, and
   permission defaults for one task. Workflow files can be found as roles are
   ([`roles.py:417`](../services/agentd/src/agentd/roles.py#L417) `load`: project,
   home, packaged) and layered as loadouts are
   ([`loadout.py:219`](../services/agentd/src/agentd/loadout.py#L219) `resolve`).
   The choice is made where a task's lead is created
   ([`core/dispatch.py:261`](../services/agentd/src/agentd/core/dispatch.py#L261)
   `lead`, [`core/dispatch.py:237`](../services/agentd/src/agentd/core/dispatch.py#L237)
   `spawn`), stored on the agent, and read by model resolution (M1 item 7) and the permission
   mode ([`providers/claude.py:43`](../services/agentd/src/agentd/providers/claude.py#L43)
   `DEFAULT_PERMISSION`).
2. **Skill routing.** Skills arrive today through the `project` setting source and the
   `Skill` tool, the same for every agent of a role
   ([`loadout.py:63`](../services/agentd/src/agentd/loadout.py#L63) `KEYS`,
   [`providers/claude.py:271`](../services/agentd/src/agentd/providers/claude.py#L271)
   `loadout_flags`). Per-agent skills need a new loadout key set per agent at spawn, and a
   way to hand Claude Code only those skills for the turn, decided in M2.
