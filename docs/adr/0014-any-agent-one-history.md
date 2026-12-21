# ADR 0014: Any agent, any model, one history

**Status:** accepted, 2026-12-21

## Context

openfleet runs Claude Code, Codex and OpenCode behind one provider interface
(`providers/base.py`, docs/providers.md). The owner wants to pick any program and model for a
chat, Cursor and Gemini included, and to see every past chat whatever ran it. The programs keep
their own session files, each in its own folder and format, and not for long: Claude Code deletes
session files older than 30 days by default (its `cleanupPeriodDays` setting).

## Decision

- **More programs through the same interface.** Cursor's `agent` CLI and Google's `gemini` CLI
  become providers: both have a headless mode with streamed JSON events and resume by session.
  Cursor's can be turned off by a team admin; the provider reports that.
- **Models from OpenCode.** DeepSeek, Grok and the other providers OpenCode reaches (through
  models.dev), local models too, are used through the OpenCode provider. The service lists the
  models connected there.
- **A model per chat and per agent.** The composer picks program, model and effort; the folder's
  defaults live in Settings, and only installed, signed-in programs are offered.
- **openfleet keeps the record.** Every message, reply, tool use and team message is stored in
  openfleet's own database in one shape for every program, kept until you delete it, and
  searchable. Reopening a chat resumes the program's session when it still exists; otherwise a new
  session starts from a summary of the chat's record.

## Consequences

- History no longer depends on any program's retention.
- A provider that cannot resume still works: every turn after the first starts from the summary.
- The record grows the database; archiving (M7's work on state) covers its size.
