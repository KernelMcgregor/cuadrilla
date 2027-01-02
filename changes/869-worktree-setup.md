### Added

- New worktrees are set up before an agent starts in them: cuadrilla finds the command in each
  repository's lockfiles, such as `uv sync` or `pnpm install --frozen-lockfile`, and runs it once
  you confirmed it in Settings › **Worktrees**. It runs again when a merge brings in another
  lockfile. When it fails, the chat waits for you: a card in it shows the last lines, and its lead
  says why ([docs](docs/configuration.md#setting-up-worktrees)).
