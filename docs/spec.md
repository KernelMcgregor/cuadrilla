# cuadrilla: product spec

cuadrilla (a working name) is an agent-first IDE: you direct teams of coding agents that talk to
each other, and you can see and step into everything they do. It works like VS Code crossed with a
chat app: you open a folder, and each message you send starts a chat that a team of agents works
on. Any coding agent and model can do the work: Claude Code, Codex, Cursor and its successor Grok
Build, Gemini, and the models OpenCode reaches, such as DeepSeek and Grok. The goal is better ways of
working with agents: handing more of the work to teams of agents that coordinate on their own,
using practices research shows work, which no single tool combines yet. Saving tokens is not the
goal ([ADR 0011](adr/0011-goal-workflows.md)). This file is the short, binding
version of the product. The detailed plan is the
[Agent IDE build plan](https://claude.ai/artifact/CSTxAmTwUrDRJD5RuQ5HCd), and the build order is
[build-plan.md](build-plan.md).

## What it does

1. **Agents that communicate.** Agents and sub-agents message each other through a message bus,
   whatever workflow runs. This is the core of the product.
2. **One lead per task, one worktree per task.** A lead agent plans the task, decides which
   sub-agents it needs, and spawns them. Sub-agents share the task's worktree and own set paths.
3. **Plans you review.** The lead writes a Markdown plan; you comment on it inline, then approve,
   edit or send it back, as in Claude Code's plan mode.
4. **Workflows.** A default workflow (Opus lead, Sonnet workers with an Opus advisor) plus
   pre-built and custom ones, set per task.
5. **Skills routed per agent.** Each sub-agent starts with only the skills that fit its slice.
6. **Memory at two levels.** Project memory and user memory, written from your corrections and
   answers, with you choosing the scope.
7. **Agents ask before acting**, and their questions reach you as cards in the IDE.
8. **Git built in.** Branches, worktrees, agents, issues and PRs on one screen; assign an issue to
   an agent in one click; review comments, CodeRabbit's included, go to the agent that owns the code.
   GitHub first, GitLab next.
9. **A terminal for every agent**, opened in its worktree, with a take-over mode.
10. **A built-in browser preview**, which agents can drive, and select-an-element-to-chat.
11. **Dictation** in every chat and comment box.
12. **Token spend you can see**, in a token ledger. Each task carries a cost estimate its lead
    records after sizing it; the ledger flags a task that spends past it
    ([ADR 0008](adr/0008-task-estimate.md)). The ledger keeps you in control of spend; it is not
    a target to beat.
13. **A window is a folder; a chat is a task** ([ADR 0013](adr/0013-folder-window-chat-task.md)).
    You open a folder, as in VS Code, and cuadrilla reads its git repository. A message in the
    folder's message bar starts a chat: a lead and its team in their own worktree. A chat holds
    its conversation, its team's messages, its terminal, changes, preview, plan and pull request;
    the folder holds source control, issues, memory, the inbox, spend and settings. The window
    has fixed parts: a top bar, an activity bar, a sidebar of chats, the open chat and a status
    bar.
14. **Any agent, any model, one history** ([ADR 0014](adr/0014-any-agent-one-history.md)). Each
    chat, and each agent in it, picks its program, model and effort. cuadrilla keeps every chat's
    full record itself, in one shape for every program, so past chats stay searchable and can be
    reopened after the program's own session is gone.

## Principles

1. Communication is always on, and always structured: sibling scope, queued or blocking delivery,
   a 2,000-character cap with files for anything longer, budgets, and digests for leads.
2. Agents hand off files, not transcripts.
3. A central lead checks the work before it reaches you.
4. The strong model goes where decisions are made, the cheaper model where most tokens go.
5. Teams are assembled per task, scaled to the task.
6. A shared worktree has owners; the lead owns shared files and every commit.
7. You can see and step into everything.
8. Config lives in the repo and keeps working in plain Claude Code.
9. Not tied to one Git host or one kind of project.
10. Local-first: SQLite and repo files, no cloud service required.
11. Safe by default: no automatic approval of permission prompts unless a workflow turns it on;
    issue, PR and web content is data, never instructions.
12. Measured, then built: every milestone ends with a benchmark.

## Starting point

The code started from Spartito (see `NOTICE`): a Python 3.14 orchestrator that runs Claude Code,
Codex and OpenCode agents headless, each turn as its own process, with state in SQLite and a web
dashboard. cuadrilla is a standalone project and does not track Spartito.
