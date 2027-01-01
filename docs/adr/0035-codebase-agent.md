# ADR 0035: cuadrilla is your codebase's agent

**Status:** accepted, 2026-12-30; extends [ADR 0013](0013-folder-window-chat-task.md),
[ADR 0024](0024-chats-across-repositories.md) and [ADR 0026](0026-automation-profiles.md). The Code
graph is dropped since 2027-01-01: its spike said no-go ([research](../research/code-graph.md)), and the
owner closed #792. What this ADR says of it no longer holds; the rest does.

## Context

A chat is a task for a lead and its team (ADR 0013). The lead can answer a question by itself, but
it only reads files: whatever changes something goes to a worker. Much of what the owner asks is
neither a question about the code nor a coding task: "open a PR from develop into main", "make a
branch off develop in both repos", "draw how the two repos connect". For those they went to a
terminal. The owner wants an agent that knows every repository of the project, shows it as diagrams,
and does what is asked in a sentence, coding or not (M13, #794). The screens are approved:
`docs/design/`, 52 to 60.

Two open-source projects do parts of this well: [Archify](https://github.com/tt-a1i/archify)
(Apache-2.0) draws validated diagrams from a description that an agent writes, and
[codebase-memory-mcp](https://github.com/DeusData/codebase-memory-mcp) (MIT) indexes code into a graph
that agents query.

## Options

Who does a request that is not a coding task:

1. **A separate assistant,** beside the chats. A second place to ask, with a history of its own, and
   you would have to know which one to use.
2. **A chat like any other,** with a team and a worktree. Minutes, and a checkout of every
   repository, for one Git command.
3. **The chat's lead, by itself,** which starts workers only when the request needs them.

How the lead acts on your checkouts:

1. **Its shell.** Each program has its own permissions, and nothing shows what will run first.
2. **Tools of cuadrilla's,** which do the Git work themselves.

How the two projects come in:

1. **Copied into this repository,** as the skill sets are ([ADR 0007](0007-vendored-agents.md)). Every
   user would carry code that most have off, and each update would be ours to merge.
2. **Built again here.** Months of work on what exists.
3. **Installed when you turn them on.**

## Decision

- **A chat is any request about the project.** You ask in the same message bar. The lead answers or acts
  itself, and plans, starts workers and works in the chat's worktree only when files have to be
  written. This is ADR 0013's rule for questions, extended to actions.
- **Quick actions are tools on the `orch` MCP server** (#785), so they are the same with every program
  that can run a lead: read status, log and diff; make or switch a branch; commit chosen files; merge,
  rebase, cherry-pick and push; open, merge or close a pull request. Each works in one repository or in
  every one.
- **cuadrilla runs Git, not the agent.** A quick action works on your checkouts, with no worktree. The
  lead names the action; the service checks it and runs it. So agents still write files in their
  chats' worktrees only ([ADR 0033](0033-resolve-conflicts-in-the-worktree.md)), and a conflict in your
  checkout is yours to resolve.
- **A confirmation card comes first** for whatever changes something: what will run, in which
  repositories, and what is skipped and why. The project's automation profile can allow an action
  without it. Reading never asks. Only the owner confirms, as for an approval
  ([ADR 0028](0028-permissions-per-harness.md)). Overnight mode doesn't confirm for them: the card
  waits until they are back, as a merge that isn't allowed does.
- **The deny list and protected branches always hold,** with a card or without: no profile, skill or
  confirmation lets a quick action push to or merge into a protected branch. Opening a pull request
  into one is allowed.
- **What the lead knows** is the whole folder: every repository, the project's memory, the project map
  and, when it is on, the code graph. It says so when it can't tell, or when the map is stale.
- **The project map** (#791) is one description of the whole folder: a group for each repository, the
  links between them, and each part linked to its source. It is in `.knowledge/map/` of the folder you
  opened, drawn when you ask and again when a chat lands. It keeps the commits it was drawn at, and is
  marked stale once a repository has moved past them. With the code graph on, its parts and links come
  from the graph; without it, from what the lead read.
- **A chat's own diagrams,** its plan and what changed (#790), are kept with its task, in
  `.agents/tasks/<chat>/`, so they are versioned with the work.
- **Diagrams and Code graph are optional capabilities** ([capabilities.md](../capabilities.md)), off by
  default. Everything else works without them, except that nothing is drawn without Diagrams.
- **They are installed, not vendored.** Turning one on installs a pinned version, with its checksum
  checked where it is a binary; turning it off removes what it installed. None of their code is in this
  repository or in the app. The code graph's index stays outside the repositories.
- **The app names no other project, licence or source for a capability.** On screen it is *Diagrams* and
  *Code graph*, with what it does and what it needs. Credit, where it is owed, goes in `NOTICE`. The
  documents may name them.
- **Each waits for its spike:** Diagrams for #786, Code graph for #787. A no-go changes what is
  installed, or drops the capability, not the rest of this decision.

## Consequences

- The lead's prompt changes: today it sends every change to a worker.
- In one repository a chat already starts without a worktree, and its first worker makes it. In a folder
  that holds several, the first turn makes a workspace with a worktree of each (ADR 0024), also for a
  question. #785 has to put that off until files are to be written.
- A quick action can change what is checked out in your own folder while you work in it. The card names
  the checkout.
- The first install needs the network, and Diagrams needs Node on the `PATH`.
- The `orch` server reaches every program that can run a lead, but MCP servers that are added reach
  only Claude Code's agents today ([mcp.md](../mcp.md#limits-of-phase-1)). A code graph for every
  agent needs the other programs wired first (#792).
- In a folder that holds several repositories, the map is in none of them, so Git doesn't keep its
  versions, nor does a backup of the state hold it. That is accepted: it can be drawn again. In a
  single repository it is committed like the rest of `.knowledge/`.
- A map drawn without the code graph can be wrong where the lead misread the code. The app says which
  of the two it was drawn from.
