# ADR 0031: Source control by task

**Status:** accepted, 2026-12-29; extended by [ADR 0036](0036-commit-to-any-branch.md). Changes one point of
[ADR 0019](0019-folder-with-several-repos.md): Source control shows every repository's changes at
once, not one picked repository's.

## Context

Source control listed your own checkout's changes, and each chat's branch as a line at its foot. With
several chats at work you could not tell which task a change belonged to, or what a chat had left to
land. VS Code gives each worktree a section. The owner approved the same by task
(`docs/design/44-source-by-task.png`, #721, #742).

## Decision

- **A section per place:** your checkout, then each chat that has a worktree and isn't archived, in
  the chat list's order. In a folder of several repositories each section lists its own inside it.
  Sections fold, and a menu shows all, your checkout or one chat.
- **A chat's section** has its uncommitted changes and its commits that haven't landed. A commit has
  landed once its base has it, here or on a remote, or once merging it would change nothing (a
  squash). When the base changed the same lines since, a squashed commit counts as not landed again.
- **Staging, discarding and committing** work in every section, on that worktree. The page names a
  chat and a repository; the main process finds the worktree, and refuses rather than use your
  checkout in its place. Stash is your checkout's alone: a repository's stashes are shared by its
  worktrees.
- **Fetch, Pull and Push** are of your checkout, in all its repositories at once. Push passes over
  those with nothing to push, and never publishes a new branch: that is a button by the branch. In a
  folder that is one repository, Push itself reads Publish, as before. A chat's work leaves its worktree by **Land**.
- **Who made it** comes from the chat's record, and is left out where the record can't tell.
- **A file you applied from a chat** is labelled with the chat while it is still exactly what the
  chat wrote. The service keeps what each apply wrote (`applied_files`).

## Consequences

- The view reads every chat's worktree when it is open. What a branch has that its base doesn't is
  kept while neither moves, so an idle chat costs a `git status` and a look at the refs.
- An agent may be at work in the worktree you commit in. Git's own lock settles who goes first, and
  Discard says that an agent is there.
- The label of an applied file is rare in a repository: a chat has a worktree there, and only the
  folder's other files are applied.
