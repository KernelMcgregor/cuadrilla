# ADR 0025: More kinds of memory, and moving an entry

**Status:** accepted, 2026-12-25. Amends [ADR 0005](0005-memory-format.md).

## Context

The reviewed design of the Memory view (`docs/design/19-view-memory.png`) sorts memory into
Learned from you, Decisions, Conventions, Gotchas and Code map, and lets you say whom an entry
applies to. Entries had four types (`preference`, `feedback`, `decision`, `fact`), which can't tell
a gotcha from a place in the code, and an entry stayed in the location it was written to.

## Options

1. **Guess the kind** from an entry's topic file or words. No format change, but a guess shows a
   wrong kind with no way to correct it.
2. **Replace the four types** by the design's. Every stored entry would need a migration, and files
   are shared with older versions and other people's checkouts.
3. **Add three types**, `convention`, `gotcha` and `map`, and keep the four.

## Decision

- **Option 3.** Preferences and feedback show as Conventions, as both say how things are done. A
  `fact` says neither what goes wrong nor where something is, so facts keep a row of their own, shown
  only while there are some. Agents may propose the new types.
- **Applies to moves the entry** (`memory.move`) between a project's memory and the owner's, as it
  is. It is written in the new place before it goes from the old one. An active entry of the same
  title or text there refuses the move: which of two stays is the owner's to say. A private entry
  is never moved: it holds what was not to be shared. An entry kept from
  corrections comes back to `.knowledge/learned/`, never to plain project memory.
- **Why it was saved** names the chat and the day of each correction. They are looked up in the
  corrections the service keeps, by their words, and not written to the file: a chat's title is
  not for a committed file. On another machine the words alone show. The same words said for two entries show under both.

## Consequences

- An older version reads the new types and gives them to agents; it only refuses to edit such an
  entry, as it does not know its type.
- "Used by" says how many agents were given the entry. Whether it changed what they did is not
  measured, so the view does not claim it.
