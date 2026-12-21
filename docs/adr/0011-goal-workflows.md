# ADR 0011: The goal is better agent workflows, not token savings

**Status:** accepted, 2026-12-20

## Context

The project began as a way to stop one long session from re-reading half a million tokens every
turn. The plan carried that origin: M0 asked for token baselines on OpenTicker (#7), and the M1
and M2 gates (#50, #57) passed or failed on token cost against them.

The goal has since changed. openfleet is a tool for working with agents: one that builds on
Claude Code and brings together what research shows works but no single tool combines, such as
agents that message each other, a lead per task, worktrees, routed skills, memory, plan review,
and Git, terminals and a browser in one place. Its measure is how much work you can hand off,
and how well it comes back, not how few tokens it spends.

## Decision

- Saving tokens is not a goal. Token spend stays visible (the ledger, spec item 12) so you stay
  in control of it, but no gate passes or fails on beating a token baseline.
- #7, the token baseline, is dropped.
- The gates judge the workflow on real work: does the task finish, how good is the result,
  how often did you have to step in, did agents overwrite each other. Tokens are recorded from
  the ledger; a run far above its task's estimate is worth a look, not a failure.

## Consequences

- M0 finishes with #84 alone; #50 no longer waits on #7.
- #50 and #57 are rewritten as real-work gates. #59, #63 and #64 (a week of real work) already
  fit. #62 keeps its limit on what memory adds to a spawn prompt: a budget for one feature, not
  a goal for the product.
- Principle 4 (the strong model for decisions, the cheaper one for volume) stays: it is about
  putting each model where it does best.
