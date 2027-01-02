### Changed

- The desktop app's Skills and tools page is a compact list with the picked row beside it: a skill or
  an instruction file with its text, a tool, an MCP server, a hook or a role with its facts. The list
  stays in place, filters as you type, and tells what claude.ai synced and what each plugin brought
  from what is yours. Back or Escape closes the details
  ([apps/desktop](apps/desktop/README.md#skills-and-tools)).

### Added

- `GET /api/inventory/instruction` gives a listed instruction file's text
  ([configuration](docs/configuration.md#what-shapes-a-projects-agents)).
