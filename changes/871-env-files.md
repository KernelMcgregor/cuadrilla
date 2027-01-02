### Added

- New worktrees get env files, which Git leaves out: copies of yours or, per repository, files of
  their own that start from one such as `.env.example`, or whichever of the two the chat's lead picks
  for the task. The chat's ports replace fixed ones in them. Agents' changes never reach your own
  files, and the copies are never committed
  ([docs](docs/configuration.md#env-files-in-worktrees)).

### Changed

- In a folder without Git, a chat's copy treats `.env` files the same way: they are in no snapshot
  and applying the chat's changes leaves yours alone.
