# Build plan

The order cuadrilla is built in. Each milestone ends with a test on a real repo (OpenTicker) before
the next starts. Details for every step are in the
[Agent IDE build plan](https://claude.ai/artifact/CSTxAmTwUrDRJD5RuQ5HCd); this file tracks status.

**Status (2026-12-21):** M0 is done; M1 to M6 are built and wait on their gates. Current milestone:
**M8**, the chat and folder redesign, which the real-work gates need.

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
| M4: The IDE shell | Electron app: agent tree, sessions, terminals with take-over, plan review, dictation, token ledger | Built; gate #59 after M8 |
| M5: Git integration | Branch graph, issues assigned to agents, PRs and review threads sent to agents, GitHub then GitLab | Built; gate #63 after M8 |
| M6: Browser preview and select-to-chat | Per-worktree previews agents can drive, element selection mapped to source | Built; gate #64 after M8 |
| M8: Chat and folder redesign | A window per folder, a chat per task, fixed layout, a designed look; any agent and model; one history ([ADR 0013](adr/0013-folder-window-chat-task.md), [ADR 0014](adr/0014-any-agent-one-history.md)) | In progress |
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

Built before the real-work gates, which judge the IDE you use. The plan, with the wireframe and
the issues by wave: [cuadrilla: the chat and folder redesign](https://claude.ai/artifact/BTb866p8wK6cds8kCeHZZp).

1. The model in the docs: spec items 13 and 14, ADRs 0013 and 0014, this milestone.
2. A mockup of the window, approved by the owner, then a design system taken from it.
3. Open Folder, chats in the service, and the new shell with its fixed parts.
4. Inside a chat: the conversation, the Team tab, and Terminal, Preview, Plan, Pull request and
   Changes for that chat.
5. The folder's tools: Source control, Issues, Inbox, Memory, Settings and spend.
6. Any agent and model: Cursor and Gemini providers, OpenCode's models, a model picker.
7. One history: cuadrilla's full record of every chat, search, and reopening a past chat.
8. One end-to-end test from Open Folder to a pull request.
