### Added

- **Revert file** in the Changes tab puts a file of a chat in a Git repository back as its
  base branch has it, as an uncommitted change, and **Put it back** undoes that
  ([apps/desktop](apps/desktop/README.md#the-changes-tab)). The service's
  `POST /api/agents/<id>/code/revert` does it ([usage](docs/usage.md)).
