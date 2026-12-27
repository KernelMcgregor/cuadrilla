### Added

- The desktop app's Workflows view has a Skills and tools page: every skill with the harnesses that
  read it and what to watch for, each opened as a page, and the instructions, tools, MCP servers,
  hooks and roles of your agents ([apps/desktop](apps/desktop/README.md#skills-and-tools)).
- A role's Tools and skills offers the folder's skills as you type.

### Changed

- Settings opens Skills and tools instead of a skill list of its own. How often a skill was given to
  an agent and used no longer shows in the app; `GET /api/skills` still has it.
