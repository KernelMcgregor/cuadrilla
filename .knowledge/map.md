# Map of the agent runtime

The short version of `docs/codebase-map.md`, for agents. The full map has line numbers and
links. Paths are under `services/agentd/src/agentd/`; search for the symbol.

## How a turn runs

- `core/dispatch.py` `send` queues a `runs` row and starts `runner.py` in its own process.
- `runner.py` `take_turn` waits (`wait_for_turn`, `Store.may_start`), then `execute` builds a
  `RunContext` (prompt, `system_prompt`, model, loadout, MCP server) and calls the provider's
  `invocation` (`providers/claude.py`).
- When it ends, `core/lifecycle.py` `run_ended` checks for compaction and parent notifications,
  then moves a chat's workflow with steps on (`core/steps.py` `drive`; parallel steps in
  `core/step_parallel.py`, a loop's commands in a process of their own, `core/step_check.py`; which agents a step may
  start, `step_team.py`, and those its lead makes, `core/made_agents.py`).
- Run kinds: `message`, `notification`, `compact` (`models.py`).

## State

- One SQLite database, `store.py` `SCHEMA`. Main tables: `agents` (with `parent_id`),
  `runs`, `run_meta` (kind, sender, notify), `deliveries`, `events`, `settings`, `decisions`,
  `chat_record` (`record.py`: every chat's full record, from the runner and the message bus),
  `chat_states` (`chat_state.py`: a chat marked done, back to working or snoozed; the rest of its
  state is derived in `core/chats.py` from runs and decisions),
  `checklists` (`checklists.py`: each agent's steps, from its CLI's todo or plan events),
  `corrections` (`corrections.py`: the owner's corrections, a memory card on the second),
  `workflow_runs`, `step_runs`, `step_turns` (`step_runs.py`: a chat's runs of a workflow with
  steps, pinned, a row per step).
- `automation_profiles` (`automation.py`): how much agents do without the owner, by level
  (defaults, project, chat); `resolve` gives each dial's effective value and its source.
  `core/git_steps.py` commits after a step or a turn by it, and starts `core/git_deliver.py`, which
  pushes, opens the pull request and merges. Both only once `core/done_means.py` says that the
  work is done: `core/done_check.py` runs the checks, `done_rounds` (`done_rounds.py`) keeps each
  result with the Git tree it was made on. `core/ready.py` says which chats are ready to test, whose
  Preview the desktop app starts (`main/readyPreviews.ts`). `core/open_pr.py` opens one when the owner asks (`core/new_pull.py`: between any two branches, with no chat), and
  `core/quick_actions.py` does the Git a lead asks for on the owner's checkouts, after a card (a decision of
  kind `quick_action`; `core/quick_plans.py`), `core/issue_actions.py` the issues it files and changes (kind
  `issue_action`), which the desktop app carries out (`issues.py`, `main/issueActions.ts`), and
  `core/land.py` lands the work without one: a merge or a push into the base (`landing.py`: the base
  chosen and what landed, `chat_bases` and `chat_landings`). `core/conflicts.py` starts the merge of a
  base that conflicts in the chat's worktree and has an agent resolve it (`chat_resolutions`);
  `core/unfinished.py` holds back what follows a turn meanwhile. `core/move.py` merges, rebases and
  cherry-picks between any two branches, worked out on objects first (`git.replay`).
  `branch_flow.py` says where chats start and land and where releases go (`branch_flows`); `core/branch_flow.py`
  changes it and opens a release's pull requests.
  `core/pull_watch.py` asks the host how the checks of each chat's pull request stand (`hosts.pull_checks`;
  `pull_checks.py`: `chat_pulls`, `pull_commits`), and `/api/state` carries it; the app's
  `main/serviceChecks.ts` reads it there.
  `core/outcome.py` sums a chat up: how it ended, its repositories, checks and next step.
- `skill_overrules` (`automation.py`): where the profile wins over a skill (`skill_lines.py`)
- `approvals.py`: what an agent may do without asking (`level`, pinned per step in
  `step_permissions`), and the decisions of kind `permission` a stopped turn asks the owner;
  `permissions.py`: the levels and the deny list, which each provider turns into its options.
- Schema changes are additive: new tables in `SCHEMA`, new columns in the `*_ADDED` lists.

## Agents talking today

- MCP server `orch` (`mcp_server.py`): `spawn_agent`, `send_message`, `wait_for_agents`,
  `list_agents`, `request_decision`, board tools.
- Only the orchestrator and lead roles get it (`runner.py`: `mcp=mcp_server(agent) if
  role.lead else None`). Workers cannot message anyone.
- `send_message` queues a turn on the target. A parent learns results from an automatic
  `[orch notification]` turn (`notify.py`) or from `wait_for_agents` (`core/delivery.py`).
- Scope: `core/access.py` `Caller` (own project only; `lineage` for ancestors).

## Worktrees, roles, models

- Worktree per agent by default (`core/dispatch.py` `create_agent`, `git.py` `add_worktree`);
  `share_worktree_with` shares the `cwd` with no record of who owns which paths.
- Roles: `roles/*.md`, overridable in `<project>/.agents/roles/`, `.orch/roles/` and
  `.claude/agents/`, then `~/.agents/roles/` (`roles.py` `load`). What an
  agent loads: `loadout.py` `resolve`.
- Model and effort: `settings.py` `resolve`, keyed by tier (orchestrator, lead, worker) and
  provider, with the role's `model` as the last resort.

## Where M1 and M2 plug in

- Messages table: `store.py` `SCHEMA`, beside `deliveries`.
- Worker messaging tools: give workers the MCP server (`runner.py` `execute`), cut its tools
  per caller in `mcp_server.py` `main`; sibling scope beside `Caller.own`.
- Delivery at turn start: the `prompt=` line in `runner.py` `execute`, claimed like
  `notify.py` `_begin`; a new run kind in `Store.may_start` for idle recipients.
- Blocking delivery: modelled on `wait_for_agents`.
- Team awareness: `runner.py` `system_prompt`.
- Ownership: store owned paths (`AGENTS_ADDED`), enforce with a PreToolUse hook like
  `memory_guard.py`.
- Per-role models: a role layer in `settings.py` `resolve`.
- Workflows (M2): files found like roles, chosen in `core/dispatch.py` `lead`/`spawn`.
- Skill routing (M2): a per-agent loadout key; today skills come from the `project` setting
  source and the `Skill` tool.
