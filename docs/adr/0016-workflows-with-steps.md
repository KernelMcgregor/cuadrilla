# ADR 0016: Workflows with steps

**Status:** accepted, 2026-12-22

## Context

A workflow file today describes one team: roles and models, team size, messaging, gates, review
and finish ([workflows.md](../workflows.md)). It cannot say "a spec, then you approve it, then a
builder, then a separate approver". The owner reviewed a design for that on 2026-12-22 (the
Workflows tab of the [cuadrilla build plan](https://claude.ai/artifact/Mr8znCnx15dBLnWDZCFx78),
and screens 11 to 14 of [docs/design](../design/README.md)). This ADR records it and settles what
the issues that build it (#410 to #424) need to agree on. The format is described in
[workflows.md](../workflows.md#workflows-with-steps); `docs/spec.md` holds the binding
short form.

The feature is general. Presets ship with it, and neither they nor the runner assume a
repository's branches, tools or conventions.

## Decisions

### Steps, from a few blocks

A workflow gains `steps`, an ordered list, and one `end`. The blocks are an **agent step** (with
or without **sub-agents**), a **gate**, a **loop**, **parallel** steps, a **branch** and the
**end**. Steps run from top to bottom; only a loop goes back, and only a branch skips ahead.

- *Options weighed:* a free graph where each step names what it depends on, which can say more
  but is harder to read, draw and resume, and no preset needs it; and one lead told in its prompt
  to follow the steps, which nothing enforces and which loses its place when its context fills.

### The file is the source of truth; the canvas edits it

Workflows stay YAML files in `.agents/workflows/`, looked up as today. The visual editor reads
and writes that file, keeps its comments, and has no state of its own that a run depends on. A
file without `steps` runs as one step with everything it sets today, so existing files keep
working unchanged.

- *Options weighed:* a workflow stored by the app and exported to a file, which hides changes
  from review and ties the workflow to the app; and code, which people who do not program cannot
  edit.

### One lead at a time, a fresh context each step

Each agent step has a lead of its own, with a new session. Steps hand over through files, not
transcripts (principle 2). The steps of a chat work in the chat's one worktree, one after the
other, so "one lead per task" becomes one lead at a time. Parallel steps that write are the
exception: each has a worktree of its own until they join.

The chat stays one conversation with one history (ADR [0013](0013-folder-window-chat-task.md),
[0014](0014-any-agent-one-history.md)): every step's lead writes in it, and your message goes to
the lead of the current step. Only the agent behind it changes from step to step.

### Rules are checked by cuadrilla; verdicts are declared

A **rule** is something cuadrilla computes itself: commands pass, changed lines under a limit,
only allowed paths changed, no new dependencies. An agent saying that the tests pass satisfies no
rule. What only an agent can judge, such as whether the diff meets the spec, is a **verdict**: one
of the results its step declares, recorded as data. cuadrilla never reads a verdict out of prose.
Loops, branches and the end test rules and verdicts, and nothing else.

A rule that cannot be evaluated has failed. `checks_pass` in a project that configures no checks
does not pass.

### Loops and steps have caps

A loop names its exit check and its most rounds. An agent step can cap turns, time and cost. When
rounds or a cap run out, the chat waits on you with what happened; it does not go on as if the
check had passed.

Settled in #413:

- A loop's commands run in a process of their own, not in the turn that ended nor in a request, so
  a long test suite holds nothing up and survives a restart of the app.
- With the rounds used up you may add a round, go on anyway or stop. Going on is your decision,
  never the runner's.
- Parallel steps join by merging their branches in the order of the file. A conflict is yours to
  solve. *Options weighed:* an agent that resolves it, which would change work that no step
  reviewed.
- A gate's timeout approves or stops, as the file says, and only you answer a gate. An answer that
  is none of its options sends the work back; it never approves.

### Merging is an ending, not something an agent does

Agents do not merge. Only the end does, run by cuadrilla, when all of these hold:

1. the project gives the permission ([ADR 0015](0015-reviewed-design.md#merging-without-you));
2. the target is not a protected branch: neither the host nor the project lists it as one, and
   if a repository has a host that cannot be asked, it counts as protected. With no remote, only
   the project's list counts, and the merge is a local one;
3. every rule of the end passes, on the exact commit that would be merged. If the base branch
   moved, the rules run again.

Otherwise the chat waits on you with the reason. The permission, the checks and the protected
branches are read from the project's config **as committed on the repository's default branch**
(with no remote, the branch checked out in the folder you opened), never from the chat's worktree
or from another branch it started on. So an agent cannot grant itself the merge or drop a check
by editing the file.

- *Options weighed:* letting the approver agent merge, which makes a prompt the only guard.

This does not stop an agent from weakening a test that a check runs. That is what the separate,
read-only approver is for, and why the permission is off by default.

### A run is durable and pinned

The service runs the steps. Each step's row is written before it starts and when it ends, so a
run resumes at the right step after a crash or sleep. An agent turn cut short is retried once,
then shown as failed with Retry. An ending first checks whether it already happened, so a resumed
run does not merge or open a pull request twice. A gate is a saved state and can wait for days.

A run keeps the workflow it started with: editing the file changes the next run.

- *Options weighed:* LangGraph as the runner, which brings its own state store and agent model
  next to ours, and stays the fallback if our runner grows too complex; and Temporal, which needs
  its own server (principle 10).

### Roles are files

A role is a Markdown file in `.agents/roles/` with the frontmatter of Claude Code's subagents
plus cuadrilla's fields. Files in `.claude/agents/` load as roles too. A step's sub-agents come
from saved roles, from the step's own agent, or both. The ones it makes up get written
instructions, kept in the chat's record, and never more access than the agent that made them.

Settled in #411:

- The lookup is the repo (`.agents/roles/`, `.orch/roles/`, `.claude/agents/`), then you
  (`~/.agents/roles/`, `~/.orchestrator/roles/`), then the reviewed vendored agents
  ([ADR 0007](0007-vendored-agents.md)) and the built-in roles.
- `~/.claude/agents/` is not read: agents leave your user-level Claude Code setup out by default.
- A `.claude/agents/` file cannot replace `lead` or `orchestrator`: its format cannot say that a
  role runs agents, and a project would lose its lead.
- A tool limited to some calls, which a role cannot express, is left out, not widened. `mcp =
  inherit` and `opencode_user_config = true` in a repository's role file are ignored, in a task's
  copy of it too, as they were for `.orch/roles/`. Since #460, so are `setting_sources` with
  `user` in it and `codex_user_config = true`, from a repository's `loadout.toml` too: they load
  your user-level setup. `memory` and `lead` stay allowed: neither loads anything of yours, and a
  project's own `lead` needs the latter.

Settled in #415 (the rules, #504):

- A path in `allowed_paths` is a glob from the repository's top: `*` within a folder, `**` across
  folders, and a pattern that ends in `/` matches what is below it. One that starts with `/` or
  goes up with `..` is refused in the file.
- The rules on the diff read the chat's worktree as it is, committed or not, untracked files
  included, against the commit it shares with the base branch. A binary file counts no lines.
  Before the chat has a worktree, nothing has changed.
- `no_new_dependencies` knows the manifests and lockfiles of npm, pnpm, Yarn, Python (pyproject,
  requirements, uv, Poetry), Cargo, Go and Bundler, wherever they are. A name that was not there
  fails; a new version does not. A known file that does not parse cannot be checked, so it fails.
- Each command, a check of `checks_pass` included, has 30 minutes, as a loop's commands had.
- The default branch is the remote's `HEAD` (`origin`, else the only remote); a remote whose
  `HEAD` is not known is an error that says to run `git remote set-head`, not a guess at a name.
- A branch takes the rules on the diff, which are quick to check as the run goes past it. A
  command or `checks_pass` there is refused when a chat starts: a branch has no row of its own to
  hold a process. In a folder without Git, the rules on the diff are refused when it starts.

Settled in #415 (merging, #506):

- The base as it is now is merged into the chat's branch, the end's rules are checked on that
  commit, and the base is moved on to it: a fast-forward push, or a local move. So the commit
  checked is the commit merged, and a base that moved meanwhile is merged and checked again (at
  most three rounds). *Options weighed:* a merge commit made on the base itself, which would be
  a commit that no rule had checked.
- The host's protection is asked with `gh api`; a host that cannot be asked counts as protecting
  the branch. `protected_branches` takes names and patterns (`release/*`).
- A merge whose base conflicts waits on you; cuadrilla does not resolve it.

Settled in #415 (the endings, #505):

- The end has a row of its own after the last step's. Its results are judged at once; its rules
  and its action run in the process that runs a loop's commands, so a push or a test suite holds
  nothing up and survives a restart.
- When the end's rules or its action fail, the chat waits on you with Try the end again or Stop.
  A host that cannot be reached waits too, so you can try again once it can.
- `pull_request` opens the pull request with `gh` as you, and looks for an open one first. Its
  rules wait until nothing is left uncommitted, so they are checked on what it delivers.
  *Options weighed:* the desktop app's sign-in to the host, which a service running without the
  app cannot reach; GitLab and other hosts come later.
- `report` is cuadrilla's own report of the run, not an agent's, in the task folder.

Settled in #414:

- A step's `sub_agents` replace the workflow's `team` while the step runs, for its limit and its
  worktrees as well as for its roles. A role that leads is refused there: its own agents would
  escape the step's list.
- An agent that a step's lead makes has a role of its own in the task folder, a copy of what its
  maker has at that moment: tools and loadout, owned paths, permission, and the capabilities it
  lacks turned off. It runs on its maker's program, because not every program enforces `tools`.
  *Options weighed:* the `worker` role's tools for all of them, which can give a read-only step
  agents that write.
- It is made with a tool of its own, `make_agent`, listed only while the step allows it, so no
  other lead pays for it.
- With separate worktrees in a chat that shares one, the step's lead merges what it keeps.
  cuadrilla merges only parallel steps, whose work is always all wanted, or the first's.

Settled in #416 (the presets), by the owner:

- The built-ins have steps and keep their team. A lead outside a new chat (the project's, the
  orchestrator's, one started with `--workflow`, the desktop's review) runs a file with steps
  and a `lead` role as one team: its team fields, with the plan gate, the pull request, the
  reviewer and separate worktrees read from its steps and end
  ([workflows.md](../workflows.md#outside-a-chat)). So each of the eight written before steps
  runs there as it did. *Options weighed:* a separate built-in without steps for those leads,
  which would refuse `--workflow solo` and the rest outside a chat; and shipping only the three
  new presets.
- No preset uses read-only steps, owned paths or sub-agents in parallel steps, which #470 and
  #500 bring: read-only work is the lead's, whose role has no `Edit` or `Write`, with read-only
  roles. `best-of-n` and `debug` try their approaches as sub-agents in worktrees of their own,
  since parallel steps that all write are merged together.

Settled in #422 (sharing and importing):

- A copy takes the workflow and the role files it names, not the built-in or the vendored roles.
  Nothing there is replaced unasked. *Options weighed:* a bundle format of its own, which adds a
  second way to write what the repo's files already say.
- Archon's graph becomes a list in the order of its dependencies. What has no block here is left
  out and named, never approximated silently: a condition that no result can say leaves its step
  running, and a shell node becomes an agent step told to run it, since only rules run commands.
- An imported workflow ends with `none`, because Archon's have no end and an import should not
  start opening pull requests.
- A copied or imported role loses what a repository's role file may not grant, so that moving it
  to your own folder gives it nothing.

### Nothing names a repository's branch or tools

`base` is the branch the chat started from: the one you picked, else the project's, else the
remote's default branch. Checks come from the project's `.agents/config.yaml`. The same preset
works in any repository.

## What was borrowed

Ideas and shapes only: no code is copied by this decision, so `NOTICE` does not change. Code
copied later needs an entry there. Licences were read from each repository on 2026-12-22.

| From | Licence | What we took |
| --- | --- | --- |
| [Archon](https://github.com/coleam00/Archon) | MIT | Workflows for coding agents as YAML in the repository; a loop that ends when a command passes; a workflow that drafts workflows |
| [GitHub Agentic Workflows](https://github.com/github/gh-aw) (gh-aw) | MIT | Safe outputs: agents read, and writes to the outside go through declared actions. Our end is one |
| [LangGraph](https://github.com/langchain-ai/langgraph) | MIT | A checkpoint at each step; a pause as saved state that resumes later |
| [Google ADK](https://github.com/google/adk-python) | Apache 2.0 | Sequential, parallel and loop as the few containers that cover most needs |
| [Microsoft Foundry workflows](https://learn.microsoft.com/azure/foundry/agents/concepts/workflow) | A hosted service; ideas from its public docs | The visual and YAML views of one workflow, kept in step |
| [Microsoft Agent Framework](https://github.com/microsoft/agent-framework) | MIT | Declarative YAML steps that ask a person |
| [Claude Code subagents](https://code.claude.com/docs/en/sub-agents) | A documented file format | The role file |

The editor's canvas will use [React Flow](https://github.com/xyflow/xyflow) (MIT) as a
dependency (#418). n8n (Sustainable Use License) and Dify (Apache 2.0 with added conditions) were
looked at through their public docs only; nothing may be copied from them.

## Consequences

- Spec item 2 says one lead at a time, item 4 points to steps, and item 24 is new.
- #410 defines the exact schema and #411 the role file. They may refine field names, not the
  decisions above. Left to the issue that builds each: how an agent hands over its result (#410,
  #412), how the worktrees of parallel steps join and what a gate's timeout may do (#413), and
  for rules (#415) the path syntax, time limits, the dependency files known and the merge method.
- `.agents/config.yaml` gains the base branch, the checks, the protected branches and the merge
  permission beside today's `workflow`.
- Overnight mode (#424) skips gates. It changes none of the conditions for merging.
