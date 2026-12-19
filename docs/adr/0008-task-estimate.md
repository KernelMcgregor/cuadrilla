# ADR 0008: A task's estimate is a USD amount its lead records

**Status:** accepted, 2026-12-18

## Context

The token ledger (#35) flags expensive patterns. #135 asks for a flag on a task that spent more
than it was estimated to cost. The lead's sizing (#46, the `lead-task` skill) chooses one worker
or two to three, and records no number, so the ledger had nothing to compare a task's spend with.

## Decision

- **What:** an estimate in USD for the whole task, every agent in it included. The ledger already
  counts a task's spend in USD (`cost_usd`), and the weekly limit is also in USD.
- **Where:** a nullable `agents.estimate_usd` column on the task's root agent, the agent the
  ledger rolls the task up to (`core/ledger.py`). The column is added like every other one
  (`AGENTS_ADDED`).
- **Who sets it:** the lead, with the lead-only MCP tool `set_task_estimate(usd)` after it sizes
  the task, as the `lead-task` skill tells it to. The owner can set, show or remove it with
  `openfleet estimate AGENT [AMOUNT] [--clear]`.
- **The flag:** `task_estimate`, for a task that isn't archived and whose reported cost is more
  than its estimate.

## Options not taken

- **Tokens instead of USD:** Codex turns would count, but leads think about cost in the same
  unit as the weekly limit and budgets, and tokens of different models cost different amounts.
- **A fixed amount per size (small, large):** no input needed, but too coarse to flag anything
  useful.
- **Leave #135 blocked:** the panel would wait on a prerequisite that is small enough to build
  here.

## Consequences

- Codex turns report no cost, so a Codex-only task is never flagged. The same holds for the
  weekly limit.
- Every lead's tool listing grows by one short tool.
- A task with an estimate but no recorded spend has no ledger row yet; the estimate shows once
  it spends.
