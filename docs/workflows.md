# Workflows

A workflow sets how a task runs: which roles it uses and on which models, how big the team may
get, how agents message each other, where it stops for you, who reviews and how it finishes
(spec, "What it does" 4). This page covers the file format, where workflows are looked up, how
they are checked, how a task gets its workflow and what it takes from it. The last section is
[workflows with steps](#workflows-with-steps): their format, how a chat runs them, and how a
lead outside a chat runs one as a team.

## A workflow file

A workflow is a YAML file named after the workflow, `<name>.yaml` (or `.yml`). Its `name` must
match the file name. This one, `careful.yaml`, describes one team without steps; the built-in
workflows have [steps](#built-in-workflows) as well:

```yaml
name: careful
description: >-
  An Opus lead that plans and checks the work, Sonnet workers with an Opus advisor for most of
  the tokens, and Haiku for mapping code and running tests.
roles:
  lead:
    model: opus
    effort: high
  worker:
    model: sonnet
    advisor: opus
  hard-worker:
    model: opus
  explorer:
    model: haiku
  test-runner:
    model: haiku
  reviewer:
    model: sonnet
  curator:
    model: sonnet
team:
  max_subagents: 6
  hard_slice_worker: true
  worktrees: shared
messaging:
  scope: siblings
  cap_chars: 2000
  blocking_budget: 5
  digest: true
gates:
  questions: wait
  plan: true
  pr: true
review:
  reviewer: reviewer
  target: diff
finish:
  commits: lead
  pr: true
  curator: true
```

## Fields

`name` and `description` are required, and so is `roles` in a file without `steps`; the other
sections are optional.

| Field | What it sets |
| --- | --- |
| `name` | The workflow's name: lowercase letters, digits and dashes, the same as the file name. |
| `description` | When to use it, shown in listings and New chat's menu, and to the lead of a chat on [Auto](#auto) when it picks. |
| `roles.<role>` | One entry per role, keyed by role name. `lead` is required in a file without `steps`. Each role may set `model`, `effort` (`low`, `medium`, `high`, `xhigh`, `max`), `advisor` (a model), `tools` and `skills` (lists of names). |
| `steps`, `end` | What runs, in order, and how it finishes ([Workflows with steps](#workflows-with-steps)). A file without them is one step: its lead and team. |
| `team.max_subagents` | The most sub-agents the lead may run at once, 1 to 32. |
| `team.hard_slice_worker` | Whether the lead may add an Opus worker for a slice it judges hard. |
| `team.worktrees` | `shared`: workers share the task's worktree; `separate` (without it too): each gets its own ([Worktrees](#worktrees)). |
| `messaging.scope` | Whom an agent may message: `siblings`, or anyone in the `task`. |
| `messaging.cap_chars` | The longest message, 200 to 2,000 characters; anything longer goes in a file. |
| `messaging.blocking_budget` | How many blocking messages an agent may send per task, 0 to 100. |
| `messaging.digest` | Whether the lead gets digests instead of every message. |
| `gates.questions` | Questions before planning: `wait` for your answer, or `assume` and record the assumption. |
| `gates.plan`, `gates.pr` | Whether the plan, and a pull request, wait for your approval. |
| `review.reviewer` | The role that reviews; it must be one of `roles`. |
| `review.target` | What it reviews: the whole `diff`, each of the `slices`, or `none`. |
| `finish.commits` | Who commits: `lead` or `workers`. |
| `finish.pr`, `finish.curator` | Whether to open a pull request, and whether the curator updates the knowledge base before it. |
| `allow_weaker_lead` | `true` allows a lead on a weaker model than one of its other roles. |

A model is a Claude Code alias (`fable`, `opus`, `sonnet`, `haiku`, `opusplan`) or a full id
such as `claude-sonnet-5`.

The JSON Schema is
[`services/agentd/src/agentd/schemas/workflow.schema.json`](../services/agentd/src/agentd/schemas/workflow.schema.json).
An editor that reads JSON Schema can use it to check a workflow file as you type.

## Lookup

A workflow is looked up by name, and the first hit wins:

1. the repo: `<project>/.agents/workflows/`
2. you, across repos: `~/.agents/workflows/` (`ORCH_AGENTS_HOME` moves it)
3. the workflows built into cuadrilla ([below](#built-in-workflows))

So a repo can replace a built-in workflow by adding a file of the same name, and so can you for
every repo. In each folder, `<name>.yaml` comes before `<name>.yml`.

## Built-in workflows

cuadrilla ships these, in
[`services/agentd/src/agentd/workflows/`](../services/agentd/src/agentd/workflows/).
`cuadrilla workflow show NAME` prints one in full, and its description says when to use it.
Each has steps, which a new chat runs ([Workflows with steps](#workflows-with-steps)), and a
team, which a lead outside a chat runs ([Outside a chat](#outside-a-chat)); for the first eight
that team is the one they had before they had steps.

| Workflow | Steps, and how it ends | Team | Use it for |
| --- | --- | --- | --- |
| `default` | Plan; you approve it; build; review, back to build until approved (3 rounds). A pull request. | Opus lead; Sonnet workers with an Opus advisor; Haiku explorer and test runner; Sonnet reviewer and curator. | Most features and fixes. |
| `solo` | Build. A pull request. | One Sonnet lead with an Opus advisor and at most one helper. No reviewer or curator. | Small issues, where a team would cost more than it saves. |
| `frontier` | As `default`. | Fable lead at `xhigh` effort; Opus workers and reviewer; Haiku explorer and test runner; Sonnet curator. Needs your consent to spend usage credits on Fable ([below](#fable)). | Hard or high-stakes work. |
| `budget` | As `default`, with 2 review rounds. | A lead on `opusplan` (plans with Opus, works with Sonnet) with an Opus advisor; Sonnet workers without an advisor; Haiku for the rest, the curator included. No hard-slice worker. | When the weekly limit is tight. |
| `review-pr` | Review, with a reviewer per concern. No commits and no pull request: the lead writes the review, `review.md`. | Opus lead; a read-only team (`Bash`, `Read`, `Glob`, `Grep`): Sonnet reviewers and Haiku helpers. | A pull request assigned to you: the desktop app's **Review with agents** starts it at the pull request's head, and its answer opens as a draft review you edit and post ([apps/desktop](../apps/desktop/README.md#review-requests)). |
| `research` | Research, with explorers side by side; the lead writes `findings.md`. A report, no pull request. | Opus lead; read-only Sonnet explorers; the curator records what was found. | Questions about the codebase, spikes. |
| `best-of-n` | Plan the approaches; you approve them; build each in a worktree of its own (sub-agents, `worktrees: separate`), and keep the best; review it (2 rounds). A pull request. | Opus lead; Sonnet workers with an Opus advisor; the reviewer checks each approach. | Uncertain designs. |
| `debug` | Investigate: one hypothesis per worker, each in a worktree of its own, messaging anyone in the task to share evidence (`scope: task`); review the fix (2 rounds). A pull request. | Opus lead; Sonnet workers with an Opus advisor and an Opus hard-slice worker; Haiku explorer and test runner. | Bugs with unclear causes. |
| `spec-build-approve` | Spec; you approve it; build, with saved roles and agents the lead makes; a separate approver, back to build until approved (3 rounds). Merges when the approver approved, `checks_pass` and `no_new_dependencies` hold and the project allows merging; otherwise it asks you. | Opus lead; Sonnet workers with an Opus advisor; Haiku explorer and test runner; Sonnet approver (the `reviewer` role) and curator. | Work you want done hands-off, with you as the escape hatch. |
| `loop-until-green` | Fix, in a new session each round, until `checks_pass` (5 rounds). A pull request. Needs the project's [`checks`](#the-projects-part). | Sonnet lead with an Opus advisor and one Sonnet worker. | A failing test suite, a migration, an upgrade. |
| `triage` | Triage: the lead writes `triage.md` with the issue's labels, size, the workflow to run it with and the questions for its author, and changes nothing. | Sonnet lead; a read-only Haiku explorer. | Working through new issues. |

Read-only here means the roles' built-in tools: `Bash` stays, for searching and running
tests, and each role's prompt tells it not to modify any files. A chat's lead changes no file
itself (its role has no `Edit` or `Write`), so every step that changes code does it through
workers. No preset names a branch or a command: the base and the checks are the project's.

## Validation

A workflow is checked each time it loads, and a mistake fails with the file, the field and what
is wrong. These checks have messages of their own:

- **An unknown model**, as a role's `model` or `advisor`.
- **A lead weaker than its workers**: the lead's model ranks below another role's (`haiku` <
  `sonnet` < `opus` and `opusplan` < `fable`). A weak planner caps the whole team, so this
  needs `allow_weaker_lead: true`.
- **The message bus turned off**: `messaging: false`, `messaging: off` or
  `enabled: false`. The bus can be tuned but not turned off (spec, principle 1).
- **A team of zero**: `team.max_subagents: 0`.
- A `name` that differs from the file name, no `lead` role, a `review.reviewer` that is not one
  of the roles, and an unknown effort.
- **Steps that do not fit together**: a step with none or more than one of `agent`, `gate`,
  `parallel` and `branch`; two steps with one id; a loop that goes forward, or a loop inside a
  parallel block; a branch that goes back; a condition on a step that has not run by then, or
  on a result the step does not declare; an agent step with neither a role nor instructions; a
  gate that shows nothing and asks nothing; and, in a file with steps, `gates.plan`, `gates.pr`,
  `review` or `finish.pr`, or, in one without, an `end`
  ([Workflows with steps](#workflows-with-steps)).

Everything else, such as an unknown field or a value out of range, is caught by the schema.

## Choosing a workflow

A task is a lead and the agents below it, up to the next lead. The lead records the task's
workflow when it is created, the first of:

1. the one you choose when it starts: `cuadrilla spawn -r lead --workflow <name>`
   ([usage.md](usage.md#starting-and-talking-to-agents)), `workflow` in `spawn_agent`
   ([agents.md](agents.md)) or in `POST /api/agents`;
2. for a lead started inside a task, that task's workflow;
3. the repo's default, `workflow:` in `<project>/.agents/config.yaml`;
4. for a new chat, the one its lead picks ([Auto](#auto));
5. the built-in `default`.

The repo's default is a file in the repo (spec, principle 8), so the whole team gets it with
the code:

```yaml
# .agents/config.yaml
workflow: careful
```

The name goes through the lookup above, so it may name a workflow of the repo, yours or a
built-in one. The project's lead takes it too when it is first created
(`cuadrilla ask`). Only a lead runs a workflow: `--workflow` on another role is refused.

The choice is checked before the lead exists. An unknown or invalid workflow, chosen or the
repo's default, fails with the validation message of the file (the repo's default also names
`.agents/config.yaml`), and so does a `config.yaml` that is not valid YAML or whose
`workflow` is not a name. Nothing is created then. A broken `config.yaml` stops only a lead
with neither `--workflow` nor a task to take one from; a lead given `--workflow`, a lead
inside a task and every other role start as usual.

The name is recorded at creation, so a task keeps its workflow when the repo's default
changes later; the workflow file itself is read again at each turn (below).

### Auto

A new chat that names no workflow (New chat's **Auto**, or an issue's **Assign to agent**), in
a project whose `.agents/config.yaml` names none, runs the workflow its lead picks. The owner's
first message starts a turn that only picks: the lead's brief lists the workflows the chat can
run, each with its description, and the lead calls the `pick_workflow` tool with one of them and
why, then tells you which and why. It starts no agent and changes nothing in that turn, and
nothing of a workflow is written into the task folder before the pick.

The list is every workflow the lookup finds (the repo's, yours and the built-in ones) that has
steps the chat can run here; one that runs Fable is left out without your consent
([Fable](#fable)). The tool refuses any other name, and says which ones the chat can run.

When that turn has ended, the chat records the workflow, notes `Auto picked <name>: <why>`, and
its first step starts in a new session with your first message, as in a chat that named the
workflow. A turn that picked nothing, or a workflow that can no longer run by then, runs
`default`, and the note says why. A message you send while the lead picks waits for the pick,
and a pick turn you stop leaves the chat picking: your next message picks too.

### Fable

Fable spends usage credits, so a lead on Claude whose workflow runs a role on Fable (its
`model` or its `advisor`), such as the built-in `frontier`, runs that workflow only when:

- you agreed to spend usage credits on Fable: `cuadrilla config fable-usage-credits on`, off
  by default ([configuration.md](configuration.md#fable-usage-credits-fable_usage_credits));
- and your account offers Fable. cuadrilla reads the model list that the Claude CLI last gave
  for your account (`cuadrilla providers`). A list that names no Fable model stops the
  workflow. No list yet, or the generic list the CLI gives before it knows the account, lets it
  through, and the CLI then says what is wrong.

Otherwise the lead is created with `default` instead, and its note says why: `cuadrilla spawn`
prints it, `spawn_agent` returns it, and the log of the lead's first turn starts with it. The check runs
when the lead is created, a lead started inside a `frontier` task included; a running task
keeps its workflow when you turn the consent off. A lead on another provider is not checked,
since workflows' models apply only to Claude.

## At run time

At the task's start, on the lead's first turn, the workflow's roles are written into the task
folder, `.agents/tasks/<task>/roles/<role>.md` in the lead's working directory (`<task>` is
the lead's id). Each file is the packaged or overridden role of the same name with the
workflow role's `model`, `effort`, `advisor`, `tools` and `skills` in its frontmatter; a role
only the workflow names, such as `hard-worker`, is based on `worker`. A file that is already
there is kept, so you can edit a task's roles, and the next turns use the edit.

The task's agents load their role from that folder before any other
([configuration.md](configuration.md#roles)). So:

- the workflow's `model`, `effort` and `advisor` win over the per-role settings
  ([configuration.md](configuration.md#per-role-models-role_models)) and the tier settings.
  Workflows name Claude models, so these values apply only to agents on Claude; an agent of
  the task on another provider keeps its settings;
- `tools` sets the role's built-in tools;
- `skills` are the skills an agent of the role starts with when its lead routes none
  ([configuration.md](configuration.md#skill-routing));
- `spawn_agent` accepts the workflow's roles, `hard-worker` included.

A workflow file that no longer loads fails the lead's next turn with the reason.

### Team limits

`spawn_agent` checks the task's `team` before it starts a sub-agent, and refuses with the
reason:

- `max_subagents`: the task's sub-agents with a turn queued or running count, the leads it
  started included (not their own agents). At the limit, the lead waits for one to finish or
  sends the work to an idle one. A workflow without it sets no limit; `default` allows 6.
- `hard_slice_worker: false`: the `hard-worker` role is refused, and so is a `model` stronger
  than the workflow's `worker` model.

Agents outside a task, such as a worker started by the orchestrator, have no team limits.
The lead's `## Workflow` section states them on a `Team` line, for example "at most 6
sub-agents at once; a hard slice may go to `hard-worker` (opus)", so that the built-in
`lead-task` skill sizes the team within them
([configuration.md](configuration.md#skill-routing)).

### Worktrees

The lead works in the project's main checkout and changes nothing itself, so the task's
worktree is the first one a task agent owns: the lead's, if it was started with one, else the
first worker's. `spawn_agent` applies `team.worktrees` to a sub-agent whose role gets a
worktree (a worker, a tester), when the lead gives none of `worktree`,
`share_worktree_with` or `base`:

- `shared` (`default`, `solo`, `frontier`, `budget`, `review-pr`, `research`): it starts in
  the task's worktree, on that worktree's branch; the first one creates it, so the lead
  starts it before the others (two spawned at the same moment may each create one). An
  archived agent's worktree, or a sub-lead's, is not joined.
- `separate` (`best-of-n`, `debug`), or a workflow without the field: it gets a worktree and
  branch of its own.

What the lead gives wins: `worktree: true` or a `base` starts a worktree of its own in a
shared task, `worktree: false` the main checkout, and `share_worktree_with` the worktree it
names, so a reviewer or tester can check one worker's worktree in a separate task. Roles
without a worktree (the reviewer, the explorer, the test runner) stay in the main checkout.
The lead's `Team` line says which way its task works.

### Message bus

The task's `messaging` settings apply to its agents' messages
([agents.md](agents.md#messages)), each held within the bus's safe bounds whatever the file
says:

- `cap_chars`: the longest body, 200 to 2,000 characters (default 2,000).
- `blocking_budget`: the blocking messages each agent that is not a lead may send, 0 to 100
  (default 5).
- `scope`: `siblings` (the default) keeps an agent to its parent, the agents with the same
  parent and, for a lead, the agents below it; `task` lets any agent of the task message any
  other, its lead included.
- `digest`: `true` (the default) gives the lead a digest of each reported agent's messages in
  its notifications; `false` gives it only the log of every message, in full.

Agents outside a task, and those of a task whose workflow no longer loads, keep the defaults.

### Gates

The task's `gates` set where it stops for you. The lead's system prompt has a `## Workflow`
section that states the questions and pull request gates:

- `questions`: either way the lead first checks its memory, the knowledge base (`.knowledge/`)
  and the project's earlier answers, which the section lists (the last 10), and asks only what
  they leave open; a question you answered before gets your earlier answer back instead of a
  new decision ([agents.md](agents.md#decisions)). `wait` (the default) has the lead ask what
  its plan needs with `request_decision` and wait for your answers; `assume` has it decide and
  write each assumption under `## Questions and answers` in its plan. The task's other agents
  ask the lead instead, which answers or forwards the question to you, and the same gate says
  whether they wait for the answer or go on with a stated assumption
  ([agents.md](agents.md#questions-from-a-team)).
- `plan`: `true` starts the lead in plan mode, and its plan waits for your approval
  ([plans.md](plans.md)); `false` (the default when it is missing) starts it working, and
  the `## Workflow` section names the file it writes its plan to,
  `.agents/tasks/<task>/plans/<task>-plan.md`, before it spawns anyone. Plan
  mode needs a provider that can hold a plan for review (Claude): a lead on another one starts
  without the gate.
- `pr`: `true` (the default) has the lead ask you with `request_decision` before it opens a
  pull request; `false` lets it open one when the work is checked.

Outside a chat, the built-in `default` turns every gate on, so a new Claude lead plans first;
in a chat, its plan is a step and you approve it at a gate.

While [overnight mode](overnight.md) is on, every task acts as if its gates were
`questions: assume`, `plan: false` and `pr: false`, and a workflow's gates (the steps) pass as
approved.

### Finish

The task's `finish` sets how it ends, and the lead's `## Workflow` section states it:

- `commits`: `lead` (the default; spec principle 6) has the lead commit the task's work. The
  agents that share the lead's checkout may not, and in a `shared` task neither may the
  agents in the task's worktree, the one that created it included: the lead, which works in
  the main checkout, commits there with `git -C <task worktree>`, and its `## Workflow`
  section names the path once the first worker has created it. Archiving that worker does
  not change this for the agents still in its worktree. The next worker starts a new task
  worktree, and the section then names both. On Claude a `PreToolUse` hook
  refuses a Bash command of the refused agents that runs `git commit`, and their system
  prompt tells them to leave their changes for the lead. An agent in a worktree of its own
  commits on its own branch. `workers` lets each agent commit its own work.
- `pr`: `true` (the default) has the lead open a pull request when the work is checked, after
  your approval if `gates.pr` asks for it; `false` has it report the checked work instead.
- `curator`: `true` (the default) has the lead start the `curator` to record what the task
  learned in `.knowledge/`: once the work is done and before it opens the pull request, so
  the notes go in it (with `pr: false`, once the task is done); `false` runs none, and
  `spawn_agent` refuses the curator role in the task. The curator also turns the day's
  memory log and the task's reports into memory candidates, which reach you as `memory` cards
  ([agents.md](agents.md#the-curators-memory-candidates)). After you merge the pull request, the
  desktop app's **Clean up the task** removes the task's agents, worktrees and branches.

The commit guard is a guide rail: a commit made without naming `git commit` in the command
(a script, an alias) gets past it. Like owned paths, it needs Claude Code's hooks: with hooks
turned off, a guarded agent's turn does not start.

## Commands

```sh
cuadrilla workflow list [-p PROJECT]
cuadrilla workflow show NAME [-p PROJECT]
cuadrilla workflow copy NAME [-p PROJECT] [--to PROJECT] [--as NEW] [--replace]
cuadrilla workflow import FILE [--to PROJECT] [--as NEW] [--replace]
```

`list` shows each workflow the lookup finds and where it came from, and lists the files that
failed to load with the reason. `show` resolves one workflow, validates it and prints it, a
workflow with steps one step a line and then its end. `-p` looks in the project's
`.agents/workflows/` first. `copy` and `import` are [below](#copying-and-importing). See
[usage.md](usage.md#workflows).

The desktop app lists workflows as cards with their steps, how many chats used each and which
run one now, and duplicates and imports them. It edits a workflow in three views: a canvas of
the steps with a palette and an inspector, a form generated from the JSON Schema, and the YAML.
It saves them to the repo's or your `.agents/workflows/`, and a built-in one is saved as a copy
([the Workflows panel](../apps/desktop/README.md#the-workflows-panel)). The canvas and the YAML
stay in step, and an edit on the canvas keeps the file's comments. The canvas refuses wiring the
format can't hold: a loop goes back, to its own step or an earlier one, and a branch goes
forward. The form leaves `steps` and the end's conditions to the other two views.

## Copying and importing

`cuadrilla workflow copy build-it -p my-app --to my-site` copies a workflow, as the lookup finds
it for `my-app`, and the role files it names into another project's `.agents/`. Without `-p` it
is one of yours or a built-in one; without `--to` it goes to your own `~/.agents/`.

`cuadrilla workflow import FILE` takes a file:

- **a workflow of ours** (`.yaml`), with the roles of the repo whose `.agents/workflows/` it is
  in, so a clone need not be a project of yours;
- **an Archon workflow** (`.yaml` with `nodes`), converted ([below](#from-archon));
- **a Claude Code subagent** (`.md`), saved as a role in `.agents/roles/`. Its `tools` are read
  as those of a [subagent in the project](configuration.md#claude-code-subagents) are.

In the desktop app, the Workflows library's **Copy to…** and **Import YAML** do the same for
workflows ([the Workflows panel](../apps/desktop/README.md#the-workflows-panel)).

Both commands print the files they wrote and what did not carry over or needs a look. The workflow is
checked first, and nothing is written when it is not valid.

- A workflow of the same name there is refused: choose another name with `--as`, or `--replace`
  it. A role there that differs stays, and is named; `--replace` replaces it too. An imported
  subagent whose name is taken is refused.
- The built-in roles are not copied, since every project has them. Neither is a
  [vendored one](configuration.md#vendored-agents), whose set says where it came from: vendor the
  set there. A role that no file has is named.
- A role loses `mcp: inherit` and `opencode_user_config: true` on the way: a repository's role
  [grants neither](configuration.md#overrides-loadouttoml), and would gain them in your own folder.
- Read what you import before you run it. A workflow's commands and a role's instructions run as
  you.

### From Archon

[Archon](https://archon.diy)'s workflows are a graph of nodes. The import puts them in the order
of their `depends_on`:

| Archon | Here |
| --- | --- |
| `prompt`, `command` | An agent step with that text as its instructions. The command's file is read from the `commands/` beside the workflow, its pack's `.shared/commands/`, or `.archon/commands/`. |
| `bash`, `script` | An agent step told to run it, since only [rules](#rules) run commands without an agent. |
| `loop` | A loop on the step: `until_bash` is a command, `until_field` a result; at most 20 rounds. |
| `wait` for `attention`, `approval` | A gate. What ran only after a rejection is left out: here you send the work back or stop. |
| `when` | A branch around the step, when it compares (`==`, `!=`) a field that an earlier node's `output_format` declares as an `enum` or a boolean; the field's values become that step's results. What depends on a skipped node is skipped with it. |
| `cancel` | A branch to the end. |
| nodes side by side | A [parallel block](#parallel-steps) when all are plain agent steps, else one after the other. |
| `$plan.output` | The file `plan.md` that the step hands over. Variables stay in the text, with a legend after it. |
| `provider`, `model`, `effort`, `allowed_tools`, `denied_tools`, `timeout`, `maxBudgetUsd` | The step's program, model, effort, tools and caps, where they exist here. A step's lead gets no tool that edits files, because its workers do the edits. |

Everything else is named as left out, `loop_group`, `include`, `workflow` and `hooks` among it. A
condition that cannot be said here leaves its step running always, which the import says: check
those first. Archon's workflows have no end, so an imported one ends with `none`; set
[`end`](#endings) to have cuadrilla open the pull request. Instructions longer than a step takes
(20,000 characters) are refused, and so are Archon's older files with `steps`.

## Workflows with steps

**Agent steps, their sub-agents, gates, loops, parallel steps, branches, rules and every end
run; the rest is still being built.** A
file with `steps` loads, is checked as below and is listed and shown by `cuadrilla workflow`. A
new chat runs it ([Running](#running)). A chat refuses, when it starts, a workflow with
sub-agents in a parallel step, a read-only step or owned paths, or a command or `checks_pass`
in a branch ("which a chat cannot run yet"); the M9 issues build them.
It also refuses one that [could not finish](#what-a-chat-refuses). The rest of this section is the design they build
([ADR 0016](adr/0016-workflows-with-steps.md) has the reasons, spec item 24 the short form); the
field names in it are the schema's.

A workflow with steps says which agents work on a chat, in what order, where it stops for you and
how it ends:

```yaml
name: spec-build-approve
description: >-
  A spec you approve, a builder with sub-agents, and a separate approver that merges or asks you.
steps:
  - id: spec
    agent: {role: spec-writer}
    output: spec.md
  - id: approve-spec
    gate:
      show: spec.md
      ask: Approve the spec?  # a `?` before `}` would not parse, so not in braces
  - id: build
    agent:
      role: builder
      sub_agents: {from: roles_and_own, roles: [frontend, backend, tests], max_at_once: 4}
  - id: approve
    agent: {role: approver, read_only: true}
    results: [approved, changes_needed]
    loop: {back_to: build, until: {step: approve, result: approved}, max_rounds: 2}
end:
  action: merge
  when: [checks_pass, {max_changed_lines: 400}, no_new_dependencies]
  otherwise: ask
```

### Blocks

Steps run from top to bottom. Each has an `id`, unique in the file (`end` is the end's), and is
one of an agent step (`agent:`), a gate (`gate:`), parallel steps (`parallel:`) or a branch
(`branch:`), by the key it has. A loop is a setting of an agent step or of a parallel block. A
file with `steps` needs an `end`; a file without them may not have one.

| Block | What it does | Settings |
| --- | --- | --- |
| Agent step | One lead agent does one job in a new session. | `agent`: a `role`, `instructions` of its own, or both; `program` (`claude`, `codex`, `opencode`), `model` and `effort`; `tools`; `read_only`; `owns`, the only paths it may change. Beside `agent`: `output`, the file it hands over; `results`, the verdicts it may give; `caps`: `turns`, `minutes` and `cost_usd` |
| Sub-agents | The step's agent fans out to workers ([below](#sub-agents)). | `agent.sub_agents`: `from`: `roles` (only those in `roles`), `roles_and_own`, or `own`; `max_at_once`, 1 to 32; `worktrees`: `separate` or `shared` |
| Gate | Waits for you. | `show`: a file of the task folder, or `diff`; `ask`: the question; at least one of them. `timeout`: `minutes`, and `then`: `approve` or `stop` |
| Loop | Goes back and repeats until a check passes. | `back_to`, this step or an earlier one (this step when left out); `until`, conditions; `max_rounds`, 1 to 20, required; `fresh_context`, true by default |
| Parallel | Runs agent steps side by side, then joins. | `steps`, 2 to 16 agent steps; `wait`: `all` (the default), or `first`, with `until`, the conditions the first must pass |
| Branch | Picks the next step. | `cases`, in order, each `when`, conditions on earlier steps, and `go_to`, a later step or `end`; `otherwise`, where to go when none holds (the next step when left out). It only goes forward |
| End | Finishes the run. | `action`: `merge` into the base branch, `pull_request` into it, `report`, or `none`; `when`, the conditions it needs; `otherwise`: `ask` |

A model without a `program` is checked as a Claude model, as in `roles`; a step on another
program names it, and its model is that program's. A file names no branch: the base is the
project's ([below](#the-projects-part)).

**Conditions.** `until`, `when` and a branch's cases take one condition or a list that must all
hold. A condition is a [rule](#rules), written `checks_pass`, `no_new_dependencies`,
`{command: make test}`, `{max_changed_lines: 400}` or `{allowed_paths: [src/**]}`, or a step's
result, `{step: approve, result: approved}`. A result must be one the step declares in its
`results`, and the step must have run by then: a loop's and a parallel block's conditions name
that step or an earlier one, a branch's an earlier one, the end's any.

**Handing over.** `output` is a path in the task folder (`.agents/tasks/<task>/`), never absolute
and never with `..`; the next steps read it there, and a gate can `show` it. A step's result is
given as data with the `step_result` tool, which only the lead of a step that declares results
gets, never read from its text.

- **A gate** puts the chat in Waiting on you. You approve, or send it back with a comment: the
  agent step (or the parallel block) before the gate runs again with your comment, then the gate
  opens again. Without a timeout it waits as long as it takes ([At a gate](#at-a-gate)).
- **A result** is one of the step's `results`, given as data and not read from the agent's
  text. A step that gives none of them, or one not on the list, is asked once more, then the
  chat waits on you. A condition always names the step: `{step: approve, result: approved}`. It
  reads the step's latest result; for a step that was skipped, it does not hold.
- **A loop** runs its steps at most `max_rounds` times, the first time included. Going back keeps
  the worktree as it is; every step from `back_to` on runs again, gates included, and a new
  `output` replaces the old one, which stays in the run's history.
- **When a step cannot go on**, the chat is Waiting on you with what happened: a loop used up
  `max_rounds`, or a step reached a cap or failed. A cost cap needs a program that reports cost;
  for one that does not, the turn and time caps are what hold.
- **Read-only** limits the agent's tools, and cuadrilla also checks after the step that the
  worktree did not change. If it did, the step has failed.
- **Parallel** steps that write each get a worktree. With the first that passes, the others stop
  and its work becomes the chat's; the rule is checked in each step's own worktree. With `all`,
  their branches are merged ([Parallel steps](#parallel-steps)). Only agent steps go inside, and
  a loop or a branch goes to the whole block, never into it.
- **The message bus stays on** between the agents of a step and between parallel steps, with the
  file's `messaging` settings.

### Rules

cuadrilla checks these itself. An agent's word does not count, and a rule that cannot be checked
has failed.

| Rule | Passes when |
| --- | --- |
| `checks_pass` | every command in the project's `checks` succeeds; it fails if the project has none |
| `command` | the command it gives succeeds |
| `max_changed_lines` | the lines added plus the lines deleted, against the base branch, are at most that many |
| `allowed_paths` | the diff touches only files that match |
| `no_new_dependencies` | the diff adds no dependency to a manifest or lockfile |

Commands run in the chat's worktree, at the commit being checked, each for at most 30 minutes;
its output is kept in the task folder's `history/`, and the next round's brief names it.

- **The diff** is the chat's worktree as it is, committed or not, untracked files included,
  against the commit it shares with the base branch. A binary file counts no lines. Before the
  chat has a worktree, nothing has changed. A parallel step's rules read its own worktree.
- **Paths** in `allowed_paths` are globs from the repository's top: `*` matches within a folder,
  `**` across folders, and a pattern that ends in `/` matches everything below it. So
  `[src/**, "*.md"]` allows anything in `src/` and the Markdown files at the top. A path that
  starts with `/` or has `..` is refused in the file. A file the diff deletes counts too.
- **Dependencies** are read from the manifests and lockfiles of npm (`package.json`,
  `package-lock.json`, `npm-shrinkwrap.json`), pnpm (`pnpm-lock.yaml`), Yarn (`yarn.lock`),
  Python (`pyproject.toml`, `requirements*.txt` and `.in`, `uv.lock`, `poetry.lock`), Cargo
  (`Cargo.toml`, `Cargo.lock`), Go (`go.mod`, `go.sum`) and Bundler (`Gemfile`,
  `Gemfile.lock`), in any folder. A name the base did not have fails the rule; a new version
  does not. A known file that does not parse cannot be checked.
- **`checks_pass`** runs the project's `checks` as committed on the default branch
  ([below](#the-projects-part)), one after the other, until one fails.

A loop's or a parallel block's rules are checked in a process of their own while the chat shows
Working. A branch takes the rules on the diff, checked as the run goes past it; a command or
`checks_pass` there is refused when a chat starts. A rule that cannot be checked (a base branch
that is gone, a lockfile that does not parse) fails a loop's condition, with the reason, and
does not hold in a branch.

A reviewer's verdict is not a rule but a step's result; a loop, a branch or the end's `when` can
ask for it, as in `{step: approve, result: approved}`.

### Endings

After any ending the chat is In review, and the chat says what the end did. The end's rules are
checked on the commit it would deliver, and again if the base branch moves before a merge. If one
fails, the chat is Waiting on you with the reason (`otherwise: ask`, the only choice for now):
**Try the end again** once you or the lead have fixed it, or **Stop the workflow**. The end's
rules and its action run in a process of their own, as a loop's do, while the chat shows Working.

- **`none`** ends the run. Without conditions it ends at once.
- **`report`** writes the run's report to `report.md` in the task folder: the task, each step
  that ran and what it gave, the end's conditions, and the lines changed against the base.
- **`pull_request`** needs every change committed first: a file left uncommitted in the chat's
  worktree waits on you before the rules run. It then pushes the chat's branch to the remote
  (`origin`, else the only one) and opens a pull request into the base branch with the GitHub CLI
  (`gh`), signed in as you, with the report as its description. It looks for an open pull request
  of the branch first, so an end that runs again pushes to it and opens no second one. A push or
  a `gh` that fails, or no `gh` installed, waits on you with the reason. A branch with no commit
  of its own opens nothing.
- **`merge`** needs every change committed too, and the project's permission. It first merges the
  base branch as it is now (fetched from the remote) into the chat's branch, so the rules are
  checked on the exact commit that the base will become, and counted against the base as it is
  now. Then it moves the base on to that commit: a push to the remote, or, with none, the branch
  in the repository, moved on in the checkout that has it if one does. If the base moved on
  meanwhile, it merges and checks again, up to three times. A base that conflicts with the
  chat's branch waits on you: merge it by hand, then try the end again. A branch the base has
  already is not merged twice. When a rule fails after the base was merged in, the merge commit
  stays on the chat's branch, and the next try starts from it.

Merging also needs the project's permission (`allow_merge`), which is off by default, and never
goes into a protected branch: one the project lists in `protected_branches`, or one the host
protects, which cuadrilla asks the host with `gh`. A host that cannot be asked (no `gh`, no
sign-in, a host other than GitHub) counts as protecting it. If either stands in the way, the
chat waits on you and says which. With no remote, only the project's list counts and a merge is
a local one, and an end that opens a pull request leaves the chat In review
with its branch. In a folder without Git both leave it In review with its changes for you to
apply. The chat says why.

### The project's part

A workflow never names a repository's branch or tools. The project does, in the
`.agents/config.yaml` that already names its default workflow:

```yaml
# .agents/config.yaml
workflow: spec-build-approve
base: develop                      # else the remote's default branch
checks: ["pnpm test", "pnpm lint"]
protected_branches: [main, release/*]  # besides those the host protects
allow_merge: true                  # off unless set
```

`base` is a branch's name and `checks` a list of commands; either one malformed fails with the
file and the field. `checks_pass` reads `checks`. `protected_branches` is a list of branches,
names or shell patterns (`*` matches any characters, `?` one, `[…]` one of a set), and
`allow_merge` is `true` or `false`;
either malformed fails a merge with the file and the field. A broken setting does not stop a
lead from taking the file's `workflow`.

The base in a workflow is the branch the chat started from: the one you pick, else the project's
`base`, else the remote's default branch. Runs read `base`, `checks`, `protected_branches` and `allow_merge` as committed on the
repository's default branch (with no remote, the branch checked out in the folder you opened),
not from the chat's worktree or the branch it started on. An agent's edit to it has no effect
until it is merged there. The default branch is `origin`'s `HEAD` (with one remote of another
name, that one's); when git does not know it, the rule fails and says to run
`git remote set-head origin --auto`. In a folder without Git, the folder's own file is read.

### Roles

A role is a Markdown file in `.agents/roles/`: frontmatter (name, description, program, model,
tools, the files it may change), then its instructions. Files in `.claude/agents/` are read as
roles too. Lookup is the repo, then you (`~/.agents/roles/`), then built-in. The format and the
whole order: [configuration.md](configuration.md#roles). A step's agent may also make agents that
have no role file ([Sub-agents](#sub-agents)).

### Running

Only a new chat runs a workflow with steps: pick it in New chat, make it the project's
`workflow`, or let the chat's lead pick it ([Auto](#auto)). A lead that is no chat's, or a lead started inside a chat, runs its team instead
([Outside a chat](#outside-a-chat)); one started inside a chat with steps runs `default`'s.

The service runs the steps. It writes each step's row before the step starts and when it ends, so
a run resumes at the right step after a crash or sleep. A run keeps the workflow it started with,
so an edit applies from the next run.

- **One lead at a time.** The chat keeps one lead from start to end. At each agent step it takes
  the step's role (a lead's, whatever the role is, so it can still run agents), program, model
  and effort, in a new session. A step that names no program takes its role's, else the chat's,
  with the model and effort the chat started with unless the step sets them, or the workflow's
  `roles` do on Claude, whose models they name: a chat on another program keeps its own.
- **What a step's lead is told.** Its brief has the step's job, the chat's task as you gave it,
  what earlier steps handed over and their results, and what this step hands over. So every turn
  of the step has what it needs, in a new session too, and earlier steps' conversations are not
  in it.
- **When a step is done.** When its lead's last turn succeeded, none of its agents has a turn
  queued or running, nothing of it waits on you, and it handed over what it declares: its
  `output` file and one of its `results`. Then the next step starts by itself, and after the last
  the chat is In review.
- **When it is not.** A step without its output or result is asked once more. A turn that fails
  or is cut short (a crash, a sleep that killed it) is retried once. A second miss or failure, or
  a cap reached, puts the chat in Waiting on you with what happened: Retry starts the step again,
  in a new session; Stop ends the run, and the chat goes on as an ordinary conversation. A turn
  you stop yourself is neither retried nor moved on from: your next message goes on with the
  step.
- **Caps.** `turns` counts the turns of the step's lead, `cost_usd` what the turns of the step's
  whole team cost, and both are checked as each turn ends: the turns already running finish, and
  no next step starts. `minutes` runs from the step's start, and a turn still running when it is
  up is stopped.

Files that steps hand over live in the task folder (`.agents/tasks/<task>/`). cuadrilla leaves that
folder out of the chat's commits. The turns the runner queues itself (a step's start after the
first, a retry, a second ask) show in the chat as cuadrilla's, not as yours.

A message you send during a run goes to the current step's lead. At a gate or during parallel
steps the lead has no step: it answers you, and the next step starts once its turn has ended.
How to follow a run is in [Watching a run](#watching-a-run).

#### Sub-agents

A step's lead starts agents as `team` allows. With `sub_agents`, the step says it instead, for as
long as it runs:

| `from` | What the lead may start |
| --- | --- |
| `roles` | the saved roles in `roles`, and nothing else |
| `roles_and_own` | those, and agents it makes itself |
| `own` | only agents it makes itself |

- **`max_at_once`** counts the chat's agents with a turn queued or running. An idle agent that
  `send_message` gives more work counts again; one woken to answer a team message does not wait
  for a place. Left out, `team.max_subagents` holds.
- **`worktrees: shared`**: the agents work in the chat's one worktree, the first one that an agent
  of the chat made. **`separate`**: each has a worktree and branch of its own. When `team` shares
  one, they start from its last commit, and the step's lead merges the branches it keeps into it,
  because the next steps see only that one. Before there is one, the first agent's becomes it.
  Left out, `team.worktrees` holds. This is where agents work by default: the lead may still name
  another agent's worktree, for a review say.
- A role in `roles` is a [saved role](#roles) or one of the workflow's `roles`. It may not lead:
  such an agent would start agents that the step does not name.

**An agent the lead makes** gets instructions that the lead writes with the `make_agent` tool,
which only the lead of such a step has. They are kept in the chat, as a line that names the agent.
The agent has what the lead has when it makes it, never more: its program, its tools and the rest
of its loadout, its owned paths and its permission. It has none of the capabilities the lead or the
`worker` role lacks, and it starts no agents. A later step's lead, whose access may be less, cannot
give it work. So for agents that write files, give the step a role or `tools` that can:
the built-in `lead` role, which a step without a `role` takes, has no `Edit` or `Write`. This
stops accidents; it is no sandbox. A model for it comes from the workflow's `worker` role, unless
the lead names one.

#### At a gate

The question names what to look at: the file's path in the task folder, or the chat's changes for
`diff`. **Approve** goes on. **Send back** takes a comment on the lines after it, and any answer
that is not one of the options is a comment too, so nothing you write approves by accident:

```sh
cuadrilla decide 12 "Send back
Name the tables, and say who owns them."
```

**Stop the workflow** ends the run. A gate is yours to answer, and the file cannot name anyone
else: agents have no tool that answers it, cannot withdraw it, and `cuadrilla decide` refuses it
in an agent's turn. That keeps an agent from answering by mistake; it is no sandbox, since agents
run as you on your machine.

A `timeout` counts from when the gate opened, and is noticed the next time the chats are listed,
which the desktop app does while it is open; an answer that comes before that counts.

#### Loops

A loop is judged when its step (or its parallel block) is done. Results are looked at first; if
they hold, each `command` runs with `/bin/sh` in the chat's worktree, in a process of its own, for
at most 30 minutes. The chat stays Working meanwhile, and a check that dies is started again. The commands are the
workflow file's and run as you, outside any agent's sandbox: read a workflow from a repository you
do not know before you start a chat on it.

When the check does not pass, the run goes back. The brief of the steps that run again says which
round it is and why, and names two files in `.agents/tasks/<task>/history/`: the last answer of
the step that was judged, and the failed command's output. The outputs that the new round replaces
are kept there too. Each step starts in a new session, or, with `fresh_context: false`, goes on in
the session of its own last round.

With the rounds used up, the chat waits on you: **Run one more round**, **Go on anyway**, or
**Stop the workflow**. A gate or an outer loop that sends the run back to before a loop starts
that loop's rounds again.

#### Parallel steps

Each step has an agent of its own, on a branch and worktree that start from the last commit of the
chat's worktree (before it has one, from the branch the chat started from). It is told what a
step's lead is told, writes its `output` in the chat's task folder, gives its own result, and
commits its work: a step that leaves changes uncommitted is asked once more, as for a missing
output. It runs no agents of its own, so a chat refuses `sub_agents` there. Caps, the retry and Waiting on you apply to each step.

- **`all`**: once every step is done, cuadrilla merges their branches into the chat's worktree, in
  the order of the file. Before the chat has a worktree, the first step's becomes the chat's. Two
  steps that changed the same lines put the chat in Waiting on you with the files: merge the
  branch by hand, then choose **Join again**.
- **`first`**: each step is judged by `until` when it is done, its commands in its own worktree.
  The first that passes is taken and joined, and the others stop. If none passes, the chat waits
  on you, and Retry starts the block again with new agents.

A loop's next round has new agents too, which start from the joined work.

#### What a chat refuses

When it starts, so that no run stops half-way:

- a first step that is no agent step: the chat's first message goes to an agent;
- a role that does not load, or a lead's role among a step's `sub_agents`;
- parallel steps, or a loop or a branch with a rule, without `team: {worktrees: shared}`: they
  need the chat to have one worktree;
- parallel steps, or rules on the diff, in a folder without Git, which has nothing to join them
  with or to compare;
- `fresh_context: false` in a loop with parallel steps, whose agents are new in each round;
- an end with rules, or one that opens a pull request, without `team: {worktrees: shared}`: it
  delivers the chat's one worktree.

#### Watching a run

In the app, a chat that runs a workflow with steps shows them in a strip over the conversation,
the current one marked, with where the run is (`2 of 4`) or how it ended. The Progress panel lists
the same steps with each one's state (done, running, waiting on you, stopped, to come), above the
agents' cards. A step the run went back before, after a loop's round or a gate's Send back, is
"to come" again.

The Workflows view lists, under the editor, the project's runs of the open workflow, newest first.
Each run shows its chat, its status, when it started, how long it took and what it cost. It also
has a row for every step it ran: a step run again (a loop's next round, a Send back, a Retry of a
parallel block) gets a row per round, and the steps of a parallel block show under it. A row shows
the agent (role, program and model), the time, the cost and the result.

A step's cost is what its team's turns cost, from its start to the next step's: the chat's lead
and every agent below it, or for a step of a parallel block its own agent and those below it. The
run's cost adds up its steps', without counting those of a block twice. The model of a finished
step is the one the workflow or the chat set; one that only its role file sets is not shown.

The service gives the same as JSON: `GET /api/projects/<project>/chats/<chat>/steps` for a chat's
latest run (`{run}`, `null` without one), and `GET /api/projects/<project>/workflows/<name>/runs`
for a workflow's runs (`{runs}`, the latest 20, or `?limit=` up to 100).

#### Trying a workflow on an issue

Try on an issue, under the editor in the Workflows view, runs the open workflow on one of the
folder's open issues before you trust it. It starts a chat titled `Trial: …` whose first message
is the issue, as a chat started from the issue would get it. The chat runs the saved file, so Try
waits until your changes are saved, and only a workflow with steps can be tried.

A trial runs as any chat does, in worktrees of its own on `orch/` branches, until its end. There it
checks the end's rules as usual. A merge or a pull request is then not carried out: the chat says
what a run would have done (`would have merged orch/… into main`), and nothing is merged, pushed
or opened. A report or `none` ends as usual. When a rule fails, the trial waits on you as any run
does. Its agents can't change an issue's status, and the issue is not linked to the chat, so the
Issues view and the tracker are left as they are.

The trial's run shows in the run history with a `trial` mark, its end's row saying what it would
have done. Delete the chat to remove its worktrees and branches.

The service takes `"trial": true` with `workflow` on `POST /api/projects/<project>/chats`; the run
views give each run's `trial`.

### Files without steps

A file without `steps` is one agent step that runs as described in the rest of this page: its
`lead`, ending in a pull request, or in a report with `finish.pr: false`. In a
file with `steps`, `messaging`, `team`, `gates.questions`, `finish.commits` and `finish.curator`
keep their meaning, applied to each step and its lead: `team` is the default that a step's
`sub_agents` overrides, and `siblings` are the agents of one step, or of the parallel steps
beside it. `roles` becomes optional, `lead` included: an entry changes a role's model or effort
for this workflow. `gates.plan`, `gates.pr`, `review` and `finish.pr` are refused there, since the
steps and the end say the same thing.

### Outside a chat

A lead that is no new chat's, such as the project's lead (`cuadrilla ask`), a lead the
orchestrator starts, `cuadrilla spawn -r lead --workflow NAME` or the desktop app's **Review
with agents**, runs no steps. Given a workflow with steps and a `lead` role, it runs the file as
one team, as a file without steps would be run, with its `roles`, `team`, `messaging`,
`gates.questions`, `finish.commits` and `finish.curator`, and the rest taken from its steps and
end:

| Outside a chat | Is on when |
| --- | --- |
| `gates.plan`, the plan waits for you | a gate follows the first agent step |
| `gates.pr` and `finish.pr`, a pull request after you agree | the end opens a pull request or merges |
| `review.reviewer` | the last agent step that gives results has a role of `roles` other than `lead`: that role. It checks each slice (`target: slices`) when it also works among sub-agents in worktrees of their own, else the `diff` |
| `team.worktrees: separate` | the steps have a parallel block, or sub-agents in worktrees of their own |

So each of the eight built-ins written before steps runs outside a chat as it did then. A file
with steps and no `lead` role is refused there: only a chat runs it. A lead started inside a
task whose workflow has steps, without a workflow of its own, runs `default`'s team.
