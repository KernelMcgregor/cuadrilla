# Build plan

The order cuadrilla is built in. Each milestone ends with a test on a real repo (OpenTicker) before
the next starts. Details for every step are in the
[Agent IDE build plan](https://claude.ai/artifact/CSTxAmTwUrDRJD5RuQ5HCd); this file tracks status.

**Status (2027-01-02):** M0 is done. M1 to M6 are built and wait on their gates. M8 to M13 are built,
the last of them released in 0.4.0, with a few follow-ups open. Current milestone: **M14**, beyond the code, for
0.5.0, from wave 43.

Every step is a GitHub issue under its milestone's epic, with "Blocked by" links and a `wave: N`
label. The **Work order** issue (#69) lists them all by wave: anything in the same wave can run in
parallel once its blockers are merged, so the IDE, Git and browser lanes move alongside the
runtime lane (M1 to M3), which is the critical path.

| Milestone | Goal | Status |
| --- | --- | --- |
| M0: Foundations | Repo and agent setup, monorepo layout, the founding ADRs, a map of the codebase | Done |
| M1: Agent runtime and message bus | Every agent on a team messages its siblings and lead: queued and blocking delivery, caps, budgets, digests | Built; gate #50 |
| M2: Workflows, plan mode, dynamic sub-agents, skill routing | Workflow files, the lead sizing its team, reviewable plans, skills routed per agent | Built; gate #57 |
| M3: Memory and questions | Project and user memory, question cards, answers and corrections becoming memory | Built; gate #62 |
| M4: The IDE shell | Electron app: agent tree, sessions, terminals with take-over, plan review, dictation, token ledger | Built; gate #59 |
| M5: Git integration | Branch graph, issues assigned to agents, PRs and review threads sent to agents, GitHub then GitLab | Built; gate #63 |
| M6: Browser preview and select-to-chat | Per-worktree previews agents can drive, element selection mapped to source | Built; gate #64 |
| M8: Chat and folder redesign | A window per folder, a chat per task, fixed layout, a designed look; any agent and model; one history; the behaviour behind each screen ([ADR 0013](adr/0013-folder-window-chat-task.md), [ADR 0014](adr/0014-any-agent-one-history.md), [ADR 0015](adr/0015-reviewed-design.md)) | Built |
| M9: Workflows | Workflows anyone can build: steps, gates, loops, parallel steps, sub-agents and endings, presets, a visual editor, overnight mode ([ADR 0016](adr/0016-workflows-with-steps.md)) | Built |
| M10: Match the design | Every screen rebuilt to its design image, checked by screenshot ([design/README.md](design/README.md)) | Built |
| M11: Hands-on to hands-off | An automation profile per project, the hands-on loop, Open PR, done means, Skills and tools ([ADR 0026](adr/0026-automation-profiles.md)) | Built |
| M12: Easy to follow | A beginner sees at a glance what happened, who did it and what to do next | Built |
| M13: Your codebase's agent | An agent that knows every repository in the folder, draws it, and does what you ask in a sentence; Git as free as VS Code's ([ADR 0035](adr/0035-codebase-agent.md)) | Built |
| M14: Beyond the code | What the project needs outside its code too: connected services, issues from a chat, CI that comes back to its chat, worktrees that are ready, chats that know of each other, proof of work ([ADR 0043](adr/0043-beyond-the-code.md)) | In progress; gate #890 |
| M7: Dogfood, harden and ship | A month of daily use, crash recovery, a security review, packaging | Not started |

## M0: Foundations

1. Repo set up from Spartito's code as a standalone repo, with the agent setup (`CLAUDE.md`,
   `AGENTS.md`, `.claude/`), the review workflows and the branch flow ([branching.md](branching.md)).
   **Done.**
2. Move the Python code into `services/agentd/` and add the monorepo files (pnpm, Turborepo, uv),
   with the checks green.
3. Rename the package, command and app to the product name, through `config.CLI_NAME` and the
   kept internal names (the name is still a working one).
4. Write [ADR 0001](adr/0001-runtime-base.md) (runtime base: keep the per-turn process model),
   [ADR 0002](adr/0002-desktop-shell.md) (desktop shell: Electron) and
   [ADR 0003](adr/0003-git-host-interface.md) (Git host interface: one `Forge` interface).
   **Done.**
5. Map the codebase into `docs/codebase-map.md`, marking the extension points M1 and M2 need.
6. ~~Record OpenTicker baseline numbers for setups A to D.~~ Dropped: the goal is better
   workflows, not fewer tokens ([ADR 0011](adr/0011-goal-workflows.md)).

## M8: Chat and folder redesign

Built before the real-work gates, which judge the IDE you use. The mockup review of 2026-12-22
settled the design and the behaviour behind each screen ([ADR 0015](adr/0015-reviewed-design.md));
the plan, with the screens, the edge cases and the issues by wave:
[cuadrilla build plan](https://claude.ai/artifact/Mr8znCnx15dBLnWDZCFx78). Done before the
review (waves 11 to 15): the chat and folder model in the docs, chats in the service, Open
Folder, the Cursor and Gemini CLI providers, OpenCode's models, and the full record of every
chat. A wave starts when the one before it has merged; issues in a wave run in parallel.

1. **Wave 16, names and design.** The rename to cuadrilla; the reviewed design in the docs (spec
   items 15 to 23, ADR 0015, this plan); the approved mockup exported to `docs/design/`; the
   design system from it (tokens, a graphite accent with any colour allowed, light, dark or
   system, density and text size).
2. **Wave 17, the shell and the service behind the screens.** The new shell (top bar, left bar,
   sidebar, chat area, status bar without spend, the Welcome screen). In the service: chat
   states, live checklists for every agent, edit events with their diffs and grouped commands,
   folders without Git, ports per chat with dev-server detection, issue sources (one interface,
   GitHub, cuadrilla's own issues), pull request comment sync, memory learned from corrections;
   the `grok` and `agy` providers.
3. **Wave 18, inside a chat.** The chat list with its four states, New chat (workflow, branch and
   issue pickers), the conversation (edit cards, folded commands, the Progress panel, one agent
   as a filter), the Team tab, the tabs that apply (Terminal, Preview, Plan, Pull request), the
   model picker; Linear as an issue source.
4. **Wave 19, the folder's views.** Source control with the pull request list; the Issues view
   from every source; the Board with your own columns; the Inbox; Memory, the Settings window
   and the Usage view; History; the command palette.
5. **Wave 20, finishing.** The Changes tab and one end-to-end test from Open Folder to a pull
   request, with and without Git; an accessibility and dark-theme pass over every screen.

## M9: Workflows

Building workflows is a general feature, not a pipeline for this repository: presets ship ready
to use, you change any of them in a visual editor or as a file, and every chat shows which step
it is on. Nothing in a preset assumes a repository's branches or tools; a project names its base
branch and checks in `.agents/config.yaml`. M9's service work runs beside M8's screens, since it
does not touch them. Plan: the Workflows tab of the
[cuadrilla build plan](https://claude.ai/artifact/Mr8znCnx15dBLnWDZCFx78).

1. **Wave 17.** [ADR 0016](adr/0016-workflows-with-steps.md) and spec item 24: workflows with
   steps. The format's design is in [workflows.md](workflows.md#workflows-with-steps).
2. **Wave 18.** Steps in the workflow file and its JSON Schema (today's files load as one step);
   roles as files in `.agents/roles/`, reading Claude Code's `.claude/agents/` too.
3. **Wave 19.** The step runner: steps in order, handing over through files, a run record,
   resuming after a restart.
4. **Wave 20.** Gates, loops and parallel steps; sub-agents from saved roles, the builder's own,
   or both; rules checked by cuadrilla and endings (merge where the project allows it, open a
   pull request, write a report, or ask you).
5. **Wave 21.** The presets, the Workflows library, the visual editor (two-way with the file) and
   the run view (the step strip in a chat, each workflow's run history).
6. **Wave 22.** Trying a workflow on an issue, the lead's Auto pick, sharing and importing
   workflows, the docs, and overnight mode: one switch that lets agents act without asking
   until a time you set, with the guard rails still on and a summary in the morning.

## M13: Your codebase's agent

Built in waves 38 to 42 (epic #794). [ADR 0035](adr/0035-codebase-agent.md) has the decision, screens
52 to 60 the design.

1. **Git as free as VS Code's.** Commit to any branch in the repositories you tick
   ([ADR 0036](adr/0036-commit-to-any-branch.md)), a pull request between any two branches, merge, rebase
   and cherry-pick between them ([ADR 0038](adr/0038-move-work.md)), and the branch flow
   ([ADR 0037](adr/0037-branch-flow.md)).
2. **Quick actions.** The lead does Git and pull request work from a sentence
   ([ADR 0039](adr/0039-quick-actions.md)).
3. **Diagrams.** The plan, what changed ([ADR 0041](adr/0041-plan-and-delta-diagrams.md)) and the project
   map ([ADR 0042](adr/0042-project-map.md)).
4. **Dropped: the code graph.** Its spike said no-go ([research](research/code-graph.md)); the map works
   from what the lead reads.

## M14: Beyond the code

Your codebase's agent does what the project needs, in the code or in the services around it (epic #891,
for 0.5.0). [ADR 0043](adr/0043-beyond-the-code.md) says what agents may do outside the code and who
allows it; screens 61 to 73 are the design.

1. **Wave 43.** The design (#866), this decision (#867), a spike on real services (#868), the setup of a
   new worktree (#869), and reading a pull request's checks in the service (#870). #717 blocks #874.
2. **Wave 44.** Each worktree's env file (#871), connecting a service (#872), its keys in the Keychain
   (#873), asking before an outside change (#874), and issues from a chat (#875).
3. **Wave 45.** The Connections page (#876), a failed check back to its chat (#877), merges that wait for
   the host's checks (#878), chats that change the same files (#879), and the browser tools' screen sizes
   and recording (#880).
4. **Wave 46.** The lead acts in the code and in services (#881), the record and putting a change back
   (#882), services on the map (#883), messages between leads (#884), and proof of work (#885).
5. **Wave 47.** Connections for Codex (#886), a work branch that breaks after a landing (#887), and the
   end-to-end tests (#888).
6. **Waves 48 and 49.** The docs (#889), then the gate (#890): a week of real requests before 0.5.0.

Not in M14: schedules and triggers, deploys and production errors, and containers
([ROADMAP.md](../ROADMAP.md)).
