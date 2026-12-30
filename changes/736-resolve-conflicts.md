### Added

- **Resolve merge conflicts** in the app. When Land finds that the base changed the same lines, **Resolve
  the conflicts** merges it into the chat's branch and opens the **Conflicts** tab: keep yours, theirs or
  both, or edit the result, then finish the merge or abort it. Source control shows the same for a merge,
  a pull or a rebase that conflicts in your checkout
  ([apps/desktop](apps/desktop/README.md#conflicts)).
- **Let an agent resolve them**, in a chat: it gets both sides, what the chat is for and the base's
  commits, and you review what it wrote before the merge is finished, or undo it.

### Changed

- While a merge is unfinished in a chat's worktree, cuadrilla checks, commits, pushes and merges nothing
  there.
