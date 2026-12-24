### Added

- A workflow step's `owns` now works: while the step runs, its agent may change only those
  paths, and the agents it starts may only narrow them. A step without `owns` takes its role's
  `owns`. Owned paths need Claude, so a step on another program is refused or waits on you
  ([workflows.md](docs/workflows.md#owned-paths-on-a-step)).
