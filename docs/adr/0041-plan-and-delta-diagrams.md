# ADR 0041: the lead draws its plan and what changed, and cuadrilla compares

**Status:** accepted, 2026-12-31; extends [ADR 0035](0035-codebase-agent.md) and
[ADR 0040](0040-diagram-pages.md)

## Context

With Diagrams on, a chat should have a diagram of its plan and one of what it changed (#790). A lead in
plan mode may write no file. The program can compare two descriptions, but its page draws moved parts
over each other, and it compares what an agent wrote, not the code: in the spike it left out a part that
the work had changed ([findings](../research/archify.md)).

## Options

Who draws:

1. **A turn of its own that cuadrilla queues** after the plan and after the work. Certain, but each costs
   a turn, also in a chat that changed one line.
2. **The lead, in the turn it is in,** because its brief says so.

How what changed is found:

1. **The lead marks the changes itself.** One description, and nothing to hold it against.
2. **cuadrilla compares two descriptions,** and checks the result against the Git diff.

## Decision

- **The lead's brief asks for both,** the plan as it is about to hand one over and what changed in the
  last work of the chat. Nothing enforces it.
- **cuadrilla writes the description** that the lead gives `draw_diagram`, only as a `.json` file in the
  chat's own task folder. So a lead that may change nothing still draws.
- **The program's list of differences is used, not its page.** Its statuses go onto the description of
  the project as it is now, with what was removed added back.
- **Git has a say.** A part names its files; one whose files changed is marked, whatever the descriptions
  say, and the lead is told of the changed files that no part names.
- **Plan diagrams** (every time, large tasks, never) is kept with the automation profile, beside its
  dials as the merge branches are: it makes no profile Custom, and a preset doesn't reset it. What
  you set for all projects then holds in a project that has a preset of its own.
- **The files are treated as the written plans beside them:** cuadrilla leaves the task folder out of the
  commits it makes. This narrows ADR 0035's "versioned with the work": they are once you or an agent
  commits them.

## Consequences

- A lead can forget to draw. The app then says that what changed isn't drawn yet, and you can ask for it.
- After a parallel block at the end of a workflow the lead has no turn, so nothing is drawn by itself.
- What changed costs the lead two descriptions, one of which can be its plan or the project's map.
