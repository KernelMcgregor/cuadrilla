### Added

- cuadrilla takes a chat's Git steps itself, as its automation profile says and with any program:
  it commits each step, pushes, opens the pull request as a draft or ready when the checks pass, and
  merges into the branches you list. Each step shows in the chat with its result
  ([ADR 0026](docs/adr/0026-automation-profiles.md#the-git-steps-671)).

### Changed

- A chat's work is committed when a step or a turn ends, unless its profile leaves commits to you
  (Hands-on). A pull request that a workflow opens is a draft.
- A workflow that ends in a merge also needs your automation profile to list its base branch;
  otherwise the chat waits on you ([docs/workflows.md](docs/workflows.md#endings)).
