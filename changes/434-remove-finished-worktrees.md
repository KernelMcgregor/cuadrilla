### Changed

- The worktrees of a chat that is archived, or done for 30 days, are removed once they are clean
  and their work is merged or pushed. The branches stay, unpushed work is never removed, and a
  message to the chat checks its worktrees out again
  ([configuration.md](docs/configuration.md#chats-done-by-themselves-done_after_days)).
