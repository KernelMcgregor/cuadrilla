# ADR 0005: Memory as Markdown topic files with a capped index

**Status:** accepted, 2026-12-14

## Context

Milestone 3 gives agents memory at two levels, project and user (spec item 6), plus a private
project level. Every agent reads it, a plain Claude Code session should be able to read it too
(spec principle 8), and the project level is committed, so people review it in diffs. Each entry
needs metadata: type, scope, source, dates, an optional expiry and `paths` glob, and a status
that links a superseded entry to the one that replaced it (issue #21).

## Options

1. **One file per entry with YAML frontmatter**, as Claude Code's auto memory does. Simple to
   parse, but a topic such as typography spreads over many files, and YAML needs a parser the
   service does not have.
2. **Rows in SQLite.** Easy to query, but invisible to plain Claude Code and to code review,
   and not in the repo (principle 10 keeps repo config in files).
3. **Topic files holding several entries**, each a `## <id>: <title>` heading, a `- key: value`
   list and a body, and a `MEMORY.md` index the service renders.

## Decision

Option 3, in `services/agentd/src/agentd/memory.py`:

- **Locations:** `~/.agents/memory/` (user, `ORCH_AGENTS_HOME` overrides the base),
  `<repo>/.agents/memory/` (project, committed), `<repo>/.agents/memory.local/` (private; it
  holds a `.gitignore` of `*`, so no change to the repo's own ignore file is needed).
- **Index:** `MEMORY.md`, one line per active entry, `- [Title](topic.md#id) type: summary`.
  The service owns it and renders it on every write; a write that would take it past 200 lines
  or 25 KB (Claude Code's own limits) is refused.
- **Update on write:** a body an active entry already holds refreshes that entry's
  `last_validated` instead of adding a duplicate; `replaces` marks the old entry
  `superseded by <file>#<id>` and drops it from the index. Entries are never deleted by a write.
  The owner deletes one with `remove` and edits one in place with `edit` (the memory API and
  command, issue #32).
- **Refusals before any write:** a topic that is not a plain lowercase name (or is `memory` or
  `log`), a file or directory that is a symbolic link, and text that looks like a secret. The
  build plan says the handler "strips" secrets; refusing is used instead, so the writer learns
  why and nothing half-redacted is kept.
- **Claude Code auto memory** is read as candidates only; promoting them is a later step.

## Consequences

- The files read as plain Markdown, in Claude Code and in review.
- Hand edits to topic files are kept; hand edits to `MEMORY.md` are overwritten on the next write.
- Secret detection is pattern-based: it catches the common key formats and `password=`-style
  assignments, not every secret.
