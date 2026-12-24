# ADR 0020: Merging a pull request from the app

**Status:** accepted, 2026-12-24; extends [ADR 0003](0003-git-host-interface.md) and
[ADR 0015](0015-reviewed-design.md)

## Context

The approved design of the Pull request tab (`docs/design/09-tab-pull-request.png`) has a **Merge
into main** button. The app could read a pull request, answer it and post a review, but not merge
it: only a workflow's end merged, with the project's permission (spec item 23). A merge changes a
branch others use and is hard to take back.

## Options

1. **Open the pull request on its host** to merge it there. Nothing new to get wrong, but the
   design's last step leaves the app.
2. **Merge on one click**, as the design draws it.
3. **Merge from the app after a confirmation**, as the user, at the commit they saw.

## Decision

Option 3, chosen by the owner.

- The button asks once more before it merges. The window asks, as it does for a reply or a review;
  the main process takes an agent and a commit from it, and finds the pull request itself.
- The merge names the head commit shown. If the branch has moved on since, it is refused, by the
  app or by the host, and the new commits show first.
- It goes to the host's API with the user's own sign-in. The host's rules hold: protected branches,
  needed reviews and checks. A refusal shows where the button is. The app never pushes to a branch
  to merge, nor overrides a rule.
- GitHub merges in the first way the repository allows: a merge commit, then squash, then rebase.
  GitLab uses the project's own way.
- Only the window can ask for it. No agent, MCP tool or service route reaches it, so item 23 is
  unchanged: merging *without* you still needs the project's permission.

## Consequences

- `Forge` has `mergePullRequest(repo, number, headSha)`, and `ForgeMergeError` says whether the head
  moved or the host refused.
- After a merge, the tab offers to clean up the task, as it does for one merged on the host.
