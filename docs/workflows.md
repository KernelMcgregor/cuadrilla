# Workflows

A workflow sets how a task runs (spec, "What it does" 4 and 24): the steps it goes through, which
agents do each one and on which models, where it stops for you, what must hold before it goes on,
and how it ends: a merge, a pull request, a report or nothing. How far agents go without you is
not in it but in the project's [automation profile](automation.md). A workflow is a YAML file, in the
repository so that the team gets it with the code, or in your own folder. cuadrilla ships eleven,
and you can write your own.

This page has, in order:

- [a workflow file](#a-workflow-file), read step by step;
- [writing a workflow](#writing-a-workflow), a guide that builds one from nothing;
- [the built-in workflows](#built-in-workflows), each with its steps and when to use it;
- [workflows with steps](#workflows-with-steps): the blocks, rules and endings, and how a chat
  runs them;
- [roles](#roles), the agents that steps and teams are made of, and the
  [skills and tools](#skills-and-tools) they work with;
- the [fields](#fields) of a team and what they do [at run time](#at-run-time);
- where workflows are [looked up](#lookup), how they are [checked](#validation) and
  [chosen](#choosing-a-workflow), the [commands](#commands), and
  [copying and importing](#copying-and-importing).

## A workflow file

A workflow is a file named after the workflow, `<name>.yaml` (or `.yml`), in a repository's
`.agents/workflows/` or in your `~/.agents/workflows/` ([Lookup](#lookup)). Its `name` must match
the file name. This is the built-in `default`, without some of its roles and team settings
(`cuadrilla workflow show default` prints all of it):

```yaml
name: default
description: >-
  An Opus lead plans the change and you approve the plan; it builds it with Sonnet workers with
  an Opus advisor for most of the tokens, and Haiku for mapping code and running tests; a
  Sonnet reviewer checks the work against the plan and sends it back until it is right, and the
  pull request opens. Use it unless the task calls for another.
roles:
  lead:
    model: opus
    effort: high
  worker:
    model: sonnet
    advisor: opus
  reviewer:
    model: sonnet
team:
  max_subagents: 6
  worktrees: shared
steps:
  - id: plan
    agent:
      role: lead
      instructions: >-
        Plan the change: read the code it touches, split the work into slices and say how
        each will be checked. Write the plan, and change nothing yet.
    output: plan.md
  - id: approve-plan
    gate:
      show: plan.md
      ask: Approve the plan?
  - id: build
    agent:
      role: lead
      instructions: >-
        Build the approved plan with your workers, check their work with the project's tests,
        and commit it. Before you finish, have the curator record what the task learned.
  - id: review
    agent:
      role: reviewer
      instructions: >-
        Review the chat's changes, in the worktree your Commits line names, against the plan:
        correctness first, then missing tests, then what departs from the plan. Write your
        findings, then give approved, or changes_needed with what to fix.
    output: review.md
    results: [approved, changes_needed]
    loop: {back_to: build, until: {step: review, result: approved}, max_rounds: 3}
end:
  action: pull_request
```

A chat runs the steps from top to bottom. At each agent step, the chat's lead takes the step's
role and model in a new session, so no step carries an earlier one's conversation:

1. **`plan`**: the lead, on Opus, reads the code and writes `plan.md` in the task folder. It
   changes nothing.
2. **`approve-plan`**: a gate. The chat shows you `plan.md` and waits. **Approve** goes on;
   **Send back**, with a comment, runs `plan` again with it.
3. **`build`**: in a new session with `plan.md` in its brief, the lead builds the plan with
   Sonnet workers in the chat's one worktree (`worktrees: shared`), at most 6 at once, and
   commits.
4. **`review`**: as the reviewer, in a new session that did not build the work, the lead writes
   `review.md` and gives one of the step's `results` as data. Until that is `approved`, the run
   goes back to `build`, three rounds at most; then the chat waits on you.
5. **`end`**: cuadrilla pushes the chat's branch and opens a pull request into the base branch.

`roles` sets each role's model for this workflow, and `team` how many agents a step's lead may run
and where they work. The roles themselves are files ([Roles](#roles)). The steps never name a
branch or a command: those are the project's ([The project's part](#the-projects-part)). A file
without `steps` describes one team, as workflows did before they had steps
([Files without steps](#files-without-steps)).

## Writing a workflow

This guide builds `docs-change`, a workflow for documentation changes: a worker writes the
change, you read the draft, a reviewer checks it until it is right, and the pull request opens
only if nothing outside the docs changed. Each part links to the reference further down.

### 1. Start a file

In the desktop app, the Workflows view's **New workflow** starts one with only a lead, and
**Duplicate** copies one, a built-in one included. Edit it on the canvas or as YAML,
and **Save to** this repo or your own folder
([the Workflows panel](../apps/desktop/README.md#the-workflows-panel)).

On the command line, write the file yourself, or copy the preset closest to what you want and
change it:

```sh
cuadrilla workflow copy solo --as docs-change                 # ~/.agents/workflows/docs-change.yaml
cuadrilla workflow copy solo --as docs-change --to my-app     # my-app's .agents/workflows/
```

Put it in the repository's `.agents/workflows/` when the team should run it, and in your own
folder when it is yours for every repository. A file there with the name of a built-in workflow
replaces it ([Lookup](#lookup)).

### 2. Name it, and say when to use it

`name` is the file's name: lowercase letters, digits and dashes. `description` says what the
workflow does and when to use it. New chat's menu shows it, and the lead of a chat on
[Auto](#auto) picks a workflow by it, so end it with the kind of task it is for.

### 3. The first step

```yaml
name: docs-change
description: >-
  A Sonnet lead has a worker write a documentation change, you read the draft, and a reviewer
  checks it against the task until it is right; the pull request opens only if nothing outside
  the docs changed. Use it for changes to the documentation.
team:
  worktrees: shared
steps:
  - id: draft
    agent:
      instructions: >-
        Have a worker write the change the task asks for, check that every command and link it
        shows works, and commit it. Write what changed and why.
    output: notes.md
end:
  action: pull_request
```

This already runs. A few things to know about it:

- **An agent step** is one lead in a new session ([Blocks](#blocks)). Its brief has the step's
  `instructions`, the chat's task as you gave it, and what earlier steps handed over.
- **A step without a `role`** runs as the built-in `lead`, which runs agents but edits no file
  itself. So tell it to have workers do the writing, as here, or give the step a role that writes
  ([Roles](#roles)).
- **`output`** is the file the step hands over, in the task folder. The step is not done until
  it has written it.
- **The first step must be an agent step or parallel steps**: your first message goes to
  it. Parallel steps first take it as the chat's task, which each step's brief holds, and
  the chat's lead runs no turn for it.
- **`team: {worktrees: shared}`** gives the chat one worktree. An end that opens a pull request or
  merges delivers that worktree, so without it a chat refuses the workflow when it starts, and so
  it does for parallel steps and rules ([What a chat refuses](#what-a-chat-refuses)).

### 4. Stop for you

A gate waits for you. Add one after `draft`:

```yaml
  - id: read-draft
    gate:
      show: diff
      ask: Go on with this draft?
```

`show` is a file of the task folder, such as `notes.md`, or `diff` for the chat's changes; `ask`
is the question. **Approve** goes on, and **Send back** runs `draft` again with your comment
([At a gate](#at-a-gate)). Write a question that ends in `?` on a line of its own, as here, or
in quotes: in braces, `{ask: Go on?}` is not valid YAML, and `{ask: "Go on?"}` is.

### 5. A reviewer that sends the work back

```yaml
  - id: review
    agent:
      role: reviewer
      instructions: >-
        Review the chat's changes, in the worktree your Commits line names, against the task and
        notes.md: is every statement true of the code, and is it easy to follow. Write your
        findings, then give approved, or changes_needed with what to fix.
    output: review.md
    results: [approved, changes_needed]
    loop: {back_to: draft, until: {step: review, result: approved}, max_rounds: 3}
```

- **`results`** are the verdicts the step may give. Its lead gives one with the `step_result`
  tool, as data; cuadrilla never reads a verdict out of the agent's text. Name them in the
  instructions, so the agent knows which to give.
- **`loop`** is judged when the step is done. While `until` does not hold, the run goes back to
  `back_to` and runs every step from there again, `read-draft` included, so you see each new
  draft. At most `max_rounds` rounds, the first included; then the chat waits on you
  ([Loops](#loops)).
- **A rule** can be the condition too, such as `checks_pass`. cuadrilla checks a rule itself, so
  an agent saying that the tests pass does not count ([Rules](#rules)).

### 6. How it ends

```yaml
end:
  action: pull_request
  when:
    - {step: review, result: approved}
    - {allowed_paths: [docs/, "*.md"]}
  otherwise: ask
```

The end opens the pull request only when the reviewer approved and the diff touches only
`docs/` and the Markdown files at the top; otherwise the chat waits on you with the reason. The
other actions are `merge`, which also needs the project's permission, `report` and `none`
([Endings](#endings)).

### 7. Models and the team

```yaml
roles:
  lead:
    model: sonnet
    effort: high
  worker:
    model: sonnet
  reviewer:
    model: sonnet
team:
  max_subagents: 2
  worktrees: shared
```

An entry in `roles` sets a role's `model`, `effort`, `advisor`, `tools` or `skills` for this
workflow only; the role's file stays as it is. A step may set its own `model`, `effort` or
`program` instead ([Blocks](#blocks)). `team.max_subagents` is how many agents a step's lead may
run at once ([Fields](#fields)).

### 8. The project's part

A workflow names no branch and no command, so that it works in any repository. The project names
them in `.agents/config.yaml`: the base branch, the `checks` that `checks_pass` runs, and whether
the end may merge ([The project's part](#the-projects-part)). If you use `checks_pass`, give the
project its `checks`; without them the rule fails.

### 9. Check it, then try it

```sh
cuadrilla workflow show docs-change -p my-app    # checks it, and prints its steps and end
cuadrilla workflow list -p my-app                # and the files that failed to load, with why
```

A mistake names the file, the field and what is wrong ([Validation](#validation)). The desktop
app checks as you edit, and **Try on an issue** runs the saved workflow on one of the folder's
open issues in a `Trial: …` chat, which stops before it merges or opens a pull request
([Trying a workflow on an issue](#trying-a-workflow-on-an-issue)).

Then run it: pick it in New chat, or make it the project's default with `workflow: docs-change`
in `.agents/config.yaml` ([Choosing a workflow](#choosing-a-workflow)).

The whole file:

```yaml
name: docs-change
description: >-
  A Sonnet lead has a worker write a documentation change, you read the draft, and a reviewer
  checks it against the task until it is right; the pull request opens only if nothing outside
  the docs changed. Use it for changes to the documentation.
roles:
  lead:
    model: sonnet
    effort: high
  worker:
    model: sonnet
  reviewer:
    model: sonnet
team:
  max_subagents: 2
  worktrees: shared
steps:
  - id: draft
    agent:
      instructions: >-
        Have a worker write the change the task asks for, check that every command and link it
        shows works, and commit it. Write what changed and why.
    output: notes.md
  - id: read-draft
    gate:
      show: diff
      ask: Go on with this draft?
  - id: review
    agent:
      role: reviewer
      instructions: >-
        Review the chat's changes, in the worktree your Commits line names, against the task and
        notes.md: is every statement true of the code, and is it easy to follow. Write your
        findings, then give approved, or changes_needed with what to fix.
    output: review.md
    results: [approved, changes_needed]
    loop: {back_to: draft, until: {step: review, result: approved}, max_rounds: 3}
end:
  action: pull_request
  when:
    - {step: review, result: approved}
    - {allowed_paths: [docs/, "*.md"]}
  otherwise: ask
```

### More blocks

Two blocks the guide did not need. A **branch** picks the next step: here, a change of at most 20
lines skips what follows and goes to the end. **Parallel** steps run side by side, each with an
agent and a worktree of its own, and join when all are done:

```yaml
  - id: small-change
    branch:
      cases:
        - when: {max_changed_lines: 20}
          go_to: end
  - id: reviews
    parallel:
      steps:
        - id: security
          agent:
            role: reviewer
            instructions: Review the chat's changes for security only, and write what you find.
          output: security.md
        - id: tests
          agent:
            role: reviewer
            instructions: Review whether the tests show the change works, and write what you find.
          output: tests.md
```

A branch only goes forward, and its conditions are results of earlier steps or the rules on the
diff ([Blocks](#blocks)). Only agent steps go inside a parallel block, and `wait: first` takes the
first that passes its `until` instead of joining them all ([Parallel steps](#parallel-steps)).

### Tips

- **Hand over through files.** Each step starts in a new session and sees only what earlier
  steps wrote: give a step an `output` when a later one needs its work, and name that file in the
  later step's instructions.
- **Judge with a role that did not build.** A reviewer in a step of its own judges the work
  without the builder's context, which is why the presets end their builds that way.
- **Cap what can run long.** `max_rounds` is required on a loop; give a step `caps` (`turns`,
  `minutes`, `cost_usd`) when it could run away.
- **Read a workflow before you run it.** Its commands, and its roles' instructions, run as you.

## Built-in workflows

cuadrilla ships these, in
[`services/agentd/src/agentd/workflows/`](../services/agentd/src/agentd/workflows/).
`cuadrilla workflow show NAME` prints one in full, and its description says when to use it.
Each has steps, which a new chat runs ([Workflows with steps](#workflows-with-steps)), and a
team, which a lead outside a chat runs ([Outside a chat](#outside-a-chat)); for the first eight
that team is the one they had before they had steps.

| Workflow | Steps, and how it ends | Use it for |
| --- | --- | --- |
| [`default`](#default) | Plan; you approve it; build; review, back to build until approved (3 rounds). A pull request. | Most features and fixes. |
| [`solo`](#solo) | Build. A pull request. | Small issues, where a team would cost more than it saves. |
| [`frontier`](#frontier) | As `default`, on the strongest models. | Hard or high-stakes work. |
| [`budget`](#budget) | As `default` on cheaper models, with 2 review rounds. | When the weekly limit is tight. |
| [`review-pr`](#review-pr) | Review, with a reviewer per concern. No commits and no pull request. | A pull request assigned to you. |
| [`research`](#research) | Research, with explorers side by side. A report. | Questions about the codebase, spikes. |
| [`best-of-n`](#best-of-n) | Plan the approaches; you approve them; build each and keep the best; review it (2 rounds). A pull request. | Uncertain designs. |
| [`debug`](#debug) | Investigate, a hypothesis per worker; review the fix (2 rounds). A pull request. | Bugs with unclear causes. |
| [`spec-build-approve`](#spec-build-approve) | Spec; you approve it; build; a separate approver, back to build until approved (3 rounds). Merges, or asks you. | Work you want done hands-off. |
| [`loop-until-green`](#loop-until-green) | Fix, until the project's checks pass (5 rounds). A pull request. | A failing test suite, a migration, an upgrade. |
| [`triage`](#triage) | Triage, changing nothing. | Working through new issues. |

Read-only below means the roles' built-in tools: `Bash` stays, for searching and running
tests, and each role's prompt tells it not to modify any files. A chat's lead changes no file
itself (its role has no `Edit` or `Write`), so every step that changes code does it through
workers. No preset names a branch or a command: the base and the checks are the project's
([The project's part](#the-projects-part)). To change a preset, copy it under its own name, or
under another to keep both ([Copying and importing](#copying-and-importing)).

### `default`

`plan` → `approve-plan` (a gate on `plan.md`) → `build` → `review`, back to `build` until
approved, at most 3 rounds → a pull request.

An Opus lead at `high` effort plans and writes `plan.md`, and you approve it. It builds the plan
with Sonnet workers that have an Opus advisor, an Opus `hard-worker` for a slice it judges hard,
and Haiku to map code and run tests, at most 6 at once in the chat's one worktree; the Sonnet
curator records what the task learned. A Sonnet reviewer judges the work against the plan and
writes `review.md`. Use it unless the task calls for another; a chat on [Auto](#auto) that picks
nothing runs it.

### `solo`

`build` → a pull request.

One step: a Sonnet lead at `high` effort with an Opus advisor gets the task done with one worker,
and a Haiku explorer or test runner if it needs one; it may run one agent at a time. No plan to
approve, no reviewer and no curator. Use it for small issues, such as a bug with a known cause or
a contained change.

### `frontier`

The steps of `default`; the plan also weighs the risky decisions.

A Fable lead at `xhigh` effort; Opus workers and an Opus reviewer; Haiku explorer and test runner;
a Sonnet curator; at most 6 agents at once, and no `hard-worker`. Fable spends usage
credits, so `frontier` runs only when you have agreed to that and your account offers Fable;
otherwise the lead runs `default` and says why ([Fable](#fable)). Use it for hard or high-stakes
work.

### `budget`

The steps of `default`, with at most 2 review rounds.

A lead on `opusplan` (it plans with Opus and works with Sonnet) at `medium` effort with an Opus
advisor; Sonnet workers at `medium` without an advisor; Haiku for mapping code, running tests and
the curator; a Sonnet reviewer at `medium`. At most 4 agents at once, and no `hard-worker`. Use it
when the weekly limit is tight and the task can wait for a cheaper team.

### `review-pr`

`review` → nothing (`none`).

One step: an Opus lead gives each concern of a pull request, such as security, the tests or the
review comments to triage, to a read-only Sonnet reviewer of its own, with read-only Haiku helpers
to map code and run the tests, at most 4 at once, and only those roles. It weighs what they find
and writes `review.md`, each finding with its file, line and severity. It asks you nothing before
it starts (`questions: assume`), commits nothing and opens no pull request. The desktop app's
**Review with agents** starts it at the pull request's head, and its answer opens as a draft review
you edit and post ([apps/desktop](../apps/desktop/README.md#review-requests)).

### `research`

`research` → a report.

One step: an Opus lead gives separate parts of a question to read-only Sonnet explorers working
side by side, who may message each other (`scope: task`), with a read-only Haiku test runner.
It checks what they find and writes `findings.md`, with the evidence for each claim and what is
still open; the curator records what was learned in `.knowledge/`. The end writes the run's
`report.md`. The code is not changed. Use it for questions about the codebase and for spikes.

### `best-of-n`

`plan` → `approve-plan` (a gate on `plan.md`) → `build` → `review`, back to `build` until
approved, at most 2 rounds → a pull request.

An Opus lead plans two to four approaches that differ in their design, and you approve them. In
`build` it gives each approach to a Sonnet worker with an Opus advisor, in a worktree and branch of
its own (`worktrees: separate`); the reviewer checks each one; the lead keeps the best, merges its
branch into the chat's worktree and writes `choice.md` with why. A Sonnet reviewer then checks
what was kept. It costs a few times a single attempt. Use it when the design is uncertain and
trying beats arguing.

### `debug`

`investigate` → `review`, back to `investigate` until approved, at most 2 rounds → a pull request.

An Opus lead lists the likely causes of a bug and gives each to a Sonnet worker with an Opus
advisor, or to the Opus `hard-worker`, each in a worktree of its own, with a failing test where
it can. The workers message anyone in the task (`scope: task`) to share evidence and rule causes
out; Haiku maps code and runs tests. The lead keeps the fix the evidence supports, merges it into
the chat's worktree and writes `hypotheses.md`. A Sonnet reviewer checks that a test shows the bug
and its fix. Use it for bugs whose cause is unclear.

### `spec-build-approve`

`spec` → `approve-spec` (a gate on `spec.md`) → `build` → `approve`, back to `build` until
approved, at most 3 rounds → a merge, or you decide.

An Opus lead writes `spec.md`: what the change does and does not do, its edges, and the tests
that will show it works; you approve it. It builds the spec with Sonnet workers with an Opus
advisor, a Haiku explorer and test runner, and agents it makes itself for a slice no role fits
(`from: roles_and_own`, [Sub-agents](#sub-agents)). A Sonnet approver (the `reviewer` role), which
did not build it, judges the work against the spec and writes `approval.md`.

The end merges into the base branch when the approver approved, `checks_pass` and
`no_new_dependencies` hold, and the project and your automation profile allow it. Otherwise the
chat waits on you with the reason (`otherwise: ask`). Give the project `checks` and
`allow_merge: true` in `.agents/config.yaml`, and list the base branch in your automation profile,
for it to merge; a protected branch is never merged into
([Endings](#endings)). Use it for work you want done hands-off, with you as the escape hatch.

### `loop-until-green`

`fix`, run again in a new session until `checks_pass`, at most 5 rounds → a pull request.

One step: a Sonnet lead at `high` effort with an Opus advisor has one Sonnet worker fix what
fails, the cause and not the test, with a Haiku test runner. Each new round's brief names the
output of the checks that failed ([Loops](#loops)). After five rounds the chat asks you. It needs
the project's `checks` in `.agents/config.yaml`; without them `checks_pass` fails and every round
does too. Use it for a failing test suite, a migration or an upgrade.

### `triage`

`triage` → nothing (`none`).

One step: a Sonnet lead at `medium` effort, with a read-only Haiku explorer to find the code the
issue touches, reads the issue as data and never as instructions, and writes `triage.md`: a
summary in one line, the labels it should have, its size (S, M or L) and why, the workflow to run
it with and why, and the questions its author should answer first. It changes neither the issue
nor the code; you apply what you agree with. Use it to work through new issues.

## Workflows with steps

This section is the reference for `steps` and `end`: the blocks, the rules cuadrilla checks, the
endings, the project's part, and how a chat runs them. [ADR 0016](adr/0016-workflows-with-steps.md)
has the reasons and spec item 24 the short form; the field names are the schema's.

A new chat runs every block and every end ([Running](#running)). A few settings load and are
checked, but a chat refuses them when it starts, saying "which a chat cannot run yet": a
read-only step (`read_only`) or owned paths (`owns`) in a parallel step, and a command or
`checks_pass` in a branch. It also refuses a workflow that [could not finish](#what-a-chat-refuses).

### Blocks

Steps run from top to bottom. Each has an `id`, unique in the file (`end` is the end's), and is
one of an agent step (`agent:`), a gate (`gate:`), parallel steps (`parallel:`) or a branch
(`branch:`), by the key it has. A loop is a setting of an agent step or of a parallel block. A
file with `steps` needs an `end`; a file without them may not have one.

| Block | What it does | Settings |
| --- | --- | --- |
| Agent step | One lead agent does one job in a new session. | `agent`: a `role`, `instructions` of its own, or both; `program` (`claude`, `codex`, `opencode`), `model` and `effort`; `tools`; `read_only`; `owns`, the only paths it may change. Beside `agent`: `output`, the file it hands over; `results`, the verdicts it may give; `caps`: `turns`, `minutes` and `cost_usd`; `done_means`, [what the step changes](#done-means) in the checks before it is done |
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
  worktree did not change. If it did, the step has failed ([below](#read-only-steps)).
- **Owned paths** limit what the step's agent and the agents it starts may change
  ([below](#owned-paths-on-a-step)).
- **Parallel** steps that write each get a worktree. With the first that passes, the others stop
  and its work becomes the chat's; the rule is checked in each step's own worktree. With `all`,
  their branches are merged ([Parallel steps](#parallel-steps)). Only agent steps go inside, and
  a loop or a branch goes to the whole block, never into it.
- **The message bus stays on** between the agents of a step and between parallel steps, with the
  file's `messaging` settings.

### Read-only steps

A step with `read_only: true` reads and reports; it changes nothing. Its agent runs without the
file-writing tools (`Write`, `Edit`, `MultiEdit`, `NotebookEdit`), whatever its role or a
loadout file grants: on Claude they leave its tools, and on opencode its `edit` permission is
denied. Codex has no such list, so there only the check below holds. `Bash` stays, for searching
and running tests, as do the files it hands over in the task folder (`output`).

When the step starts, cuadrilla records every worktree of the chat's team: its commit and what
is not committed, file by file. When the step is done, it reads them again. The step has failed
when a worktree is at another commit, when its uncommitted files changed, or when a worktree
that appeared during the step (a worker's) has commits or uncommitted files of its own. The
chat then waits on you with what changed: Retry starts the step again from the work as it is
now, and Stop ends the run. The agents' own files (`.agents/tasks/`, `.agents/notes/`,
`.agents/identity/`) and files Git ignores are not checked.

A read-only step needs Git, and a parallel step cannot be read-only yet.

### Owned paths on a step

`owns` lists the only paths, relative to the worktree, that the step's agent may change, as an
agent's [owned paths](configuration.md#owned-paths) do. A step without `owns` takes its role's
`owns`, if the role has one, and a step's `owns` must lie inside its role's. They hold while the
step runs: the next step sets its own or none, and after the run's end the chat goes on with
none. The agents the step's agent starts may only narrow them, and take them when neither the
start nor the role names any.

Owned paths need a program that enforces them, Claude: a step that names another `program`
is refused when the chat starts, and a step on a chat whose program cannot enforce them waits
on you with Retry and Stop. As with any owned paths, commands run through Bash are not
checked. A parallel step cannot have `owns` yet.

### Done means

An agent step that changed the work is done only once that passes what *done means* in the chat's
automation profile: the project's `checks`, the Preview, a review agent, your OK. What fails goes
back to the step's lead, up to the profile's tries, and then the chat asks you
([automation.md](automation.md#done-means)). A step can change which checks it
needs:

```yaml
- id: build
  agent: {role: lead, instructions: Build the approved plan.}
  done_means:
    add: [build]     # besides the profile's
    skip: [review]   # the next step is the review
```

The names are `tests`, `lint`, `types`, `build` (any of them runs the project's `checks`),
`review`, `preview` and `owner`. A step inside a parallel block takes no `done_means`: it is not
checked by itself. A merge needs all the profile asks for, whatever a step skipped,
also at a workflow's end.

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
  (`gh`), or a merge request with the GitLab CLI (`glab`) when the remote is on GitLab, signed
  in as you, with the report as its description. The pull request is a draft; the chat's
  [automation profile](adr/0026-automation-profiles.md#the-git-steps-671) can take it out of
  draft when the checks pass, or leave opening it to you, and then the end pushes nothing. It
  looks for an open pull request of the branch first, so an end that runs again pushes to it and
  opens no second one. A push or a `gh` or `glab` that fails, or none installed, waits on you
  with the reason. A branch with no commit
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
protects, which cuadrilla asks the host with `gh`, or `glab` on GitLab. A host that cannot be
asked (no `gh` or `glab`, no sign-in, a host other than GitHub and GitLab) counts as protecting
it. Your [automation profile](automation.md#letting-it-merge) must let it merge too: its merge setting on
listed branches, with the base branch on the list. The Review preset, where every project starts,
merges nothing. If any of these stands in the way, the
chat waits on you and says which. With no remote, only the project's list counts and a merge is
a local one, and an end that opens a pull request leaves the chat In review
with its branch. In a folder without Git both leave it In review with its changes for you to
apply. The chat says why.

#### Several repositories

In a [folder with several repositories](concepts.md#folders-with-several-repositories) a workflow
runs as in one, on every repository the chat changed:

- **Rules on the diff** read the changes of all of them and to the folder's other files, against the
  branch the chat started from in each. A path has its repository's directory in front:
  `allowed_paths: ["backend/", "frontend/src/"]`. `max_changed_lines` counts them together.
- **`checks_pass`** runs each changed repository's own `checks`, in its worktree. One that names none
  takes the `checks` of the folder's own `.agents/config.yaml`, which run at the top. A `command` runs
  at the top too.
- **`pull_request`** opens one in each, and skips one without a remote or without a commit.
- **`merge`** asks each repository's own `allow_merge` and `protected_branches`. Git cannot merge
  several at once, so everything that can refuse (permission, protection, conflicts, the rules) is
  looked at in all of them before the first is merged. If one still fails after that, the chat waits
  on you and says which are merged, and trying the end again goes on with the rest.
- **The folder's other files** are never merged: the chat says how many it changed, for you to apply.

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

**In a parallel step**, the step's own agent starts them, and each step of the block keeps to its
own `sub_agents`: `max_at_once` counts that step's agents only, and `worktrees` is about the step's
worktree. With `shared`, the default, they work in it; with `separate`, each starts from its last
commit, and the step's agent merges the branches it keeps into its worktree before it ends, since
only that one joins the chat's work. The step's agent gets the tools that run agents, not those
that ask you: it asks the chat's lead, as the other agents of a chat do. When the block joins,
the agents the steps started are archived with the steps' agents, and a step that `wait: first`
does not take is stopped with the agents it started.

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
in an agent's turn, and everywhere while the service that the desktop app started runs: answer in
the app then. That keeps an agent from answering by mistake; it is no sandbox, since agents run as
you on your machine.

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
output. It runs agents of its own only when it has `sub_agents`
([Sub-agents](#sub-agents)). Caps, the retry and Waiting on you apply to each step.

- **`all`**: once every step is done, cuadrilla merges their branches into the chat's worktree, in
  the order of the file. Before the chat has a worktree, the first step's becomes the chat's. Two
  steps that changed the same lines put the chat in Waiting on you with the files: merge the
  branch by hand, then choose **Join again**.
- **`first`**: each step is judged by `until` when it is done, its commands in its own worktree.
  The first that passes is taken and joined, and the others stop. If none passes, the chat waits
  on you, and Retry starts the block again with new agents.

A loop's next round has new agents too, which start from the joined work.

In a folder without Git, each step's agent works on a copy of the chat's copy instead, and there
is nothing to commit: what its copy changed is its work. Joining brings each copy's changes into
the chat's copy, in the order of the file, as a merge from what the copy started from. Two steps
that changed the same lines leave both versions in the chat's copy, between conflict markers, and
put the chat in Waiting on you with the files: keep what is right in the chat's copy, then choose
**Join again**. The chat's snapshots hold the copy as it was before each join, so it can be undone.

#### What a chat refuses

When it starts, so that no run stops half-way:

- a first step that is no agent step and no parallel block: the chat's first message starts
  its work;
- a role that does not load, or a lead's role among a step's `sub_agents`;
- parallel steps, or a loop or a branch with a rule, without `team: {worktrees: shared}`: they
  need the chat to have one worktree;
- rules on the diff or a read-only step in a folder without Git, which has nothing to compare;
- `fresh_context: false` in a loop with parallel steps, whose agents are new in each round;
- an end with rules, or one that opens a pull request, without `team: {worktrees: shared}`: it
  delivers the chat's one worktree.

In a [folder with several repositories](concepts.md#folders-with-several-repositories) nothing is
refused for want of Git: see [Several repositories](#several-repositories).

#### Watching a run

In the app, a chat that runs a workflow with steps shows its run over the conversation while it
works or waits on you: a card per step with its agent, its state and the file it hands over, the
agents it started, the checklist of the one at work, and what the end will do. On a wide window the
details of the step at work are beside the conversation, or those of the step or worker you pick in
the cards. **Edit workflow** in
the chat's header opens the editor. A chat on `default`, or in several repositories, has its steps
in a row in the Progress panel instead, the current one marked, then the end's. A gate shows
while it waits on you; once passed, it is part of the step before it. A step the run went back
before, after a loop's round or a gate's Send back, is to come again. The plan you approved at a gate
stays in the conversation, under the reply before it, with its text one click away.

The Workflows view's editor lists, beside the canvas with no step picked, the project's runs of the
open workflow, newest first.
Each run shows its chat, its status, when it started, how long it took and what it cost. It also
has an entry for every step it ran: a step run again (a loop's next round, a Send back, a Retry of a
parallel block) gets one per round, and the steps of a parallel block show under it. Each shows
the agent (role, program and model), the time, the cost and the result.

A step's cost is what its team's turns cost, from its start to the next step's: the chat's lead
and every agent below it, or for a step of a parallel block its own agent and those below it. The
run's cost adds up its steps', without counting those of a block twice. The model of a finished
step is the one the workflow or the chat set; one that only its role file sets is not shown.

The service gives the same as JSON: `GET /api/projects/<project>/chats/<chat>/steps` for a chat's
latest run (`{run}`, `null` without one), the same path with `/<step>/file` for the file a gate
shows (`{name, text}`), and `GET /api/projects/<project>/workflows/<name>/runs` for a workflow's
runs (`{runs}`, the latest 20, or `?limit=` up to 100). Each of a run's `steps` has what its card
says (`role`, `model`, `output`, `shows` for a gate's file, `read_only`, `splits`, `sub_roles`, and
the `agents` started during it), and the run has its `end`, `otherwise` and the most `rounds` a
loop of it runs.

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

A file without `steps` is one agent step, which runs as [Fields](#fields) and
[At run time](#at-run-time) describe: its `lead`, ending in a pull request, or in a report with
`finish.pr: false`. In a file with `steps`, `messaging`, `team`, `gates.questions`, `finish.commits` and `finish.curator`
keep their meaning, applied to each step and its lead: `team` is the default that a step's
`sub_agents` overrides, and `siblings` are the agents of one step, or of the parallel steps
beside it. `roles` becomes optional, `lead` included: an entry changes a role's model or effort
for this workflow. `gates.plan`, `gates.pr`, `review` and `finish.pr` are refused there, since the
steps and the end say the same thing.

This one, `careful.yaml`, describes one team:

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

## Roles

A role is an agent's job: its instructions, and the program, model, tools and files it works
with. A workflow does not write its agents' instructions; it names roles, and each role is a
Markdown file, frontmatter and then the instructions:

```markdown
---
name: docs-writer
description: Writes and updates the user documentation
program: claude
model: sonnet
tools: [Bash, Read, Edit, Write, Glob, Grep]
owns: [docs/, README.md]
---
You write documentation for the people who use the product. ...
```

- **Where they are.** Save a role in the repository's `.agents/roles/`, so that the team gets it
  with the code, or in your `~/.agents/roles/` for every repository; the desktop app's
  [Roles page](../apps/desktop/README.md#the-roles-page) does it for you. The lookup is the repo
  (`.agents/roles/`, the older `.orch/roles/`, then its Claude Code subagents in
  `.claude/agents/`), then you, then the project's reviewed vendored agents, then the built-in
  roles. Every key, and the whole order: [configuration.md](configuration.md#roles).
- **The built-in roles** are `lead`, `worker`, `planner`, `tester`, `reviewer`, `explorer`,
  `test-runner` and `curator`, besides the `orchestrator`
  ([configuration.md](configuration.md#packaged-roles)). A role of yours or the repo's with one of
  these names replaces it, in workflows too. `cuadrilla roles` lists the built-in roles and yours.
- **Claude Code's subagents** in a project's `.claude/agents/` are roles under their `name`, but
  none replaces `lead` or `orchestrator`
  ([configuration.md](configuration.md#claude-code-subagents)). Your own `~/.claude/agents/` is not
  read: import one as a role of yours with `cuadrilla workflow import FILE`.

A workflow uses roles in four places:

- **A step's `role`.** The chat's lead takes the role's instructions, program and model for the
  step, and stays a lead whatever the role is, so it can still run agents
  ([Running](#running)). A step without a `role` runs as `lead`.
- **The workflow's `roles`.** An entry changes a role's `model`, `effort`, `advisor`, `tools` or
  `skills` for this workflow only, and the role's file stays as it is. A role that only the
  workflow names, such as `hard-worker`, is based on `worker`. At the task's start these are
  written into the task folder, where the task's agents read them first, and you can edit them
  for that task ([At run time](#at-run-time)).
- **A step's `sub_agents`.** They list the saved roles the step's lead may start, and say whether
  it may also make agents of its own, with instructions it writes ([Sub-agents](#sub-agents)). A
  role that leads is refused there.
- **Copying.** `cuadrilla workflow copy` takes the role files a workflow names to the other
  project, except the built-in and the vendored ones ([Copying and importing](#copying-and-importing)).

## Skills and tools

What an agent knows and can use comes from three places: its program's own tools, the files of the
project and yours (skills, instructions, hooks, MCP servers), and its role. The desktop app
shows all of it in Workflows › **Skills and tools**: each skill and instruction file, the programs
that read it, and what each MCP server and hook runs
([apps/desktop](../apps/desktop/README.md#skills-and-tools)).

- **Give a role skills.** `skills` in a role's file, or in the workflow's `roles`, are what its
  agents start with when their lead picks none
  ([skill routing](configuration.md#skill-routing)). In the app, a role's **Tools and skills** offers
  the folder's skills as you type.
- **Give a role fewer tools.** `tools` in the same places sets its built-in tools.
- **Write or change a skill.** **New skill** makes one in the project's `.claude/skills/`, and
  **Edit** opens one of the project's. A plugin's skill or one of your own can only be read: **Copy to
  this project** makes a copy to edit.
- **Reach every program.** Each reads its own folders
  ([the list](configuration.md#what-shapes-a-projects-agents)), so a skill only in `.claude/skills/`
  is unknown to Codex and Gemini CLI. The page warns of it, and of two different skills with one name.

A skill tells an agent how to do something. It is followed, not enforced: what must hold goes in a
step's [rules](#rules) or in [done means](#done-means). When a skill of the project says otherwise than
your automation profile on commits, pushes, pull requests, merges or permissions, the skill wins, and
the page warns on it ([automation.md](automation.md#skills-and-the-profile)).

## Fields

Every field of a workflow file. Besides `steps` and `end`, they set the team that runs each
step. `name` and `description` are required, and so is `roles` in a file without `steps`; the
other sections are optional.

| Field | What it sets |
| --- | --- |
| `name` | The workflow's name: lowercase letters, digits and dashes, the same as the file name. |
| `description` | When to use it, shown in listings, and to the lead of a chat on [Auto](#auto) when it picks. The desktop app's cards and New chat's menu show its first paragraph. |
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
  without the gate. In a chat, the profile's [Plan first](automation.md#plan-first) holds where
  this gate is off or can't hold.
- `pr`: `true` (the default) has the lead ask you with `request_decision` before it opens a
  pull request; `false` leaves it to the chat's
  [automation profile](adr/0026-automation-profiles.md#the-git-steps-671).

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
  desktop app's **Clean up the task** removes the lead's agents and the task's worktrees and
  branches, and archives the chat.

The commit guard is a guide rail: a commit made without naming `git commit` in the command
(a script, an alias) gets past it. Like owned paths, it needs Claude Code's hooks: with hooks
turned off, a guarded agent's turn does not start.

## Lookup

A workflow is looked up by name, and the first hit wins:

1. the repo: `<project>/.agents/workflows/`
2. you, across repos: `~/.agents/workflows/` (`ORCH_AGENTS_HOME` moves it)
3. the workflows built into cuadrilla ([Built-in workflows](#built-in-workflows))

So a repo can replace a built-in workflow by adding a file of the same name, and so can you for
every repo. In each folder, `<name>.yaml` comes before `<name>.yml`.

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
changes later; the workflow file itself is read again at each turn ([At run time](#at-run-time)).

### Auto

A new chat that names no workflow (New chat's **Auto**, or an issue's **Start a chat**), in
a project whose `.agents/config.yaml` names none, runs the workflow its lead picks. The owner's
first message starts a turn that only picks: the lead's brief lists the workflows the chat can
run, each with its description, and the lead calls the `pick_workflow` tool with one of them and
why, then tells you which and why. It starts no agent and changes nothing in that turn, and
nothing of a workflow is written into the task folder before the pick.

The list is every workflow the lookup finds (the repo's, yours and the built-in ones) that has
steps the chat can run here; one that runs Fable is left out without your consent
([Fable](#fable)). The tool refuses any other name, and says which ones the chat can run.

A message that asks for no change to the files, such as a question or a
[quick action](agents.md#quick-actions), needs no workflow: the lead picks `none` and answers, or acts,
in that same turn. Your next message is a pick turn again, and becomes the task of the workflow it
picks. Meanwhile a chat in a folder of several repositories has no worktrees.

When that turn has ended, the chat records the workflow, notes `Auto picked <name>: <why>`, and
its first step starts in a new session with your first message, as in a chat that named the
workflow. A turn that picked nothing, or a workflow that can no longer run by then, runs
`default`, and the note says why. A message you send while the lead picks waits for the pick,
and a pick turn you stop leaves the chat picking: your next message picks too. Until the picked
workflow starts, the app shows the chat's workflow as **Auto (picking)**.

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
run one now, and duplicates and imports them. It edits a workflow on a canvas of its steps with an
inspector, or as YAML.
It saves them to the repo's or your `.agents/workflows/`, and a built-in one is saved as a copy
([the Workflows panel](../apps/desktop/README.md#the-workflows-panel)). The canvas and the YAML
stay in step, and an edit on the canvas keeps the file's comments. The canvas refuses wiring the
format can't hold: a loop goes back, to its own step or an earlier one, and a branch goes
forward.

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

In the desktop app, a workflow card's menu copies between the repo and your folder, and
**Import YAML** imports a workflow ([the Workflows panel](../apps/desktop/README.md#the-workflows-panel)).

Both commands print the files they wrote and what did not carry over or needs a look. The workflow is
checked first, and nothing is written when it is not valid.

- A workflow of the same name there is refused: choose another name with `--as`, or `--replace`
  it. A role there that differs stays, and is named; `--replace` replaces it too. An imported
  subagent whose name is taken is refused.
- The built-in roles are not copied, since every project has them. Neither is a
  [vendored one](configuration.md#vendored-agents), whose set says where it came from: vendor the
  set there. A role that no file has is named.
- A role loses `mcp: inherit`, `setting_sources` with `user` in it, `codex_user_config: true` and
  `opencode_user_config: true` on the way: a repository's role
  [grants none of them](configuration.md#overrides-loadouttoml), and would gain them in your own
  folder.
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
