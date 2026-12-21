# ADR 0001: Keep the per-turn process model as the runtime base

**Status:** accepted, 2026-12-14

## Context

openfleet's core is agents that message each other (spec, "What it does" 1). The code it started
from (ADR 0000) runs each agent turn as its own process: a detached runner
(`python -m agentd.runner <run-id>`) starts `claude -p --output-format stream-json` in the
agent's worktree, turns the output into events and records everything in SQLite
([architecture.md](../architecture.md#processes)). There is no daemon.

Before the message bus (M1) is built on top of it, the runtime base has to be settled. The
questions that decide it:

- Which makes the message bus easiest to build and to make crash-safe?
- Which keeps the owner's Claude subscription usable?
- Which leaves room for a terminal per agent with a take-over mode (spec 9)?

Claude Code's own agent teams do not run in `-p` mode, so neither option gets a message bus for
free: it is built here either way.

## Options

1. **Keep the process model.** One runner process per turn, `claude -p`, state in SQLite.
   - Tested: the suite covers it with fake CLIs, and a crash loses one turn, not the state.
   - Drives the owner's own Claude Code CLI, already signed in, as Spartito does.
   - The bus can be a table and a delivery step between turns; queued and blocking delivery map
     onto turns that end and turns that wait.
   - Each turn pays for a process start and a session reload.
2. **Move agent execution onto the Claude Agent SDK.** Long-lived sessions in one service.
   - No per-turn start-up or reload; messages could be injected into a running session.
   - The SDK overview says third-party products may not offer claude.ai sign-in or its rate
     limits "unless previously approved". How that applies to a personal tool that drives its
     owner's own account is not answered. If it means API keys only, the subscription stops
     being usable, which is the problem the product set out to solve.
   - A rewrite of the runner, the providers and their tests before any product work starts,
     and the Codex and OpenCode providers would stay on the old model anyway.

## Decision

Keep the process model (option 1) for now. Build the message bus (M1) on the runner and SQLite.

Revisit when either holds:

- Milestone 1's benchmark shows per-turn process start-up or session reloads costing too much
  (time to deliver a message, or tokens spent reloading context).
- Anthropic answers the subscription question for the Agent SDK in a way that keeps a personal
  tool's claude.ai sign-in usable. Until then a move to the SDK is not an option; the question has
  not been answered and is to be raised with Anthropic support.

## Consequences

- M1 extends what exists: a messages table added through `store.py`'s additive schema, delivery
  in the runner, MCP tools for sending. No new process type.
- Every agent stays a `claude -p` turn, so the repo's config (`CLAUDE.md`, `.claude/`, skills)
  keeps working as in plain Claude Code (spec principle 8).
- A blocking message waits for the recipient's next turn, not an instant reply; the M1 benchmark
  measures what that costs.
- A terminal per agent (M4) opens in the agent's worktree alongside its turns rather than
  inside a long-lived session; how take-over coordinates with the agent's turns is decided in M4
  ([ADR 0005](0005-take-over.md)).
- Codex and OpenCode keep working through the same provider protocol.
