### Added

- **Draw the map** in the Map view: a chat reads every repository of the project and draws one diagram of
  their parts and how they connect, in `.knowledge/map/`. Each part is linked to its file, which is
  checked against the code first ([docs/capabilities.md](docs/capabilities.md#the-project-map)).
- The map says how many commits it is behind each repository's work branch, with **Redraw** beside it. It
  is drawn again by itself once a chat has landed.
- Click a part of the map, or find it by name, to see what calls it, what it calls and the chats that
  changed it, to open its file or to ask about it. Untick a repository to leave it out.
- The lead of every chat reads the map, and knows when it is stale.
