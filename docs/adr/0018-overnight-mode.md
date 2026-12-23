# ADR 0018: Overnight mode

**Status:** accepted, 2026-12-23

## Context

The owner wants work to finish overnight without waiting on them (#424). The plan says: one
switch until a chosen time; no permission prompts, plan approvals or gates; questions answered
with the agent's best guess, and recorded; worktrees, protected branches, the merge permission,
the spend and time caps and secrets still enforced; the agent programs' own no-prompt modes, per
run; off by itself; a summary in the Inbox. Spec principle 11 allowed automatic approval only
when a workflow turns it on, and [ADR 0016](0016-workflows-with-steps.md) says overnight mode
skips gates and changes none of the conditions for merging.

What waits for the owner today: a gate of a workflow with steps, a plan review, a question
(`request_decision`), and the prompt rules that tell a lead to ask before a pull request and to
wait for answers. Agents run headless, and no provider shows the owner a permission prompt:
each one's default mode refuses or skips what it would ask about, and the turn goes on.

## Options

Where it is kept:

1. **A global setting.** Settings are saved as a whole document, and an older dashboard that
   saves them keeps only the keys it knows (why budgets have their own table). A time would be
   dropped.
2. **A table of its own,** a row each time it is on: when it started, until when, when it
   ended, its summary and whether the owner has put the summary away.

How it acts on what waits:

1. **Answer through the owner's path** (`answer_decision`) for plans and questions, and pass a
   gate in the step runner, as a gate's timeout already does.
2. **Skip the waits altogether**, never recording a decision. Nothing would be left to sum up
   in the morning.

The agent programs' no-prompt modes: Claude Code's `auto` mode is already every run's mode. The
other programs' modes that ask about nothing (Codex `danger-full-access`, Cursor `--force`,
Gemini and Antigravity `yolo`, Grok `always-approve`, opencode `--auto`) also lift their sandbox
or let a turn write outside its worktree.

## Decision

- **A table, `overnight`** (`overnight.py`). It counts as on only while `until` is still to
  come, so it is off at that time even if nothing ran. 24 hours at most: a time of day is the
  next one. Turning it on while it is on moves `until`.
- **The service's tick** (`core/overnight.py`), every 15 seconds in the background service and
  on every read of the overview: once `until` has passed, it ends the window and writes the
  summary, once (an update that only the first process wins). While it is on, it approves the
  plan reviews that wait and answers the questions with the agent's own recommendation, else
  the first option, through `answer_decision`, so the agent hears it as it would hear the owner,
  with a line saying overnight mode gave it.
- **Gates pass in the step runner** (`core/steps.py`): a gate opens as usual, then passes as
  approved, with a note in the chat and "approved by overnight mode" in the run's report. Only
  gates: the waits of a reached cap, a failed step and an end that could not happen keep
  waiting, and so do memory cards. The end checks the merge permission and the protected
  branches as it always does.
- **Prompts as if the gates were off** (`task_workflow.in_effect`): `questions: assume`,
  `plan: false`, `pr: false`. A lead started while it is on skips the plan gate.
- **Its answers are its own:** `decisions.answered_by = 'overnight'`. They are never proposed as
  memories and never reused as the owner's earlier answer to the same question.
- **The morning summary** lists the chats that finished, what overnight mode decided and what
  still waits, with redacted texts. It stays until the owner puts it away.
- **Each run keeps its program's mode.** Claude Code's is already `auto`, its mode for not
  asking. No other program is switched into a mode that lifts its sandbox, because the worktree
  boundary has to hold overnight too.

## Consequences

- Spec principle 11 allows overnight mode too, and spec item 25 describes it.
- A question asked while it is on gets an answer within a tick, around 15 seconds, while the
  background service runs; with no service and no page open, nothing answers, and it still turns
  off at its time.
- A program whose default mode refuses an action still refuses it overnight: the turn goes on
  without it, as by day.
- The desktop app's switch and its Inbox card for the summary read and write the same API
  (`/api/overnight`).
