# ADR 0024: A chat that changes several repositories

**Status:** accepted, 2026-12-24; extends [ADR 0019](0019-folder-with-several-repos.md)

## Context

A project can be a folder that holds several repositories (ADR 0019), but its chats worked on a
plain copy of it: no commits, branches, pull requests or merges. One change often needs two of them,
such as an endpoint in `my-app/backend` and the page that calls it in `my-app/frontend`. The owner
approved the design of such a chat (`docs/design/30-chat-two-repos.png`): one team, and a branch, a
state and a pull request in each repository it changes (#585).

## Options

1. **One agent per repository**, each in a worktree of it. The lead could then not work across them,
   and a small change in two repositories would need three agents.
2. **A worktree made when an agent asks for one**, with a tool. Nothing is checked out for nothing, but
   every provider's agent must remember to ask first, and one that forgets edits your checkout.
3. **A workspace with the folder's shape**, with a worktree of every repository from the start.

## Decision

Option 3.

- **The workspace** is where the chat's copy was, `worktrees/<project>/<agent-id>/`. Each repository of
  the folder is a worktree in it (`<workspace>/frontend`), and the folder's other files (a
  `compose.yml`, a README) are a copy with snapshots, undo and apply, as in a folder without Git. So a
  path is the same in the folder, the workspace, and what cuadrilla shows.
- **One branch name in all of them**, `orch/<agent-id>` (since #727
  [after the chat's title](../concepts.md#names-of-branches)), from the branch checked out in your checkout
  of each at that time, which is kept as its base. An agent with a workspace of its own starts from
  its lead's branches. A repository cloned in later joins at the chat's next turn.
- **A repository is the chat's once the chat changed it**: a commit since the branch was made, or a
  change not committed. Only those are shown, count as work to keep, and need a merge. The branch of
  one left alone goes with its worktree.
- **Each repository is merged by itself.** Git cannot merge two at once, and cuadrilla does not
  pretend to: each has its own pull request, checks and merge. A chat is cleaned up only when every
  repository it changed is merged and its changes to the other files are applied.
- **Chats from before keep their copies**, repositories' files included. A copy says whether it was made
  with worktrees, so none is turned into something else under an agent.
- **Stored** in a table of its own, `agent_repos`: the name, the branch, its base, and the commit it
  started at. An agent without rows is handled exactly as before.

## Consequences

- A folder of ten large repositories means ten checkouts for each chat, also one that only asks a
  question. The copy held the same files, though a disk that shares blocks made it cheap. Making them
  on demand can be added later without changing what is stored.
- A repository that cannot have a worktree (a damaged one, or one git does not trust) is named in the
  chat and left out; the others work.
- The workspace of a finished chat is removed, and made again by a message, as a worktree is; the
  snapshots of its copy go with it. An agent's workspace that started from another agent's stays.
- A repository without a commit gets an empty first one, as one-repository projects do.
