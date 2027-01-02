# ADR 0033: Conflicts are resolved in the chat's worktree

**Status:** accepted, 2026-12-30; extends [ADR 0032](0032-land-without-a-pull-request.md)

## Context

Land makes a merge without a checkout, so a conflict could only be named (#736). The owner approved a
**Conflicts** view (`docs/design/47-conflicts.png`): choose a side per conflict, edit the result, or let
an agent do it. The files with both sides have to be somewhere, for the owner and for the agent.

## Options

1. **In the owner's checkout of the base.** It leaves `main` half merged where the owner works, and no
   agent may write there.
2. **In a worktree made for the merge.** Nothing of the chat is touched, but its commands, server and
   agents are elsewhere, and what was resolved has to be carried back.
3. **In the chat's own worktree:** the base goes into the chat's branch, and Land comes after.

## Decision

- **The chat's worktree.** *Yours* is the chat's side, *theirs* the base's. **Finish the merge** commits
  on the chat's branch and lands nothing: the branch then has the base's commits, so Land works as in
  ADR 0032, with its own refusals. The branch gets a merge commit only when there was a conflict.
- **Git holds the state.** An unfinished merge is Git's own: the app reads what is in conflict and what
  is resolved from the index, so it also shows one that you or an agent began in a terminal, a rebase
  too, and one in your own checkout.
- **It starts only from work that is committed**, with the chat at rest and at the commits you saw, so
  that **Abort the merge** loses nothing but the resolution. It starts in every repository that
  conflicts, or in none.
- **The chat waits.** While a merge is unfinished in its worktree, nothing there is checked, committed,
  pushed or merged by cuadrilla. Finishing or aborting it lets what was held back go on.
- **An agent resolves on request:** a worker of the chat, given the files with both sides, what the chat
  is for and the base's commits. It writes the files, and is told not to stage or commit: you
  review what it wrote, then finish the merge or undo it. Its turn's end wakes no other agent.
- **No agent for your own checkout.** Agents work in their chats' worktrees only (spec, item 2). There you
  choose, or edit.
- **Only the owner** starts a merge, asks for the agent or ends the wait: these calls ask for the
  owner's secret, as landing does.

## Consequences

- An agent that is told not to commit could still do so. The commit is on the chat's branch, and landing
  it is still yours.
- A workflow's own merge into a base that conflicts still stops and says so; it starts no merge to
  resolve.
