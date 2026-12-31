# ADR 0038: Move work between any two branches

**Status:** accepted, 2026-12-31; extends [ADR 0032](0032-land-without-a-pull-request.md),
[ADR 0033](0033-resolve-conflicts-in-the-worktree.md) and [ADR 0035](0035-codebase-agent.md)

## Context

A chat's work could only land in its base. The owner wants Git as free as VS Code's (#783): merge any
branch into any other, rebase one onto another, and cherry-pick commits onto any branch, another
chat's worktree too, on the approved screen `docs/design/54-move-work.png`. The lead gets the same
actions as tools next (#785).

## Options

Who runs Git:

1. **The desktop app,** as for a commit to any branch ([ADR 0036](0036-commit-to-any-branch.md)). It
   knows who works only from the last state it was sent, and the lead's tools would need all of it
   again in the service.
2. **The service,** as for Land.

How:

1. **In the checkout or worktree that has the branch,** undone when it fails. The owner learns of a
   conflict by being in the middle of it, and a branch that is checked out nowhere needs a checkout.
2. **On Git's objects first,** then there.

## Decision

- **The service, on objects first.** What the branch becomes is made with `git merge-tree` and `git
  commit-tree`, commit by commit for a rebase or a cherry-pick. So the app says what will happen, and
  which files conflict, before anything is touched. It needs git 2.40.
- **One branch changes:** the one merged into or picked onto, or the one rebased. It moves where it is
  checked out, whose files follow, or alone when it is nowhere. Changes there that aren't committed
  stay, and refuse it where they are in the way; a rebase needs them committed.
- **A merge is Git's own:** the branch only moves on when it has no commit the other lacks. Landing keeps
  its merge commit.
- **A conflict starts where it can be resolved:** in the chat's worktree when it is a chat's branch, else
  in the owner's checkout, which goes to that branch first and says so. Then Conflicts takes over
  (ADR 0033). It starts only where everything is committed, so that aborting loses nothing. A branch
  in a worktree that is neither is refused.
- **An unfinished rebase, cherry-pick or revert counts as an unfinished merge** in a chat's worktree:
  nothing there is checked, committed, pushed or landed until it is over, and an agent can be asked to
  resolve it.
- **A worktree in use is refused,** and the refusal names who works there. A chat that waits for the
  owner, or is between two steps, counts too. Taking commits from a chat at work is fine: its worktree
  isn't touched.
- **Nothing is pushed.** A rebase of commits that the remote has says so first, since a plain push is
  refused after it.
- **A protected branch is refused,** by the project's `protected_branches` or its host, as in Land. A
  host that can't be asked stops nothing here, because nothing reaches it. The release branch of the
  branch flow ([ADR 0037](0037-branch-flow.md)) is protected from agents and from cuadrilla by itself,
  not from the owner.
- **A rebased chat still lands where it did.** The app says so when that is another branch; its base is
  changed in Land.
- **Only the owner's app may ask for it,** by the owner's secret, for the commits they saw.

## Consequences

- The repository's commit and merge hooks don't run for what fits, as with Land.
- A rebase leaves merge commits out, as Git's does, and at most 300 commits are made again at once.
- With several repositories, all that can refuse is asked first. One that fails after another went
  through says which were done.
- Aborting a conflict that made the checkout change branch leaves it on the new one.
