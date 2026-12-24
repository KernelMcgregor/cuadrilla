# ADR 0013: A window is a folder; a chat is a task

**Status:** accepted, 2026-12-21; amended by [ADR 0015](0015-reviewed-design.md) (any folder
opens, spend moves to the Usage view, Settings is a window)

## Context

The desktop app (M4) grew as a grid of panels you arrange yourself: Tasks, Issues, Session,
Terminal, Graph, Pull request, Skills, Workflows, Plan review, Message bus, Token ledger, Inbox and
Memory. Each works, but the whole does not read as one tool. There is no way to open a project
from the app (#348), the message bus shows every task at once, and nothing feels like the chat
apps people use with agents every day. The owner's first launch of the packaged app (#346) made
this plain.

## Options

1. **Keep the panel grid** and add an Open Folder command. Small, but the app stays a dashboard.
2. **A tab per agent**, as terminal multiplexers do. Familiar, but a task's agents are one piece
   of work, and tabs per agent split it up.
3. **Folders and chats.** A window per folder, as in VS Code. A chat per task, as in a chat app:
   the lead's conversation, with its team, worktree, terminal, changes, preview, plan and pull
   request inside it.

## Decision

Option 3.

- **A window is a folder.** File > Open Folder registers the folder as a project if it isn't one,
  after checking it is a git repository. A second folder opens a second window.
- **A chat is a task.** A message in New chat starts a task with the folder's default workflow.
  Follow-ups in a chat go to its lead. A question that needs no change runs without a worktree;
  the lead decides when it sizes the task.
- **The window has fixed parts:** a top bar (folder, branch, inbox), an activity bar (Chats,
  Source, Issues, Memory, Settings), a sidebar, the open chat with its tabs (Chat, Team, Changes,
  Terminal, Preview, Plan, Pull request) and a status bar (service, spend, version). Panels are no
  longer moved by hand.
- **A team's messages belong to its chat:** quiet lines in the conversation, and in full in the
  Team tab.
- **The look is designed first**, as a mockup the owner approves, then built from shared tokens.

## Consequences

- The panels' code is reused; M8 moves each to its place (docs/build-plan.md).
- The old web dashboard stays until M8 is done and goes in M7, so there is one interface.
- The real-work gates (#59, #63, #64) wait for M8, since they judge the IDE you use.
