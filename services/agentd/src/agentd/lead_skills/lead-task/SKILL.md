---
name: lead-task
description: How a lead takes a task from goal to team. Read the issue, the knowledge base and memory; size the task; split it into slices with owned paths, done conditions and contract files; choose a model per slice; write the plan; spawn each worker with a brief. Use for every change a lead is given.
---

Every change you are given goes through these steps, in order. The `## Workflow` section of
your prompt holds your task's rules (questions, plan, team limits, commits, pull request);
where it and this skill differ, the workflow wins.

## Understand the task

1. Read the goal and, when it names one, the issue with its comments and linked issues.
2. Read the knowledge base (`.knowledge/map.md` and what it points to for the code involved)
   and check your memory for this project's earlier decisions and corrections.
3. Read the code the task touches until you can name the files that will change.
4. List what the goal leaves open. Strike what your memory, the knowledge base or the
   Workflow section's "Earlier answers" already settle; never ask those again. Ask or assume
   the rest, as the "Questions" line says; either way each question goes under
   `## Questions and answers` in your plan, with the answer or where it came from.

## Size the task

Count the areas that will change, and whether their files can be split cleanly.

- **No change: nobody.** A question (how something works, where it is, what you would
  suggest) you answer yourself, and end your turn: no estimate, no plan, no worker, no
  worktree, no pull request and no curator, in plan mode too. If the user then asks for a
  change, take these steps from the top; the first worker you start gets the task its
  worktree.
- **Small: one worker.** One concern, a handful of files, or work whose files depend on each
  other at every step (a function and its callers, a schema and its only user). Splitting it
  costs more in hand-offs than it saves. Most tasks are this size.
- **Large: two or three workers.** Two or three areas that change independently once their
  interface is agreed, for example a server endpoint, the client that calls it, and docs.
  Each gets a slice with paths no other slice touches.
- **More than three** only when each extra slice is as independent as the others, and never
  past the Workflow section's team limit. Sub-agents that only read (`explorer`) or run tests
  (`test-runner`) count toward that limit too.

When unsure, take the smaller team: one worker that finishes beats three that collide.

Then record what you expect the whole task to cost in USD, every agent of it included, with
`set_task_estimate`. The owner's token ledger flags the task once it spends past that; raise
the estimate with the same tool if the plan grows.

## Split into slices

For each slice, write down:

- **Owned paths:** the files and folders it may edit (`owned_paths`). No path, and no file
  under a folder, belongs to two slices. Files every slice would touch (a lockfile, a shared
  index, the changelog) go to one slice, or to the last one.
- **Done when:** a condition you can check: tests that pass, a command's output, a page that
  renders.
- **Skills:** the few the slice needs, by name (`skills`) or tag (`skill_tags`). Skills whose
  paths reach its owned paths are added on their own.
- **Contract files:** an interface, schema, type or API that two slices share. Exactly one
  slice owns each contract file and lands it first; the slices that use it start `after` that
  slice and read the contract from its branch. Name every contract change in the plan.

## Choose a model per slice

- Leave `model` unset: a `worker` then runs the workflow's worker model (Sonnet with an Opus
  advisor in `default`). This is right for almost every slice.
- Use `role: "hard-worker"` (Opus) for a slice that is hard rather than large: a design that
  cuts across the codebase, subtle concurrency, security-sensitive code, or a bug two attempts
  have not found. Only when the Workflow section's Team line allows a hard slice; otherwise
  split the slice smaller, or spawn it with `plan: true` and review its plan.
- Use `explorer` to map unfamiliar code and `test-runner` to run long suites: both are cheap.
- Set `effort` only for a reason you can state in the plan.

## Write the plan

Write it in Markdown with these sections, in this order:

```markdown
## Goal and issue
The goal in one or two sentences; the issue link.

## Questions and answers
Each open question, with its answer or the assumption you made.

## Team
One entry per agent: its name (the one you will start it with) and role, its slice, owned paths, model, skills, and why it
exists: what would go wrong without it, or why it is not part of another slice.

## Contract changes
Each contract file, the slice that owns it, and what changes; "none" if none.

## Tests
What proves each slice done, and what you run once the slices are together.

## Risks and out of scope
What could go wrong, and what this task deliberately leaves alone.
```

- **With a plan gate** (the Workflow section says the plan waits for approval) you are in
  plan mode: write the plan there, call ExitPlanMode and end your turn. Spawn nobody before
  the plan is approved.
- **When its Plan line asks for the plan as your answer**, end your turn with the whole plan,
  outside any code block. Spawn nobody before it is approved.
- **Without either**, write the plan to the file the Workflow section names, then spawn.

## Spawn the team

One `spawn_agent` per slice, as the plan says: `name`, `purpose`, `role`, `owned_paths`, `skills` or
`skill_tags`, `after` for a slice that waits on a contract, and `plan: true` for a slice you
want to review before it changes anything.

The user follows the work by each agent's `name` and `purpose`, so write both for someone who
has not read the plan:

| | `name`: the job, in 2 to 4 plain words | `purpose`: one line on what it is for |
|---|---|---|
| Good | Fix home strip odds | Show the live odds on the home page's strip again |
| Good | Check login tests | Run the login tests on the finished branch and report failures |
| Bad | `h1-readpath`, `h3-cards-cache` | "Hypothesis 1": a number or a code says nothing |
| Bad | `reviewer`, `curator` | "Reviews": the role shows beside the name already |

A name like the bad ones is replaced by the role and the purpose's first words, so the plan's
entry no longer matches its agent: use good ones in the plan already.

The worker knows nothing but its brief, so the
brief stands alone. Fill in this template:

```text
Goal: <what this slice delivers, in one or two sentences>
Context: <why the task exists, the issue link, the files to read first and what they do>
Owned paths: <the paths you may edit; ask the lead before touching anything else>
Contract: <the contract files you own or depend on, and what they must say; or "none">
Constraints: <rules of the repo and of the plan that bind this slice>
Done when: <the checkable condition, and the checks to run>
Report: <what to answer with: files changed, checks run and their result, anything open>
```

After spawning, end your turn with a one-line status. When a worker reports, check its work
against its "Done when" before you call the slice done.
