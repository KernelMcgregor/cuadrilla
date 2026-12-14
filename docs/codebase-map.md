# Codebase map

Where things are in the agent runtime (`services/agentd/`), and where milestones M1 and M2
([build-plan.md](build-plan.md)) plug into it. [architecture.md](architecture.md) explains
the processes and the layers; this file is the index to the code behind them.

References give a file, a line and the symbol on that line. Lines move as the code changes;
the symbol is the stable part, so search for it when a line is off. The lines were checked
against the code when this file was last edited.

All paths are under `services/agentd/src/orchestrator/`.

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

Every turn is a `run` row and its own detached process, `python -m orchestrator.runner <id>`.
Nothing runs in between: whoever queues a run starts its runner and may exit.

| What | Where |
| --- | --- |
| Queue a message turn and start its runner | [`core/dispatch.py:181`](../services/agentd/src/orchestrator/core/dispatch.py#L181) `send` |
| Start a runner process | [`core/launcher.py:37`](../services/agentd/src/orchestrator/core/launcher.py#L37) `launch` |
| Runner entry point | [`runner.py:1058`](../services/agentd/src/orchestrator/runner.py#L1058) `main` |
| Wait for the turn, run it, record how it ended | [`runner.py:1077`](../services/agentd/src/orchestrator/runner.py#L1077) `take_turn` |
| Wait for dependencies and turn order (messages) | [`runner.py:81`](../services/agentd/src/orchestrator/runner.py#L81) `wait_for_turn` |
| Turn order: who may start now | [`store.py:1323`](../services/agentd/src/orchestrator/store.py#L1323) `may_start` |
| Take the turn atomically | [`store.py:1370`](../services/agentd/src/orchestrator/store.py#L1370) `take_turn` |
| Build the CLI invocation and stream its output into events | [`runner.py:201`](../services/agentd/src/orchestrator/runner.py#L201) `execute` |
| The turn's prompt (`{{result:…}}` filled in) | [`runner.py:242`](../services/agentd/src/orchestrator/runner.py#L242) `prompt=` in `execute` |
| `{{result:<agent-id>}}` substitution | [`runner.py:126`](../services/agentd/src/orchestrator/runner.py#L126) `render_prompt` |
| The appended system prompt (role prompt plus a Context section) | [`runner.py:153`](../services/agentd/src/orchestrator/runner.py#L153) `system_prompt` |
| Budget hard stop before a message turn | [`runner.py:1168`](../services/agentd/src/orchestrator/runner.py#L1168) `budget_refusal` |
| What every run end goes through | [`core/lifecycle.py:44`](../services/agentd/src/orchestrator/core/lifecycle.py#L44) `run_ended` |
| What a provider gets for one turn | [`providers/base.py:104`](../services/agentd/src/orchestrator/providers/base.py#L104) `RunContext` |
| What a provider returns: argv, stdin, env | [`providers/base.py:129`](../services/agentd/src/orchestrator/providers/base.py#L129) `Invocation` |
| Claude Code's command line | [`providers/claude.py:329`](../services/agentd/src/orchestrator/providers/claude.py#L329) `invocation` |
| The facade the interfaces use | [`service.py:58`](../services/agentd/src/orchestrator/service.py#L58) `Orchestrator` |

Run kinds are `message`, `notification` and `compact`
([`models.py:26`](../services/agentd/src/orchestrator/models.py#L26) `MESSAGE`). An agent has
at most one running run. Messages and compactions keep their queue order
([`models.py:29`](../services/agentd/src/orchestrator/models.py#L29) `IN_ORDER`); a
notification starts only when no message is ready.

## SQLite schema

One database, `orch.db`, opened by every process in WAL mode. The tables are in the `SCHEMA`
string ([`store.py:43`](../services/agentd/src/orchestrator/store.py#L43) `SCHEMA`), each
with a comment saying what its columns mean. Columns added later go through the `*_ADDED`
lists ([`store.py:346`](../services/agentd/src/orchestrator/store.py#L346) `RUN_META_ADDED`,
[`store.py:360`](../services/agentd/src/orchestrator/store.py#L360) `AGENTS_ADDED`), which
[`store.py:594`](../services/agentd/src/orchestrator/store.py#L594) `__init__` applies.

| Table | Holds | Line |
| --- | --- | --- |
| `projects` | registered repositories, base branch, default provider | [`store.py:44`](../services/agentd/src/orchestrator/store.py#L44) |
| `agents` | every agent: role, provider, model, `parent_id`, `cwd`, `branch`, session | [`store.py:51`](../services/agentd/src/orchestrator/store.py#L51) |
| `settings` | model, effort and switches; `''` global, else per project | [`store.py:73`](../services/agentd/src/orchestrator/store.py#L73) |
| `runs` | one turn: prompt, status, `depends_on`, result | [`store.py:77`](../services/agentd/src/orchestrator/store.py#L77) |
| `events` | a turn's log lines | [`store.py:93`](../services/agentd/src/orchestrator/store.py#L93) |
| `run_usage` | tokens, cost and context per turn | [`store.py:104`](../services/agentd/src/orchestrator/store.py#L104) |
| `deliveries` | which results each caller already received | [`store.py:118`](../services/agentd/src/orchestrator/store.py#L118) |
| `run_meta` | turn kind, `sender`, `notify`, `origin`, claimed results | [`store.py:138`](../services/agentd/src/orchestrator/store.py#L138) |
| `decisions` | questions agents ask the owner | [`store.py:165`](../services/agentd/src/orchestrator/store.py#L165) |
| `board_items` and the `board_*` tables | the task board | [`store.py:183`](../services/agentd/src/orchestrator/store.py#L183) |
| `notices`, `notice_steps` | desktop notifications and their trace | [`store.py:201`](../services/agentd/src/orchestrator/store.py#L201) |
| `budgets` | spend limits | [`store.py:312`](../services/agentd/src/orchestrator/store.py#L312) |
| `mcp_servers` | MCP servers added as capabilities | [`store.py:330`](../services/agentd/src/orchestrator/store.py#L330) |

An agent's subtree is one recursive query:
[`store.py:578`](../services/agentd/src/orchestrator/store.py#L578) `subtree_sql`. The rules
for changing the schema are in the `schema-change` skill and `AGENTS.md`.

## MCP tools

The `orch` MCP server ([`mcp_server.py:69`](../services/agentd/src/orchestrator/mcp_server.py#L69)
`server`) runs once per turn, as a child of the CLI, with the calling agent's id in
`ORCH_AGENT_ID`. Only the top-level orchestrator and roles with `lead: true` get it
([`runner.py:247`](../services/agentd/src/orchestrator/runner.py#L247) `mcp=mcp_server(agent)
if role.lead else None`); workers have no MCP tools of ours.

| Tool | Where |
| --- | --- |
| `spawn_agent` | [`mcp_server.py:164`](../services/agentd/src/orchestrator/mcp_server.py#L164) `spawn_agent` |
| `ask_project_lead` (orchestrator only) | [`mcp_server.py:238`](../services/agentd/src/orchestrator/mcp_server.py#L238) `ask_project_lead` |
| `send_message` | [`mcp_server.py:258`](../services/agentd/src/orchestrator/mcp_server.py#L258) `send_message` |
| `withdraw_message` | [`mcp_server.py:289`](../services/agentd/src/orchestrator/mcp_server.py#L289) `withdraw_message` |
| `wait_for_agents` (blocks in the tool call) | [`mcp_server.py:302`](../services/agentd/src/orchestrator/mcp_server.py#L302) `wait_for_agents` |
| `list_agents` | [`mcp_server.py:327`](../services/agentd/src/orchestrator/mcp_server.py#L327) `list_agents` |
| `request_decision` | [`mcp_server.py:505`](../services/agentd/src/orchestrator/mcp_server.py#L505) `request_decision` |
| Tools removed for everyone but the orchestrator | [`mcp_server.py:744`](../services/agentd/src/orchestrator/mcp_server.py#L744) `ORCHESTRATOR_TOOLS` |

The rest are listing, logs, stop, archive and board tools in the same file. Who may act on
what is decided in [`core/access.py:26`](../services/agentd/src/orchestrator/core/access.py#L26)
`Caller`: a project agent stays in its project
([`core/access.py:47`](../services/agentd/src/orchestrator/core/access.py#L47) `project`,
[`core/access.py:58`](../services/agentd/src/orchestrator/core/access.py#L58) `own`), and
[`core/access.py:82`](../services/agentd/src/orchestrator/core/access.py#L82) `lineage` gives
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
| Check the parent and ancestors when a run ends | [`notify.py:168`](../services/agentd/src/orchestrator/notify.py#L168) `run_ended` |
| Queue one notification if due | [`notify.py:127`](../services/agentd/src/orchestrator/notify.py#L127) `queue_if_due` |
| Walk up the tree | [`notify.py:154`](../services/agentd/src/orchestrator/notify.py#L154) `notify_ancestors` |
| Runner side: settle, take the turn, claim results, write the text | [`notify.py:223`](../services/agentd/src/orchestrator/notify.py#L223) `start` |
| The claim, in the transaction that takes the turn | [`notify.py:241`](../services/agentd/src/orchestrator/notify.py#L241) `_begin` |
| The notification text | [`notify.py:322`](../services/agentd/src/orchestrator/notify.py#L322) `render` |
| `wait_for_agents`, which shares `deliveries` with notifications | [`core/delivery.py:92`](../services/agentd/src/orchestrator/core/delivery.py#L92) `wait_for_agents` |
| Whether a subtree is idle | [`store.py:1288`](../services/agentd/src/orchestrator/store.py#L1288) `subtree_busy` |

## Worktrees

An agent that owns a worktree has a `branch` (`orch/<agent-id>`) and a `cwd` under
`$ORCH_HOME/worktrees/<project>/`. The worktree is created when the agent's first turn starts.

| What | Where |
| --- | --- |
| Choose worktree, shared worktree or main checkout | [`core/dispatch.py:91`](../services/agentd/src/orchestrator/core/dispatch.py#L91) `create_agent` |
| Owns a worktree: has a branch | [`models.py:65`](../services/agentd/src/orchestrator/models.py#L65) `owns_worktree` |
| Create it on first use | [`runner.py:111`](../services/agentd/src/orchestrator/runner.py#L111) `prepare_workspace` |
| `git worktree add` | [`git.py:113`](../services/agentd/src/orchestrator/git.py#L113) `add_worktree` |
| `git worktree remove` | [`git.py:121`](../services/agentd/src/orchestrator/git.py#L121) `remove_worktree` |
| Where worktrees live | [`config.py:124`](../services/agentd/src/orchestrator/config.py#L124) `worktrees_dir` |

`share_worktree_with` gives a new agent the other agent's `cwd` and no branch of its own.
Nothing records which paths each sharer owns.

## Roles and loadout

A role is a Markdown file with frontmatter: packaged in `roles/`, overridden in
`<project>/.orch/roles/` or `$ORCH_HOME/roles/`.

| What | Where |
| --- | --- |
| The `Role` fields (`lead`, `worktree`, `provider`, `model`, loadout keys) | [`roles.py:36`](../services/agentd/src/orchestrator/roles.py#L36) `Role` |
| Lookup: project, home, packaged | [`roles.py:172`](../services/agentd/src/orchestrator/roles.py#L172) `load` |
| Loadout keys (tools, MCP, setting sources, memory, …) | [`loadout.py:62`](../services/agentd/src/orchestrator/loadout.py#L62) `KEYS` |
| What a role that declares nothing gets | [`loadout.py:78`](../services/agentd/src/orchestrator/loadout.py#L78) `FALLBACK` |
| Layering: project file, home file, frontmatter, fallback | [`loadout.py:213`](../services/agentd/src/orchestrator/loadout.py#L213) `resolve` |
| Loadout as Claude Code flags | [`providers/claude.py:271`](../services/agentd/src/orchestrator/providers/claude.py#L271) `loadout_flags` |
| Capabilities (Chrome, MCP servers) per agent and role | [`capabilities.py:400`](../services/agentd/src/orchestrator/capabilities.py#L400) `resolve` |
| A PreToolUse hook that confines writes (the `memory` key) | [`memory_guard.py:153`](../services/agentd/src/orchestrator/memory_guard.py#L153) `refusal` |
| How that hook is installed for a turn | [`providers/claude.py:221`](../services/agentd/src/orchestrator/providers/claude.py#L221) `memory_settings` |

Skills reach an agent only through Claude Code's own discovery: the `project` setting source
loads the worktree's `.claude/`, and the `Skill` tool must be in `tools`. Every agent of a
role sees the same skills.

## Model resolution

The model and effort of a turn come from, first hit wins: the agent's own value, the
project's settings, the global settings, then the role's `model`. Settings are keyed by
**tier** (`orchestrator`, `lead`, `worker`) and provider, not by role.

| What | Where |
| --- | --- |
| The tiers | [`settings.py:45`](../services/agentd/src/orchestrator/settings.py#L45) `TIERS` |
| An agent's tier | [`settings.py:81`](../services/agentd/src/orchestrator/settings.py#L81) `tier_of` |
| Resolve model and effort for a turn | [`settings.py:243`](../services/agentd/src/orchestrator/settings.py#L243) `resolve` |
| Where the runner uses it | [`runner.py:255`](../services/agentd/src/orchestrator/runner.py#L255) `settings.resolve` |
| What the dashboard and `get_agent` show | [`core/setup.py:150`](../services/agentd/src/orchestrator/core/setup.py#L150) `effective` |
| Per-agent overrides | [`core/setup.py:196`](../services/agentd/src/orchestrator/core/setup.py#L196) `set_overrides` |

## Dashboard

A Starlette app with one page (`web/index.html`, `web/static/app.js`) and a JSON API; it
uses only the facade.

| What | Where |
| --- | --- |
| The routes | [`web/app.py:566`](../services/agentd/src/orchestrator/web/app.py#L566) `Route("/", index)` |
| The polled state of everything | [`web/app.py:152`](../services/agentd/src/orchestrator/web/app.py#L152) `state` |
| Spawn an agent | [`web/app.py:305`](../services/agentd/src/orchestrator/web/app.py#L305) `spawn_agent` |
| Message an agent | [`web/app.py:323`](../services/agentd/src/orchestrator/web/app.py#L323) `message_agent` |
| The agent view the page and tools show | [`core/views.py:81`](../services/agentd/src/orchestrator/core/views.py#L81) `view` |

The board and code views have their own route lists in `web/board_api.py` and
`web/code_api.py`. M4 replaces the page with the Electron shell; the JSON API is what it
starts from.

## Extension points for M1

M1 is the message bus: every agent on a team messages its siblings and its lead (spec,
principle 1). Each point below is where the change starts, not a design.

1. **The messages table.** A new `CREATE TABLE IF NOT EXISTS messages` in
   [`store.py:43`](../services/agentd/src/orchestrator/store.py#L43) `SCHEMA` (sender,
   recipient, body capped at 2,000 characters, an optional file, queued or blocking, the run
   that delivered it). A table of its own, as `deliveries` and `run_meta` are, so older code
   is unaffected. Store methods sit beside the delivery ones
   ([`store.py:1769`](../services/agentd/src/orchestrator/store.py#L1769) `claim`).
   A message is not a run: today's `send_message` makes every message a turn.
2. **Messaging tools for workers.** Workers get no MCP server
   ([`runner.py:247`](../services/agentd/src/orchestrator/runner.py#L247) `mcp=mcp_server(agent)
   if role.lead else None`), and Claude's allow-list follows it
   ([`providers/claude.py:367`](../services/agentd/src/orchestrator/providers/claude.py#L367)
   `--allowedTools`). Give every team agent the server and cut the tool list per caller in
   [`mcp_server.py:753`](../services/agentd/src/orchestrator/mcp_server.py#L753) `main`, as
   `ORCHESTRATOR_TOOLS` is cut today. Sibling scope is a new check beside
   [`core/access.py:58`](../services/agentd/src/orchestrator/core/access.py#L58) `own`, built
   on `parent_id` and [`core/access.py:82`](../services/agentd/src/orchestrator/core/access.py#L82)
   `lineage`.
3. **Delivery at turn start.** Pending messages join the prompt where the runner builds it
   ([`runner.py:242`](../services/agentd/src/orchestrator/runner.py#L242) `prompt=`), claimed
   in the transaction that takes the turn, as
   [`notify.py:241`](../services/agentd/src/orchestrator/notify.py#L241) `_begin` claims
   results. A message to an idle agent needs a turn to be read: a new run kind, placed in the
   turn order of [`store.py:1323`](../services/agentd/src/orchestrator/store.py#L1323)
   `may_start` (and [`models.py:29`](../services/agentd/src/orchestrator/models.py#L29) `IN_ORDER`).
4. **Blocking delivery.** The sender's tool call waits for the reply, as `wait_for_agents`
   already blocks in a thread
   ([`mcp_server.py:302`](../services/agentd/src/orchestrator/mcp_server.py#L302)
   `wait_for_agents`, [`core/delivery.py:92`](../services/agentd/src/orchestrator/core/delivery.py#L92)
   `wait_for_agents`) and gives up when a message waits for the caller. Its refusal to wait
   for an ancestor is the start of the deadlock guard two agents blocking on each other need.
5. **Team awareness.** The roster (lead, siblings, their roles and owned paths) goes into the
   Context section of [`runner.py:153`](../services/agentd/src/orchestrator/runner.py#L153)
   `system_prompt`, which every Claude turn receives; `list_agents` for workers answers the
   rest. Digests for leads are a variant of
   [`notify.py:322`](../services/agentd/src/orchestrator/notify.py#L322) `render`.
6. **Ownership enforcement.** A shared worktree is only a shared `cwd`
   ([`core/dispatch.py:91`](../services/agentd/src/orchestrator/core/dispatch.py#L91)
   `create_agent`). Owned paths need storing (an agents column through
   [`store.py:360`](../services/agentd/src/orchestrator/store.py#L360) `AGENTS_ADDED`, set by
   `spawn_agent`) and enforcing. The precedent is the memory hook: a PreToolUse hook that
   refuses writes outside an allowed set
   ([`memory_guard.py:153`](../services/agentd/src/orchestrator/memory_guard.py#L153)
   `refusal`, installed by
   [`providers/claude.py:221`](../services/agentd/src/orchestrator/providers/claude.py#L221)
   `memory_settings`). The same hook can refuse `git commit` to non-leads (principle 6).
7. **Per-role models.** [`settings.py:243`](../services/agentd/src/orchestrator/settings.py#L243)
   `resolve` keys settings by tier, so a reviewer and a worker get the same model unless the
   role file names one (the last resort, and only for the role's provider). Add a
   per-role layer before the tier one, stored the way per-role capabilities are
   ([`capabilities.py:400`](../services/agentd/src/orchestrator/capabilities.py#L400)
   `resolve` reads `role_capabilities`), and show it in
   [`core/setup.py:150`](../services/agentd/src/orchestrator/core/setup.py#L150) `effective`.

## Extension points for M2

1. **Workflows.** A workflow decides the lead's model, the workers' models and advisor, and
   permission defaults for one task. Workflow files can be found as roles are
   ([`roles.py:172`](../services/agentd/src/orchestrator/roles.py#L172) `load`: project,
   home, packaged) and layered as loadouts are
   ([`loadout.py:213`](../services/agentd/src/orchestrator/loadout.py#L213) `resolve`).
   The choice is made where a task's lead is created
   ([`core/dispatch.py:261`](../services/agentd/src/orchestrator/core/dispatch.py#L261)
   `lead`, [`core/dispatch.py:237`](../services/agentd/src/orchestrator/core/dispatch.py#L237)
   `spawn`), stored on the agent, and read by model resolution (M1 item 7) and the permission
   mode ([`providers/claude.py:43`](../services/agentd/src/orchestrator/providers/claude.py#L43)
   `DEFAULT_PERMISSION`).
2. **Skill routing.** Skills arrive today through the `project` setting source and the
   `Skill` tool, the same for every agent of a role
   ([`loadout.py:62`](../services/agentd/src/orchestrator/loadout.py#L62) `KEYS`,
   [`providers/claude.py:271`](../services/agentd/src/orchestrator/providers/claude.py#L271)
   `loadout_flags`). Per-agent skills need a new loadout key set per agent at spawn, and a
   way to hand Claude Code only those skills for the turn, decided in M2.
