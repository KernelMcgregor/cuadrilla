### Added

- A workflow step's `read_only` now works: its agent runs without the file-writing tools, and
  cuadrilla checks the team's worktrees when the step ends. A step that changed them fails, and
  the chat waits on you ([workflows.md](docs/workflows.md#read-only-steps)).
