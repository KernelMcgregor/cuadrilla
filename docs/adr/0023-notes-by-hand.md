# ADR 0023: A memory you write by hand

**Status:** accepted, 2026-12-24

## Context

Until now an entry of memory began with an agent's proposal or a correction, and a card asked you
before it was written ([ADR 0017](0017-memory-from-corrections.md)). The approved design of the
Memory view (`docs/design/` 19 and 26) also has **Add note**: you write one yourself.

## Decision

- **No card.** The card is there to get your OK for words an agent chose. A note is your own
  words, sent from the app, so saving it is the OK. Its provenance is the owner's, and its origin
  says "owner, added by hand". The caller can set neither.
- **The same checks** as any other write: no secrets, no text that starts another entry.
- **Project, user or private memory**, as you pick. Never learned memory, which holds only what
  came from your corrections.
- **A topic file of its own, `notes.md`**, so notes are easy to find and to edit by hand.
- **Update on write**, as for a card: a note with the title of an active entry in the same place
  takes over from it, and one that says what an entry there says already only marks that entry as
  still valid.

## Consequences

- Agents can't use it to skip the card: it is the service's local route, not an MCP tool, and the
  rules for agents stay as they are.
- A note that repeats an entry keeps that entry's title and kind, not the ones just typed; the
  view then shows that entry.
