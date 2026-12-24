### Added

- A parallel step of a workflow may have `sub_agents`: its agent starts agents of its own, within
  the step's own list and limit, in its worktree or on branches from it, and their work joins with
  the step's. A chat no longer refuses such a workflow. See
  [docs/workflows.md](docs/workflows.md#sub-agents).
