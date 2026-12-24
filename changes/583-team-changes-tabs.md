### Changed

- The desktop app's Team and Changes tabs look as designed: a colour for each agent, one line with
  what it is at and the files it owns, and one box to message an agent
  ([apps/desktop](apps/desktop/README.md#the-team-tab)).
- In a chat whose agents share a worktree, the Changes tab says whose each file is, and sends what
  you ask about it to that agent ([apps/desktop](apps/desktop/README.md#the-changes-tab)).

### Fixed

- **Revert file**, **By commit** and the count of commits in the desktop app's Changes tab: the app
  refused to pass these requests on to the service
  ([apps/desktop](apps/desktop/README.md#the-changes-tab)).
