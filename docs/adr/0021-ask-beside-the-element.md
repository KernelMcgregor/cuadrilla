# ADR 0021: What to change about a picked element is asked beside it

**Status:** accepted, 2026-12-24; extends [ADR 0015](0015-reviewed-design.md)

## Context

Picking an element in the Preview tab (#56) attached it to the chat's composer and opened the Chat
tab: you wrote there, away from the page, and the message went to the chat's lead. The approved
design of the tab (`docs/design/07-tab-preview.png`) asks "Say what to change about this…" beside the
element, with **Send to renderer**.

## Options

1. **Keep the composer.** The message can carry other attachments, but you lose sight of the
   element, and the lead has to pass it on.
2. **A box beside the element that fills the composer.** The design's look, with a second place to
   press send.
3. **A box beside the element that sends.**

## Decision

Option 3, as designed. The words and the element go in one message to the agent of the page's
worktree that owns the element's file, else the one that opened the page, else the one at the top
of the worktree. The button names it. You stay on the page.

The page is a native view above everything the window draws, so while the box is open a still of
the page, taken as you picked, stands in for it. A second native view for the box was the other
way: it would need its own page, theme and focus for one text field.

## Consequences

- The page stands still while you write.
- A message with an element and other attachments is no longer possible in one go.
- Spec item 10 says where the words go.
