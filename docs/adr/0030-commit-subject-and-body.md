# ADR 0030: A commit has a subject and a body

**Status:** accepted, 2026-12-29. Changes one point of [ADR 0027](0027-markdown-drawn.md): a
commit's body is drawn as Markdown.

## Context

Agents wrote a commit's message as one long line, or a long first line with the body run together,
so the commit graph was hard to read. ADR 0027 showed commit messages as written, all of them. The
owner asked for a short subject, a body that says why, and that body drawn as Markdown (#728).

## Decision

- **The form** is git's own: a subject of at most 72 characters in the imperative, a blank line,
  and a body that says why. Co-author lines stay at the end.
- **Agents are told, not stopped.** The worker's and the tester's role prompts say it, and so does
  the Workflow section of an agent that commits. On Claude Code a hook also warns the agent of a
  longer subject (`commit_guard.py --subjects`), and the commit goes ahead: a long subject is a
  flaw to reword, not a reason to lose a commit. Other programs have the prompt alone.
- **The app keeps the two apart.** Both commit boxes have a line for the subject and a field for
  the body. The graph's rows show the subject, as written. A commit's details show the body as
  Markdown, with the rules of ADR 0027 (no HTML, images from https only).

## Consequences

- A body written as plain text may hold a character that Markdown reads, such as a `*` or a line
  that starts with `#`. It then shows as GitHub would show it in a comment, not as `git log` does.
- The guard reads the subject from the command, so it misses a message that comes from a file or a
  variable.
