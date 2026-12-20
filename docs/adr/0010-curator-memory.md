# ADR 0010: The curator hands memory candidates to its lead through its report

**Status:** accepted, 2026-12-19

## Context

Memory is written from your corrections and answers, and you choose the scope (spec item 6).
Workers list candidates in their report's `memory` field, a lead or the orchestrator proposes
them with `propose_memory`, and each turn that ends done adds a line to the project's daily
log (`.agents/memory/log/`). Nothing consolidates the log and the reports: a correction you
gave twice stays two log lines and two report candidates until a lead happens to propose it.

The `curator` role already runs at the end of a task (`finish.curator`) to keep `.knowledge/`
up to date. It is not a lead and has no shell, and `propose_memory` refuses any agent that is
not a lead.

## Options

1. **Give the curator `propose_memory`.** Each card would be the curator's, so your answer
   would start a curator turn, after the curator has usually finished and may have been
   cleaned up. Duplicates would rest on the model's judgement alone.
2. **The curator reports candidates and its lead proposes them.** Keeps the rule that only a
   lead proposes, but the lead spends a turn copying the report into tool calls, and may not.
3. **The curator reports candidates and the service records the cards for the agent that
   started it.** Its system prompt gets the material (the day's log and the task's report
   candidates, repeats grouped, held ones left out); its report gets a schema with a `memory`
   field; when its turn ends done, a step of `run_ended` records one card per candidate for its
   parent, leaving out repeats, what an active entry says and what an open card asks.

## Decision

Option 3. The curator proposes nothing itself and gets no new tool. The cards are its
parent's, as the lead's own proposals are, so the answer reaches an agent that is still at
work; the card and the entry's origin name the curator. The service checks every candidate
as `propose_memory` does, treats any provenance other than `agent` as `untrusted`, and
proposes a run once.

The issue asked for a step "after a merge". The service does not see merges, so the step runs
whenever a curator does: before the pull request (`finish.curator`), or when a lead or the
orchestrator starts one on demand.

## Consequences

- A repeated correction reaches you as one card, without a lead turn.
- The curator's final answer changes from prose to `curator.schema.json` (`summary`, `memory`).
  A project that overrides the curator role keeps its own `output_schema`.
- A candidate the curator marks `agent` keeps its recommendation, as a lead's does: the label
  is only as honest as the curator, which reads reports that may quote untrusted text. This
  is accepted. The card names the curator as the one who quotes, nothing is written without
  your answer, and the owner's own provenance is never the curator's to give.
- Only an agent of the `curator` role proposes this way: a role of another name that keeps
  the knowledge base gets no memory section and records no cards.
