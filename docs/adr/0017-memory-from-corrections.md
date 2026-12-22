# ADR 0017: How a correction is recognised, and where a learned memory lives

**Status:** accepted, 2026-12-22

## Context

A correction you give twice suggests a memory, with your words as evidence, for this project or
all projects, and nothing is saved without your OK (spec item 21,
[ADR 0015](0015-reviewed-design.md)). That leaves open how a message is recognised as a
correction, how two are found to say the same, and where the project's file goes: ADR 0015 says
`.knowledge/`, while project memory is in `.agents/memory/` ([ADR 0005](0005-memory-format.md)).

## Options

Recognising and comparing:

1. **Ask a model about each message.** It would see through rewordings. It costs tokens and time
   on every message, needs a provider that is signed in, and sends each message once more.
2. **Leave it to the agents.** Leads propose from corrections already (`propose_memory`), but an
   agent does not see the other chats, where the first correction was given.
3. **Rules on the words**, in the service: openers ("no, ..."), negations ("not", "stop") and
   the words wanted or not wanted.

Where the project's file goes:

1. **`.agents/memory/`**, with the rest. It is not where the reviewed design puts it.
2. **Move all project memory to `.knowledge/`.** Existing projects would need a migration, and
   plain Claude Code sessions new imports.
3. **A memory location of its own, `.knowledge/learned/`**, in the format of the others.

## Decision

- **Rules on the words** (`services/agentd/src/agentd/corrections.py`). A correction becomes its
  words, each marked wanted or not wanted. Two say the same when they share most of the shorter
  one's words and enough of the longer one's, and neither wants what the other does not. The
  rules prefer missing a correction to suggesting a wrong one.
- **When a turn ends,** the owner's messages it took are read from the chat's record. Only
  what was typed in the app or the dashboard counts, marked when it is sent (`run_meta.typed`):
  agents run the command line and `cuadrilla chat` without a sender too. A message with an
  `<untrusted-data>` block is left out, so a pull request comment can't become the owner's words.
- **One suggestion.** A correction suggested once is not suggested again, whatever the answer. It is
  marked before its card is recorded, so that two turns ending together make one card; a service
  that dies in between loses that suggestion, which is accepted.
- **The secret check comes first,** on the whole message, before a correction is stored. It is
  stricter than memory's own: a missed correction costs nothing.
- **A fourth memory location, `learned`,** at `.knowledge/learned/`. On the same subject it wins
  over project memory and loses to private memory: they are the owner's own words, given twice.
  All projects still means user memory.

## Consequences

- It costs no tokens and works offline, with any provider.
- English only, and a rewording that shares few words is missed ("use pnpm", then "stop running
  npm install"). A lead can still propose those.
- Corrections sent with the command line are not seen.
- Corrections given in different projects are not compared.
- The curator owns `.knowledge/` but is told to leave `learned/` alone.
- Older versions do not read `.knowledge/learned/`; its files are left as they are.
