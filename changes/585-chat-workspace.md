### Added

- In a folder that holds several repositories, a chat has a worktree and a branch in each of them, and
  commits its work there. The folder's other files stay a copy, which you apply. A chat's worktrees
  and branches are cleaned up only when each repository it changed is merged
  ([docs/concepts.md](docs/concepts.md#folders-with-several-repositories)).
- A workflow works across them: its rules read the changes of every repository the chat changed, and
  its end opens a pull request, or merges, in each
  ([docs/workflows.md](docs/workflows.md#several-repositories)).
