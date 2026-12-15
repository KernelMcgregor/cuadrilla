# ADR 0005: Take-over pauses the agent's turns in the store

**Status:** accepted, 2026-12-15

## Context

Spec 9 asks for a terminal for every agent with a take-over mode: the user continues the
agent's conversation interactively (`claude --resume <session>` in its worktree) and then
hands it back. ADR 0001 left open how take-over coordinates with the agent's turns.

Before this decision, `attach` refused only when a run was active and then exec'd the CLI. A
message that arrived during the interactive session started a headless turn on the same
session at the same time.

Turns start in two places, both inside one `BEGIN IMMEDIATE` transaction that calls
`Store.may_start`:
- message and compaction runners (`Store.take_turn`);
- notification runners (`notify._begin`).

Every waiting runner polls until `may_start` lets it go.

## Decision

- **A take-over is a row in a new table, `agent_pauses`.** It holds the agent, the time it
  was paused and who holds it (`cli`, `desktop`). The view shows it as `paused_by_user` and
  `paused_at`.
- **`Store.may_start` returns False for an agent with a pause.** That one check holds back
  messages, compactions (manual and automatic) and notifications. It is read under the same
  write lock that starts a turn, so no runner can slip past it. Waiting runners keep polling,
  so nothing queued is lost. After the hand-back the next poll starts the turns in their usual
  order, and the atomic status check that already prevents a turn from starting twice still
  applies.
- **Taking over is refused** in three cases:
  - while a turn is running (stop it or wait);
  - when the agent has no session yet;
  - when someone already holds it.

  The check and the insert are one transaction. Queued (waiting) turns do not block a
  take-over.
- **Handing back deletes the row.** These all hand back:
  - `attach`, when the CLI exits, by whatever exit; it forwards SIGHUP and SIGTERM to the CLI
    and waits for it rather than dying first;
  - the desktop app;
  - `openfleet handback <agent>`, which clears a pause left behind by a session that ended
    without handing back.

  Removing an agent drops its pause.
- **The routes and commands:**
  - HTTP: `POST /api/agents/{id}/takeover` pauses the agent and returns the attach command and
    its directory; `POST /api/agents/{id}/handback` ends the pause.
  - CLI: `attach` and `handback`.
- **The run-derived `status` does not change.** A taken-over agent with queued messages reads
  `waiting`, with `paused_by_user` saying why.

## Consequences

- A long take-over holds the parent too. A parent waiting for the agent (`wait_for_agents`)
  keeps waiting, because the agent's queued turns stay active.
- Runners of older versions do not know the table and would start turns during a take-over.
  Mixed versions are not supported while one is in progress.
- A runner that dies while it waits through a pause (a reboot, for example) is still failed by
  `Store.reconcile`, as before this change. The message is then reported as failed, not lost
  silently.
- A pause outlives a crashed driver until someone hands it back. The state shows it, and
  `handback` clears it.
