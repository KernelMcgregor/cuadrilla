# Plan review

An agent started with `plan` writes a Markdown plan before it changes anything. You (or, for a
worker, its lead) read the plan and approve it, approve it with your edits, or send it back with
comments. This works like Claude Code's plan mode, but the review happens outside the agent's
session, so nothing waits on an open terminal.

`--plan` and `spawn_agent(..., plan: true)` need Claude Code, and an agent in plan review cannot be
moved to another provider. A chat whose profile says [Plan first](automation.md#plan-first) has its
plan reviewed on every provider ([below](#a-plan-given-as-an-answer)).

## Starting an agent in plan mode

```sh
cuadrilla spawn "Fix the login redirect, issue #12" -p my-app -r lead --plan
```

A lead starts a worker the same way, with `spawn_agent(..., plan: true)`. A lead whose
workflow has the plan gate starts in plan mode without `--plan`; the built-in `default` has it
([workflows.md](workflows.md#gates)).

A chat's lead also starts this way when the project's profile says **Plan first**: *Always*, and its
workflow has no plan of its own ([automation.md](automation.md#plan-first)).

Until its plan is approved, every turn of the agent runs with `--permission-mode plan`. Plan
mode lets it read and explore but not edit files or run commands that change anything. Its
plan files go to the task folder in its working directory:

```
.agents/tasks/<task>/plans/<agent id>-plan-<n>.md
```

`<task>` is the id of the lead the plan belongs to: the agent's own id for a lead, its lead's
id for a worker. A lead's workers share its worktree, so all of a task's plans end up in one
folder. Approved plans stay there, and the lead links its plan from the pull request.

## Required sections

A plan has these `##` sections. A plan that misses one is sent straight back to the agent,
naming the missing sections:

| Section | What it holds |
| --- | --- |
| `## Goal and issue` | what the task achieves, and the issue it closes |
| `## Questions and answers` | what was unclear, and how it was settled |
| `## Team` | each agent: its slice, paths, model, skills, and why |
| `## Contract changes` | interfaces, schemas or APIs that change between slices |
| `## Tests` | what proves the work |
| `## Risks and out of scope` | what may go wrong, and what this task does not do |

## Submitting

Claude Code in plan mode first writes the plan to a file of its own in its `plansDirectory`,
which the runner sets to the task folder (a generated name such as
`fix-the-login-redirect-<id>.md`). It writes that file with `Write`, so the hooks that limit
where an agent may write let it through on a planning turn: a worker with owned paths
(`ownership_guard.py`) and an agent with the `memory` loadout, such as a lead
(`memory_guard.py`), may also write a `.md` file directly in the plans folder. They may not
change the submitted plans (`<agent id>-plan-<n>.md` and their `.submitted.md` copies). When
the agent then calls `ExitPlanMode`, the CLI fills the plan in from that file, and a
`PreToolUse` hook (`plan_guard.py`) holds the call. If
the plan is complete, the hook writes it to the next `<agent id>-plan-<n>.md`, keeps an
untouched copy next to it as `<agent id>-plan-<n>.submitted.md`, and tells the agent to end its
turn. The agent then waits for review:

- **A lead, or any agent you started**: a decision waits for you, with the options `Approve`,
  `Approve with my edits` and `Keep planning`, and a desktop notification. List it with
  `cuadrilla decisions`. A newer plan from the same agent withdraws the older decision.
- **A worker its lead started with `plan`**: the worker's result tells its lead where the plan
  is. The lead answers with the `review_plan` MCP tool.

The hook is required. If hooks are disabled in the session (`disableAllHooks`, or a policy that
allows only managed hooks), the planning turn does not start, so no plan bypasses review.

### A plan given as an answer

On a provider without plan mode, and when a lead judged its task large
([automation.md](automation.md#plan-first)), the agent ends its turn with the plan as its answer. An
answer with every required section is taken as the plan: it stays in the chat, is written to
`<agent id>-plan-<n>.md` with its untouched copy, and waits for you as above. An answer that lacks a
section is no plan. In a workflow, an agent that has to plan is then asked for it once more, and
after that the chat asks you.

## Answering

Answer with `cuadrilla decide <number> <answer>`. The first line of the answer names the
choice, by number or by name:

```sh
cuadrilla decide 12 1                         # Approve
cuadrilla decide 12 "Approve with my edits"   # after editing the plan file
cuadrilla decide 12 $'3\n> None.\nName the API change.'
```

- **Approve**: the agent leaves plan mode. Its next turn starts a new session, in its own
  permission mode, with a prompt that names the plan file, so the agent works from the plan
  and not from the planning conversation.
- **Approve with my edits**: edit the plan file in place first, then answer. The agent starts
  as for Approve, and its prompt includes your changes as a diff against the submitted copy.
  If the file is unchanged, the answer is refused.
- **Keep planning**: the agent stays in plan mode, in the same session, and gets your
  comments. Each comment starts with the plan line it is about, quoted as `> line`, followed by
  the comment on the lines below it. A quote that is not a line of the plan is refused, so
  every comment points at something in the plan. The agent revises the plan and calls
  `ExitPlanMode` again (without plan mode, it answers with the whole plan), which writes `<agent id>-plan-<n+1>.md`.

In the desktop app, **Review plan** in the Inbox opens the
[Plan tab](../apps/desktop/README.md#the-plan-tab). Its comments, edits and
answers are the ones above. The desktop app reviews a plan through the service. `GET /api/decisions/<number>/plan` returns
the plan the decision is about: its number `n`, its heading, its text as it is now and the
submitted copy's text. It also returns every version of the agent's plans in the folder,
oldest first. `POST /api/decisions/<number>/plan` with `{"text": ...}` writes your edits to that
plan before you answer Approve with my edits. It works only while the decision is open, and
takes at most 200,000 characters.

A lead answers its worker's plan the same way:

```
review_plan(agent_id="api-3c4d", choice="Keep planning", comments="> None.\nName the API change.")
```

Only the lead that started the worker may answer its plan.

## Limits

- Plan mode is Claude Code's only. On another provider nothing but its instructions, and the
  file-writing tools it doesn't get where the provider takes a tool list, keeps a planning agent from
  changing something.
- The plan-file write through the guards is checked with the test suite's fake Claude Code,
  which writes the plan file and then calls `ExitPlanMode` as 2.1.330 does. It has not been
  run with a real Claude Code for a worker with owned paths or an agent with `memory`.
- Checked with Claude Code 2.1.330. Run with `claude -p`, Claude Code offers `ExitPlanMode`
  only when something answers its permission prompts, so a planning turn runs with
  `--permission-prompt-tool stdio`. Nothing answers on that channel: a permission prompt
  during a planning turn is refused, as it would be without the option.
- The answer to a decision is at most 4,000 characters, so long reviews belong in the plan
  file as edits (Approve with my edits), not in comments.
