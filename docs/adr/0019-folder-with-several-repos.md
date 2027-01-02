# ADR 0019: A folder with several repositories

**Status:** accepted, 2026-12-24; Source control is by task since
[ADR 0031](0031-source-control-by-task.md); extends [ADR 0013](0013-folder-window-chat-task.md) and
[ADR 0015](0015-reviewed-design.md)

## Context

People keep the repositories of one product side by side in a folder that is no repository itself:
`my-app/frontend` and `my-app/backend`. Opened in cuadrilla, such a folder was one "without Git":
no branches, pull requests or GitHub issues, and an offer to initialize Git that was then refused.
VS Code finds the repositories one level down in the folder and shows each (#580). The owner
approved the design of Source control for it (`docs/design/29-source-two-repos.png`).

## Options

1. **A project per repository.** The model stays, but the window's folder is then not the project,
   and a chat could not work in two of them.
2. **Store a project's repositories** in a table when it is registered. They go out of date with
   each clone, move or removal, and need a way to be read again.
3. **A project is a folder; its repositories are found** on the disk whenever they are read.

## Decision

Option 3. A project is a folder with zero, one or more repositories.

- **Which ones.** A folder in a repository is that repository, as before, whatever it holds.
  Otherwise its repositories are its direct subfolders with a `.git`, a directory or a file (a
  worktree, a submodule). Not deeper, and never `node_modules`: VS Code's defaults.
- **Named by their directory** (`frontend`), which is unique in the folder. The app's page names a
  repository so, and the main process finds its path; the page never gives a path.
- **Nothing is stored.** The project's row is as for a folder without Git (an empty base branch),
  so there is no schema change and older code keeps working. `/api/state` lists each project's
  `repos` with their branches.
- **Each view with several repositories:**
  - The top bar says how many there are in place of a branch.
  - Source control lists them with their branch and state. One is picked, or all of them; Fetch,
    Pull, Push and the graph are of the picked one.
  - Pull requests and Issues take in every repository, and each entry names its own: `frontend #12`
    and `backend #12` are two issues. Linear and the local issues are the folder's.
- **Chats.** A chat may change any of the folder's repositories (R10): a worktree and a branch in
  each one it touches, with changes, pull requests and merges per repository. That is
  [ADR 0024](0024-chats-across-repositories.md) (#585); before it, chats worked on a copy of the
  folder, as without Git.

## Consequences

- The state is read often, so finding the repositories reads files only, never runs git, and is
  kept for two seconds.
- "Has no Git" is no longer the opposite of "is a repository": texts and views that offer to
  initialize Git ask first whether the folder holds repositories.
