# ADR 0027: Text that is Markdown is drawn as Markdown

**Status:** accepted, 2026-12-26. [ADR 0030](0030-commit-subject-and-body.md) changes one point:
a commit's body is drawn as Markdown.

## Context

An issue's description showed `**word**` and a table's pipes as characters. Agents' replies had a
small Markdown reader of our own, a plan's lines and review comments another that knew only code
and bold, and every other view none. The owner's rule (#665): text that is Markdown is rendered as
Markdown.

## Decision

- **The source decides, not the characters.** GitHub, GitLab and Linear bodies, agents' messages,
  plans, memory, descriptions and `.md` files are Markdown by definition; titles, branches,
  commits, paths, logs and terminal output are not. So a literal `*` is never a guess: where the
  source is Markdown it is written `\*`, as on GitHub. The list is in the
  [spec](../spec.md), item 27.
- **One component**, `Markdown` in the desktop app's `design/`, on `react-markdown` with
  `remark-gfm` and `remark-breaks` (all MIT). It replaces both of our own readers. It has a form
  for a part of a line, such as a plan's step or a card's description, where nothing starts a
  block: "2. Build" keeps its number.
- **Line ends** are GitHub's: a break in a message or a comment, a space in a file or a plan.
- **No HTML.** A tag or an HTML comment shows as written. GitHub hides them, but an agent reads
  the same text, so what is in it should be in front of you too (principles 7 and 11).
- **Links** open in the default browser, only `http`, `https` and `mailto`, with the address as
  the tooltip. The main process checks the address again, and the window itself never navigates.
  A relative link shows its words: the app has no page for it.
- **Images** load from https only, without a referrer; any other shows its alternative text. The
  page's content policy says the same.

## Consequences

- Opening an issue or a comment with an image asks that image's server for it, which then sees
  your address and that you opened it. GitHub's own pages hide that behind a proxy; ours don't.
- Bots' comments that rely on HTML (`<details>`) show their tags.
- In a plan's review a table or a quote is one block, so a comment on it quotes its first line. A
  fenced block's lines still take a comment each.
