# ADR 0006: What agents read of memory, and which entry wins

Amended by [ADR 0017](0017-memory-from-corrections.md):
a fourth location, learned, between private and project.

**Status:** accepted, 2026-12-16

## Context

Memory has three locations, user, project and private ([ADR 0005](0005-memory-format.md)).
Every agent should start a turn with what applies to it (issue #47), and when two locations say
different things about the same subject, the winner must be fixed in code: Claude Code's docs
say conflicting instructions are resolved arbitrarily by the model. The build plan sets the
order, private over project over user, "unless a user entry is marked global".

## Decision

In `services/agentd/src/agentd/memory_prompt.py`:

- **What an agent sees:** the active entries of user memory and, in a project, of its project
  and private memory. An entry with `paths` goes only to an agent whose owned paths it reaches,
  with skill routing's matcher; an agent without owned paths sees every entry.
- **Same subject:** two entries are about the same subject when their titles make the same id,
  the test `memory.flags` already uses for conflicts. Only the strongest location's are kept.
- **Order:** a user entry marked `global` first, then private, project, user.
- **Global:** a new optional field, `- global: true`, valid on user entries only (written by hand
  on another entry, it is ignored). The owner sets it by hand or through `memory.edit`; an
  agent's write never sets it.
- **The prompt:** a Memory section, one line per entry with its `last_validated` date, capped
  like an index (200 lines, 25 KB) and cut from the weakest end. The full text is read with the
  `memory_read` MCP tool, which every agent gets, workers included.

## Options not taken

- **Put every entry in and let the model choose:** the arbitrary resolution the build plan
  rules out.
- **Match subjects by body or by meaning:** bodies differ in wording; a model call per turn costs
  tokens and is not deterministic. Titles are what the owner names and `flags` shows.
- **The raw `MEMORY.md` indexes:** they hold no `last_validated` and cannot be routed by path.

## Consequences

- Two entries on one subject under different titles both reach the agent; the `[conflict]`
  mark does not catch them either.
- An entry that loses is not in the prompt, nor in `memory_read`: the agent sees one answer.
- Plain Claude Code sessions import the raw indexes (issue #219): user memory from
  `~/.claude/CLAUDE.md`, project and private memory from `.claude/rules/agents-memory.md`,
  which states this order in words, and the index marks a global user entry. There the order
  is an instruction the model follows, not code: Claude Code gives none between user and
  project instructions ([agents.md](../agents.md#in-plain-claude-code)).
