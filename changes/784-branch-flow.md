### Added

- **Branch flow**, in a project's settings: for each repository, the branch chats start from and land in,
  such as `develop`, and the one releases go into. A skill can name another, shown as *Set by skill*
  ([docs/automation.md](docs/automation.md#where-chats-start-and-land)).
- **Release**, in the top bar and over the pull requests while the work branch is ahead: one pull request
  into the release branch in every repository with changes.
- Chat branches can begin with `feature/` instead of `orch/`.

### Changed

- New chats start from the project's work branch (`next` where there is one, else the default branch), not
  from what was checked out when the project was added.
- Agents can't push to a release branch that is apart from the work branch, and cuadrilla merges nothing
  into it by itself, also with nothing chosen where a repository has both `next` and `main`.
