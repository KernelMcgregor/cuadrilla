### Added

- A click on a commit in Source control shows its whole message and the files it changed, and a
  click on one of those its diff ([apps/desktop](apps/desktop/README.md#the-commit-graph)).

### Changed

- Source control draws your branches as VS Code's Source Control Graph does: a coloured lane for
  each, with every commit's branch, author and age, chips for tags and remote branches, and a menu
  that narrows it to one branch
  ([apps/desktop](apps/desktop/README.md#the-commit-graph)).

### Removed

- The list of branches over the graph, with how far each is ahead and behind and its worktree, and
  the warning for a task branch far behind the base.
