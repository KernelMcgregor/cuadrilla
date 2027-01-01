### Added

- **Quick actions:** ask in a chat for a branch, a commit, a merge, a rebase, a cherry-pick, a push or a
  pull request ("open a PR from develop into main"), in one repository or in each, and the lead does
  it on your checkouts, with no workers and no worktree. A card shows what will run and where before
  anything changes, unless your automation profile allows it; protected branches take pull requests
  only ([docs/agents.md](docs/agents.md#quick-actions)).

### Changed

- A chat on Auto that changes no file, a question or a quick action, runs no workflow, and in a folder of
  several repositories it makes no worktrees
  ([docs/workflows.md](docs/workflows.md#auto)).
