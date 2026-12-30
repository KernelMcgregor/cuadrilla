# ADR 0032: Landing a chat's work without a pull request

**Status:** accepted, 2026-12-29; extends [ADR 0020](0020-merge-from-the-app.md) and
[ADR 0026](0026-automation-profiles.md)

## Context

In some projects the owner works straight on `main`, but a pull request was the only way out of a
chat (#735). ADR 0020 has the app merge a pull request on its host and never push to a branch to merge.
The owner approved a **Land** menu with two more ways (`docs/design/46-land-menu.png`).

## Options

How the merge is made:

1. **In the owner's checkout**, as they would type it. It fails on a file not committed, and a conflict
   leaves the checkout half merged.
2. **In the chat's worktree**, as a workflow's merge is: the base goes into the chat's branch, and the
   base then moves on to it. The branch gets commits the owner didn't ask for, and `main` has no merge
   commit of its own.
3. **Without a checkout** (`git merge-tree` and `git commit-tree`).

Who may ask for it: the window alone, as in ADR 0020, or a service route.

## Decision

- **Without a checkout.** Files that conflict are known before anything changes. The merge is always a
  commit (`--no-ff`), signed where you sign commits. The hooks that run before a merge
  or a commit don't run; `pre-push` does, and `post-merge` in a checkout that follows. It needs git 2.38.
- **The remote first, then here.** The base moves on the remote as a fast-forward, never forced. Only
  then does the local branch follow, in the checkout that has it. A refused push changes nothing.
- **The local base counts.** When it is ahead of the remote's, the merge is made on it, and the app says
  how many commits of yours go along. When the two have parted, it is refused.
- **All that can refuse is asked first, in every repository.** Git can't land several at once, so a push
  that fails after another went through says what landed, and the rest can be landed after.
- **You land what you saw:** each repository's commit and its base's are named, and a newer one on either
  is refused, as in ADR 0020. So no commit of yours is pushed that you weren't told of.
- **A protected base refuses**, by the project's `protected_branches` or its host. A host that can't be
  asked counts as protected, as for Autopilot. `allow_merge` is not asked for: it is about merging
  without you.
- **A service route that only the owner's app can use.** The work is Git's, in worktrees the service
  owns. The route asks for the owner's secret, as an approval does
  ([ADR 0028](0028-permissions-per-harness.md)), so spec item 23 is unchanged. As there, a service
  started without the app holds no secret and can't tell an agent's call. Marking a chat's draft pull
  requests ready (`pull-request-ready`) asks for it too.
- **The base is the chat's**, kept in `chat_bases` when you pick one. Another chat's branch makes a
  stack; a loop is refused. When the lower chat lands, those on it go where it went. The profile's
  own delivery uses the base too, and still merges only into the branches on your list. A pull
  request needs its base on the remote: yours pushes the lower chat's branch first, the profile's is
  refused and says so.
- **`land`, a dial of the profile:** `pull_request` (every preset) or `merge`. With `merge` cuadrilla
  opens no pull request by itself; whether it merges is still the *Merge* dial's, with all its
  conditions. No skill sets it.
- **What landed is recorded** (`chat_landings`), so that the chat still shows what it changed once its
  base has it.

## Consequences

- A project whose checks run in a merge hook doesn't run them here. Its `pre-push` hook and its CI do.
- Resolving a conflict is #736. Until then the app names the files.
