# Build plan

The order openfleet is built in. Each milestone ends with a test on a real repo (OpenTicker) before
the next starts. Details for every step are in the
[Agent IDE build plan](https://claude.ai/artifact/CSTxAmTwUrDRJD5RuQ5HCd); this file tracks status.

**Status (2026-12-12):** the repo is set up from Spartito's code. Current milestone: **M0**.

Every step is a GitHub issue under its milestone's epic, with "Blocked by" links and a `wave: N`
label. The **Work order** issue (#69) lists them all by wave: anything in the same wave can run in
parallel once its blockers are merged, so the IDE, Git and browser lanes move alongside the
runtime lane (M1 to M3), which is the critical path.

| Milestone | Goal | Status |
| --- | --- | --- |
| M0: Foundations | Repo and agent setup, monorepo layout, the founding ADRs, a map of the codebase | In progress |
| M1: Agent runtime and message bus | Every agent on a team messages its siblings and lead: queued and blocking delivery, caps, budgets, digests | Not started |
| M2: Workflows, plan mode, dynamic sub-agents, skill routing | Workflow files, the lead sizing its team, reviewable plans, skills routed per agent | Not started |
| M3: Memory and questions | Project and user memory, question cards, answers and corrections becoming memory | Not started |
| M4: The IDE shell | Electron app: agent tree, sessions, terminals with take-over, plan review, dictation, token ledger | Not started |
| M5: Git integration | Branch graph, issues assigned to agents, PRs and review threads sent to agents, GitHub then GitLab | Not started |
| M6: Browser preview and select-to-chat | Per-worktree previews agents can drive, element selection mapped to source | Not started |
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
