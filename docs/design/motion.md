# Motion

Approved by the owner on 2026-12-29 for M12 (#721, #730). Quick, small and purposeful: things move
to show where they came from and where they went. Nothing waits on an animation; input works at
once.

| Token | Value |
| --- | --- |
| Fast | 120 ms |
| Base | 200 ms |
| Slow | 320 ms |
| Ease out | `cubic-bezier(.2, .8, .2, 1)` |
| Ease in-out | `cubic-bezier(.4, 0, .2, 1)` |

| What | How it moves | Time | Easing |
| --- | --- | --- | --- |
| Switch view or tab | Content fades and rises 6 px; the tab underline slides to the new tab | 200 ms | out |
| Open a details pane | Slides in from the right edge 24 px and fades; the list keeps its place | 240 ms | out |
| Close a pane, Esc | Reverse of opening, quicker | 160 ms | in |
| Popover, menu, Land | Scales from 96 % at its anchor and fades | 160 ms | out |
| Dialog | Backdrop fades; the dialog rises 8 px and fades | 200 ms | out |
| List item added | Fades in and grows from 0 height | 200 ms | out |
| List item removed | Fades out, then the gap closes | 160 ms + 160 ms | in-out |
| Fold or unfold a turn group | Height animates; the chevron turns 90° | 200 ms | in-out |
| Agent status changes | The dot cross-fades colour; a live dot pulses every 2 s | 320 ms | in-out |
| Inbox count, tab counts | The number rolls to its new value | 200 ms | out |
| Edits streaming in | New lines fade in from the green tint | 320 ms | out |
| Toast | Slides up 8 px and fades; leaves the same way | 200 ms | out |
| Guide step | The spotlight moves to the next element; the card follows | 320 ms | in-out |

**Reduce motion** (the Mac's setting, or Settings › Appearance): no movement or scaling, only
fades of 120 ms. The live dot doesn't pulse.

## Where the app differs

On purpose (#759), as #730 let things that close go at once so that nothing waits:

- A view or a tab's content comes down 6 px, not up: from below it would make its box scroll. The
  Preview only fades, as its native page is placed where the panel is when it opens.
- What closes is gone at once, except a list's details pane, a removed row and a count's old number,
  which leave a picture that takes no input. A list that empties, or shows other rows altogether,
  goes at once too.
- An added row fades in at its full height while the others slide to make room.
- There are no toasts: the app reports errors only, inline.
- The live dot dips to 35 % and back in 320 ms, then rests until the 2 s are over, and all of them
  dip together (#857). At rest nothing is drawn: 1 or 12 dots make the app draw 10 frames a second
  on average, with 0.2 % of a processor in the GPU process. A pulse that never rests draws all 60,
  with 0.9 %. (Electron on a Mac, GPU on, a 1440 × 900 page drawn offscreen at 60 frames a second
  for 12 s, `app.getAppMetrics()`; the figures are on #857.) A live dot is an agent's, a chat's or a run's; the service's and a terminal's are
  still.
- An edit comes whole once its agent has made it, so what fades in is the text of its added lines,
  on a tint that is there at once: in a conversation that shows them, and in the Changes tab, which
  reads a file's diff again while agents work. Of more than 100 new lines, the first 100 fade.
