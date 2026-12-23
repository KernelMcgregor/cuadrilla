"""Removes the worktrees of finished chats (chats.clear_worktrees) in a process of its own
(`python -m agentd.core.worktree_sweep`, started by launcher.launch_sweep): deleting a large one
takes a while, and no listing waits for it."""

from __future__ import annotations

from ..service import Orchestrator

if __name__ == "__main__":
    Orchestrator().clear_worktrees()
