# ADR 0018: Trying a workflow on an issue

**Status:** accepted, 2026-12-23

## Context

The workflow design ([ADR 0016](0016-workflows-with-steps.md)) gives the editor a "Try on an
issue": run the workflow on a real issue in a throwaway worktree, and stop before any end that
would merge, so that a workflow can be tested before it is trusted (#420). This ADR settles what
"throwaway" and "stop" mean. How it works is in
[workflows.md](../workflows.md#trying-a-workflow-on-an-issue).

## Decisions

### A trial is a chat, marked in its run

A trial is an ordinary chat started with `trial: true`, titled `Trial: …`. Its run of the workflow
is marked in `workflow_runs.trial`, an added column. It works in worktrees of its own on `orch/`
branches, as any chat does. Deleting the chat removes them, so the worktree is throwaway without
anything new.

- *Options weighed:* a run outside any chat, with its own worktree and clean-up, which would need
  a second way to run steps and to watch them; and a dry run that runs no agents, which would test
  only the file's shape, not what the workflow does.

### It runs the saved file

A trial runs the workflow by name, as the lookup finds it, so Try waits until the editor's changes
are saved. Sub-leads and the team view find a workflow by name; running an unsaved draft would need
a second path through all of them.

### Nothing leaves the machine

A trial's end checks its rules as any run's does. It then carries out neither a merge nor a pull
request, and says what it would have done. A report and `none` end as usual, since they stay on
the machine. A pull request is held back as well as a merge: it pushes a branch and posts on the
host, which is not throwaway.

The issue is left alone too. The app does not link the trial's chat to the issue, and
`set_issue_status` refuses in a trial, so neither the Issues view nor the tracker changes.

- *Options weighed:* holding back only a merge, as "a merging end" says literally, which would
  open real pull requests from tries.

## Consequences

- A trial costs what a run costs: its agents run for real.
- When a trial's rules fail, it waits on you as any run does. Try the end again, or stop it.
