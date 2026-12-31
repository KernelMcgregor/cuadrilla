### Added

- Move work between any two branches, a chat's or yours: **Merge into…**, **Rebase onto…** and
  **Cherry-pick onto…**, from a branch's menu in Source control or a chat's **⋯**. In History, drag a
  commit onto a branch to cherry-pick it there. Each says first what it will do and which files
  conflict, conflicts open in **Conflicts**, and a worktree whose agents are at work refuses it
  ([docs/usage.md](docs/usage.md#moving-work-between-branches)).

### Changed

- History's sidebar lists the branches. What shows, such as one chat's work, is picked in a menu over
  the commits.
- A rebase, a cherry-pick or a revert that is unfinished in a chat's worktree makes the chat wait, as a
  merge does.

### Fixed

- **Resolve the conflicts** in Land, and **Let an agent resolve them**, were refused by the desktop app.
- Finishing a cherry-pick whose commit changes nothing any more, as when you kept your own side, no
  longer fails.
