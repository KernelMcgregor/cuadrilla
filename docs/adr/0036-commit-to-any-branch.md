# ADR 0036: Commit to any branch, in the repositories you pick

**Status:** accepted, 2026-12-30; extends [ADR 0031](0031-source-control-by-task.md) and
[ADR 0035](0035-codebase-agent.md)

## Context

Source control committed to whatever was checked out, one repository at a time, and a switch was
refused as soon as a changed file differed between the two branches. The owner wants VS Code's
freedom (#781), on the approved screen `docs/design/52-commit-and-push.png`.

## Options

How a commit gets on another branch:

1. **Written straight onto it** with Git's plumbing, the checkout left where it is. The files on disk
   would then not be those of the branch you just committed to, and its hooks would run on the wrong ones.
2. **The checkout goes there, with your changes,** as VS Code does.

What a tick is:

1. **A list of its own,** staged at the commit. What you staged by hunk, or in a terminal, would be
   lost or ignored.
2. **Git's index.**

## Decision

- **Picking a branch under *Commit to* switches your checkout** and takes every uncommitted change along;
  what is staged stays staged. Git moves them itself when it can, else they go through a stash that is
  gone afterwards.
- **It says so first when it can't.** The merge is worked out on objects alone (`git merge-tree`),
  before a file is touched. What fails later all the same is put back: the branch, the files and
  what was staged. If even that fails, the message names the stash that has your changes.
- **A tick is the index.** Unticking a repository only leaves it out of this commit.
- **A push is always asked for:** *Commit* never pushes. The other repositories' commits go along with
  *Commit and push* while their tick, in the same menu, is on.
- **A branch gets its upstream when it is first pushed under its own name.** Pushed to a branch of
  another name it gets none, since a plain `git push` refuses such an upstream.
- **A chat's worktree never changes branch,** whether its agents work or rest. The service commits, lands
  and cleans up on the branch it recorded for the chat, so on another one its work would be lost to
  it, and a cleanup could delete a branch of yours. While agents work there the refusal names who.

## Consequences

- With Git before 2.38, which has no such merge, a conflict is found only by trying, then undone.
- Several repositories are committed one after the other. When one refuses, those before it stay
  committed, and the message stays for the rest.
- The pull request opened here is of the branch just pushed, with the commit's message. One between any
  two branches is #782.
