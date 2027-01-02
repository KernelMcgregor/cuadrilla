# ADR 0043: Setting up a new worktree

**Status:** accepted, 2027-01-02

## Context

A new worktree is a bare checkout. An agent's first test run failed, the Preview couldn't start, and
each agent spent a turn finding out how to install (#869). The owner decided that a command per
repository makes a worktree ready, that it never runs before they confirmed it, and how a chat shows
it (screens 68 and 69).

## Options

Where it runs:

1. **Where a worktree is made,** in `git.add_worktree`. There are four callers, one of them answers a
   click, and none knows whether files will be written or whom to tell of a failure.
2. **In the runner, before the turn.** Every agent passes it, whatever made its worktree.

How it is known that a worktree is set up:

1. **A row in the database.** It outlives a worktree that is removed and brought back.
2. **A mark in the worktree's own git directory,** which goes with it.

What happens when it fails:

1. **The turn fails,** the lead's too. Then nobody is left to find out why.
2. **The turn goes on** as if all were well.
3. **The lead's turn goes on, told of it; any other agent's is refused.**

## Decision

- **Found in the lockfiles** (`worktree_setup.py`), at the repository's top and in each part with a
  lockfile of its own, as `pnpm install --frozen-lockfile && (cd services/api && uv sync)`. It is kept in
  the table `setup_commands`, on this machine only, once the owner confirms it ([ADR
  0029](0029-run-commands.md)). It may be none. What the repository says later changes nothing.
- **The runner runs it** before the first turn that may write files (`core/worktree_setup.py`): not
  before a planning turn, a read-only step or a compaction, and never in the owner's checkout.
- **A mark in the worktree's git directory** says what it was set up for: the command, and the lockfiles as
  committed there. When a merge or a rebase brings in another lockfile, the next turn sets it up again.
  What an agent hasn't committed doesn't count: it installs what it adds.
- **With the chat's environment** (its ports), in a process group of its own, for 15 minutes at most.
- **Nothing is shared between worktrees.** The package managers have their own stores, which are made
  for installs at the same time. Agents that share a worktree wait for one setup.
- **When it fails,** an agent's turn is refused with the last lines, which its lead gets as the error. A
  lead's own turn starts, told the same. Either way the lead finds out why and asks the owner, and the chat
  waits for them.
- **The owner's answer is a message to the lead:** try again, or skip it. A skip holds for the chat's
  other worktrees, until the command or a lockfile changes.

## Consequences

- The first turn in a worktree starts later, by what the install takes. In a workflow it
  counts against the step's time cap.
- **The command runs outside the agent's sandbox,** as the owner's user, and so do the install scripts of
  the packages. An agent can commit a script or a dependency and a changed lockfile, and the next
  turn's setup runs them, so confirming a command trusts what the agents commit with it.
- Agents that share a worktree are not waited for: one may be at work while another lockfile, just
  committed, is installed for the next turn of the other.
- A conversation that the owner takes over in a worktree just brought back finds it bare: no turn has
  started there yet.
- A folder without Git has copies, not worktrees, and no setup.
