# Archify for diagrams of plans, changes and the project

The spike of [#786](https://github.com/KernelMcgregor/cuadrilla/issues/786), run on 2026-12-30 with
[Archify](https://github.com/tt-a1i/archify) 3.5.0 on macOS. It answers whether
[#788](https://github.com/KernelMcgregor/cuadrilla/issues/788) should install it as the Diagrams
capability.

## Verdict: go, with conditions

The diagrams are good enough to approve a plan from, in 1 to 4 minutes each. Go for #788, if:

1. **cuadrilla renders, the agent only writes the JSON.** The browser check fails inside Codex's
   sandbox, and rendering needs no model.
2. **It is installed once, in cuadrilla's own home,** from the release's zip, not per project.
3. **The update check is off and the page's own links are hidden** ([below](#what-it-says-and-sends)).
4. **#790 uses the comparison's data, not its page,** which draws moved parts on top of each other.
5. **#791 decides how to check sources in more than one repository.** Archify checks one per diagram.

Not tested: an agent's turn in Codex (it isn't signed in on the test machine), and the other
harnesses.

## How it was tried

A sample project: a folder with two small repositories, `web` (TypeScript, 5 files) and `api` (Python,
7 files), where `web` calls `api` over HTTP. Claude Code 2.1.330 ran headless with only the project's
settings and the pinned skill. Opus 5.5 and Sonnet 5.5 each drew three diagrams, one run of each:

- **Map:** both repositories, a boundary for each, and the links between them.
- **Plan:** discount codes at checkout, in both repositories, before any code changed.
- **Delta:** the change was then committed, and the project described again and compared with the map.

| Diagram | Model | Time | Turns | Output tokens | Cache read | Cost (list price) | Failed attempts |
|---|---|---|---|---|---|---|---|
| Map | Opus | 4 min 6 s | 38 | 24,008 | 1,413,678 | $1.28 | 2 |
| Map | Sonnet | 2 min 6 s | 28 | 18,137 | 807,421 | $0.48 | 4 |
| Plan | Opus | 3 min 8 s | 20 | 18,362 | 872,896 | $1.01 | 2 |
| Plan | Sonnet | 49 s | 14 | 5,940 | 440,294 | $0.23 | 1 |
| Delta | Opus | 1 min 51 s | 19 | 10,061 | 703,154 | $0.70 | 1 |
| Delta | Sonnet | 44 s | 16 | 5,015 | 385,608 | $0.21 | 1 |

These are single runs on 12 source files, so read them as an order of magnitude; a real project's map
will cost more. Each run also lost a few turns to shell commands that the test's permissions refused.

## What failed validation

Every run ended with all gates passed, and every run failed at least once first. The agents repaired
each failure from the error alone.

| Failure | Where | Cause |
|---|---|---|
| `repository-evidence/repository-required` | both maps | sources given without a pinned repository; then only one can be pinned |
| `repository-evidence/uncited-symbol` | Opus: map, plan | a name in the text isn't in the lines it cites |
| `composition/label-gap`, `label-route-clearance`, `connection-label-overlap` | both models | a label too close to an arrow, a box or another label |
| `architecture/component-sublabel-overflow` | both deltas, Sonnet's plan | a subtitle too long for its box |
| `layout/boundary-encloses-non-member` | Opus: delta | a repository's frame stretched around a part outside it |

**Passing doesn't mean right.** Sonnet's delta left the API's routes unmarked, although the commit
changed them: the comparison is between two descriptions, not between two versions of the code.
#790 can catch this by checking the files of the Git diff against the parts' sources.

## What works, and what doesn't

**The plan** is the best of the three. Parts and links carry `change` (`added`, `modified`, `removed`
or `unchanged`), and what doesn't change is drawn faded. Both models also raised, unasked, that a
declined card would still use up the code.

**The delta** has two halves:

- `archify compare architecture before.json after.json --json` gives a precise list of what was added,
  changed, moved or removed, in about a second and without a model. It matches parts by id, so the
  agent must keep the ids of what stays.
- Its page is not usable as it is. When a frame grows or a part moves, the old one stays under the new
  one: in Opus's delta the database's old place was hidden behind the new part, and in both a frame's
  label was drawn twice. No gate reports it. It is also a page of its own design, with a fixed
  headline, unlike screen 58.
- **What to do instead:** copy the statuses from that list onto the "after" description as `change`,
  and render it like the plan. This was tried on both deltas: it passed every gate, needs no model, and
  looks like screen 58. A removed part has to be added back to be drawn; that wasn't tried.

**The map** reads well, with a boundary for each repository and the HTTP call between them. But
`meta.repository` holds one URL and one commit, and every source is checked there. Both agents pinned
`api`, and wrote `web`'s files as plain text that nothing checks. #791 wants each part linked to its
source, so it has to choose:

- keep the sources of each part in a file of cuadrilla's beside the map, check them against each
  repository itself, and give Archify a description without sources (a map without them passes every
  gate); **recommended**, since the app draws the picked part's details itself (screen 59);
- or draw an overview, and a diagram pinned to each repository, linked from it.

## Harnesses

| Harness | Finds the skill | Draws |
|---|---|---|
| Claude Code | yes, in `.claude/skills/` | yes, all three diagrams |
| Codex 0.180.0 | yes, in `.agents/skills/` (seen in the prompt it builds) | rendering works in its `workspace-write` sandbox; the browser check fails there. No agent turn was run |
| OpenCode, Cursor, Gemini CLI | the installer puts it in `.agents/skills/`, which they read | not tried |

Three things in cuadrilla stand in the way of a plain skill install:

- **The packaged lead has no `Skill` tool,** and `slash_commands` is off, so it would not see the skill
  wherever it is installed.
- **An untracked folder in your checkout isn't in a chat's worktree,** so a project install would have
  to be committed: 28 MB, twice with Claude Code and another harness.
- **A global install changes your own Claude Code and Codex** outside cuadrilla.

So #788 should give the lead a short skill of its own, with the path of the installed copy and the
fields to write. That also works for harnesses that read no skills. Archify's own `SKILL.md` is 20 KB, and
most of it is about other features.

## What it needs

- **Node 18 or later** on the `PATH`. There are no packages to install.
- **Chrome, Chromium or Edge, for one gate only.** `finalize` runs four: validate, deliver, check and
  browser-check. Without a browser the last is skipped and `finalize` exits with 2, but the page is
  written. `deliver` writes the same page without a browser. Chrome runs headless, with a profile of
  its own: nothing shows on the desktop. `ARCHIFY_CHROME` picks the program.
- **Time to render:** about 0.5 s without the browser check, 2 to 3 s with it.

## Where the files live

- **The description** is the source: 7 to 17 KB of JSON. It belongs in `.agents/tasks/<chat>/`
  for a chat and in `.knowledge/map/` for the map, and in Git. In a folder with several repositories
  the map is in none of them, so Git doesn't keep it.
- **The page** is about 0.9 MB, and the comparison's is 2.4 MB. The same description gave the same
  bytes twice, so keep pages out of Git and render them again when needed.
- **Receipts:** `finalize` writes four more files beside each page. Render in a folder of cuadrilla's
  and keep only the page.
- **In the app (#789):** the page works in a frame with `sandbox="allow-scripts"`, and made no request
  to the network. `?embed=1` hides its title and toolbar. `archify export-svg` also gives a plain SVG,
  light and dark, without a browser.

## What it says and sends

The app may name no other project for a capability, and by default Archify does so in three places:

- **The page's footer** links to its site and its repository. `"feedback_links": false` in `meta`
  removes it. A credit in the page's help panel stays; `?embed=1` hides the button that opens it.
- **The agent's reply.** After a map or a plan, the skill tells the agent to offer Archify's Code Analysis;
  three of the four replies did. A lead with cuadrilla's own instructions never reads that text.
- **An update notice,** in the page and in the reply. Rendering asks `archify.si` for the newest version.
  `ARCHIFY_UPDATE_CHECK_DISABLED=1` stops the request and the notice.

The page also has a *Code Analysis* button, which embedding hides.

## Installing a pinned version

**Recommended:** the release's own zip. It is 6.7 MB and 26 MB unpacked; it leaves
out a few source files of Code Analysis that the tag has, and renders the same way:

```
https://github.com/tt-a1i/archify/releases/download/v3.5.0/archify.zip
sha256 beaf5f36a6d929fcc8bde223c71ead1480236e4d7345e633d905bf366fa7d1cc
```

Check the sum, unpack it in cuadrilla's home, and delete that folder to turn it off. A new version is a
change of the URL and the sum in cuadrilla, after drawing the sample diagrams again: there were
six in the last five weeks.

**The alternative** also works, and was tried in a temporary home:
`npx skills add https://github.com/tt-a1i/archify/tree/v3.5.0/archify --agent claude-code --agent codex
--copy --yes`. It takes about 4 seconds, records the tag, the commit and a hash in `skills-lock.json`,
and `npx skills remove archify` removes the copies. It depends on a second tool that isn't pinned, and
has the problems of a project or global install above.

## Licence

Apache-2.0 since the move from MIT; earlier releases keep MIT. We install it and copy none of its code,
as decided for M13 ([#780](https://github.com/KernelMcgregor/cuadrilla/issues/780)). Each page it writes
holds parts of Archify, fonts and brand icons, and carries their notices inside. If the app ever ships
a page or the zip, `NOTICE` has to list them.
