# ADR 0039: Quick actions ask by the profile's own dials

**Status:** accepted, 2026-12-31; carries out [ADR 0035](0035-codebase-agent.md), and extends
[ADR 0026](0026-automation-profiles.md) and [ADR 0038](0038-move-work.md)

## Context

ADR 0035 decided that a chat's lead does Git and pull request work with tools of cuadrilla's, on your
own checkouts, behind a confirmation card "unless your automation profile allows it" (#785). It left
open which dial allows what, what a merge does with the remote, and when a chat that needs no files
gets a workflow and a workspace.

## Options

What lets an action run without a card:

1. **A dial of its own,** "quick actions: ask or not". One more thing to set, and it could say yes to a
   push where the Push dial says no.
2. **The dials there are,** each for its own matter.

How a commit gets onto a branch that isn't checked out:

1. **Switch to it, work, and switch back.** Your files change twice, and a conflict stops half-way.
2. **Git's objects alone,** as Land does ([ADR 0032](0032-land-without-a-pull-request.md)).

## Decision

- **Two tools:** `quick_action`, with ten actions, and `read_git`, which only reads. Each tool costs
  every lead's turn its description, so they aren't twelve.
- **Each action asks by the dial it is about:**

  | Action | Runs without a card when |
  | --- | --- |
  | make or switch a branch | agents may do everything but the deny list |
  | commit, cherry-pick, rebase | that, and the agent commits |
  | push | every commit is pushed |
  | open or close a pull request | pull requests open *ready* by themselves |
  | merge, a branch or a pull request | the branch is on your merge list, and the repository's `allow_merge` is on |

  On Review, where new projects start, all of them ask; on Autopilot only merges outside your list do.
- **A protected branch takes nothing but pull requests:** no merge, push, rebase or cherry-pick, by
  your card or not. It is protected when the project's `protected_branches`, its host or the branch
  flow ([ADR 0037](0037-branch-flow.md)) says so; one that can't be asked about counts as protected. A
  commit in your checkout is refused on one the project or the flow protects; the host isn't asked,
  so that you can commit offline, and the push is refused there anyway.
- **Everything is worked out first, in every repository, on Git's objects.** A conflict, or a change
  of yours that is in the way, refuses the action before a branch moves. A repository with nothing to
  do is skipped, and the card says why.
- **What you confirm is what runs.** It is worked out again as you confirm; if a branch moved, or a file
  to commit changed since, the card shows it anew and nothing runs. The app's answer names the version
  of the card you saw. That only you confirm holds as far as for an approval
  ([ADR 0028](0028-permissions-per-harness.md)): a service started without the app can't tell you
  from an agent that calls it.
- **Merges, rebases and cherry-picks stay on your machine** until a push, which is an action of its
  own. No push is forced, so a rebased branch that was pushed before is yours to push.
- **A chat's own branch** takes no merge, rebase or cherry-pick from another chat.
- **Moving work is ADR 0038's, held tighter.** The commits are made by the same code. But a conflict
  refuses the lead's action, where yours stops in Conflicts for you to resolve; the release branch and
  a host that can't be asked count as protected; and a branch the remote is ahead on is taken as the
  remote has it.
- **A chat on Auto may need no workflow.** Its lead picks `none`, answers or acts in that same turn, and
  your next message can still start one. Until a workflow is picked, a chat in a folder of several
  repositories has no workspace: its lead reads your checkouts, as in a single repository. A chat
  started with a workflow makes its workspace at once, as before: you asked for work on files.

## Consequences

- One Git command in several repositories isn't one step: when one fails, those before it stay done,
  and the chat says which.
- The repository's merge and commit hooks don't run for a merge, a rebase or a cherry-pick; they do for
  a commit, and a push's hooks run too.
- A commit's files are named on the card, not their content. A new file whose name says that it may hold
  a secret is refused; what is in the others is not searched.
- While a chat needs no workflow, its lead's turn runs in your checkouts, as a single repository's lead
  always has. Its role has no tool that edits files; its shell is held by the profile's permissions.
- A pull request into a protected branch is opened, not merged: you merge it on the host or in the app.
- The lead is told what was done in a turn of its own, so that "make a branch and push it" goes on.
- A quick action's card is a decision, so it is in the Inbox, the dashboard and `cuadrilla decide` too.
