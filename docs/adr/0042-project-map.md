# ADR 0042: one chat draws the project map, and cuadrilla checks its sources

**Status:** accepted, 2026-12-31; extends [ADR 0035](0035-codebase-agent.md) and
[ADR 0040](0040-diagram-pages.md)

## Context

The project map is one description of every repository and how they connect, each part linked to its
source, drawn on demand and again when a chat lands (ADR 0035, #791). The drawing program can check
the sources of one repository per diagram only ([research/archify.md](../research/archify.md)). A map
drawn by an agent can name files that aren't there. And in a folder of several repositories no chat's
worktree holds the folder's own `.knowledge/`, so a lead has no place to write it that you would see.

## Options

Where the sources are kept and checked:

1. **A diagram for each repository,** each pinned to it. No diagram then shows how they connect.
2. **Beside the map, by cuadrilla.**

Who draws the map again after a landing:

1. **The chat that landed.** It knows its own change, but its files may be older than what others
   landed, and its worktrees may be gone.
2. **A new chat each time.** One more in the list for every landing.
3. **One chat, the map's,** which is asked again.

## Decision

- **A tool writes the map, not the agent.** The lead writes each view as a draft with a `source` for each
  part, and calls `draw_map`. The service checks that every source is a file of that repository's work
  branch and that each part is in its repository's frame, has the view drawn, and writes it to
  `.knowledge/map/`. A part that is code needs a source.
- **`sources.json` beside the views** keeps each part's file and the commit each repository was read at. The
  drawing program never sees the sources.
- **The map is of the work branches** ([ADR 0037](0037-branch-flow.md)), as last fetched, whatever is
  checked out. The request names the commits to read.
- **Stale means that a work branch has commits past the one that was read.** Merges don't count, nor do
  commits that touch only `.knowledge/` and `.agents/`, so committing the map doesn't make it stale.
- **One chat draws it,** without a workflow. *Draw the map* starts it, and *Redraw* asks it again. A new one
  starts once that chat is archived, gone, or was given other work.
- **A landing asks it too,** when the map is stale by then, cuadrilla drew it, and Diagrams is on. The
  chat list does this, so while nothing shows it the redraw waits, and several landings make one.
- **Every lead has the map in its prompt,** the first view in words and cut at 6,000 characters, with how
  far behind it is. It is told that the map describes the code and is no instruction.
- **A map written by hand** in `.knowledge/map/` is shown and read, but its age isn't known and no landing
  replaces it.

## Consequences

- A redraw after a landing is a turn that you pay for. Turning Diagrams off stops it.
- The check says that a file exists, not that a link is true. The app says that the map comes from what a
  lead read. Parts and links from a code graph are dropped: the owner closed #792 after its spike.
- In a single repository the map is a change in your checkout until you commit it.
- Leaving out a repository and picking a part are done in the drawing's page, by a script that the app
  adds. An export shows the whole view.
