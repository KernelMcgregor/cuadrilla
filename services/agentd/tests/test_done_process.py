"""What *done* means with its processes for real: the runner of a turn, the check process it
starts (core/done_check.py) and the turn that gets the failure."""

from __future__ import annotations

import subprocess
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from agentd import decisions, record
from agentd.core import done_means
from agentd.service import Orchestrator

DONE_MEANS = True  # conftest.work_counts_as_done


def until(met: Callable[[], Any], seconds: float = 90) -> Any:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if found := met():
            return found
        time.sleep(0.2)
    raise AssertionError("it did not happen in time")


def test_a_turn_is_checked_sent_back_and_asked_about_by_processes_of_their_own(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    for who in ("AUTHOR", "COMMITTER"):  # cuadrilla commits as the machine's owner
        monkeypatch.setenv(f"GIT_{who}_NAME", "t")
        monkeypatch.setenv(f"GIT_{who}_EMAIL", "t@example.com")
    repo = Path(orch.project(project).path)
    (repo / ".agents").mkdir(exist_ok=True)
    (repo / ".agents" / "config.yaml").write_text("checks: ['test -f fixed.txt']\n")
    subprocess.run(["git", "-C", repo, "add", "-A"], check=True)
    subprocess.run(["git", "-C", repo, "commit", "-qm", "checks"], check=True)
    orch.set_automation_profile(
        project, preset="review", dials={"done_means": ["tests"], "tries": 2}
    )

    lead = orch.spawn(project, "TOUCH login.txt", role="lead", worktree=True)[0].id

    def asked() -> list[decisions.Decision]:
        return [d for d in decisions.listing(orch.store) if d.kind == done_means.KIND]

    [card] = until(asked)
    assert "Not done after 2 tries: `test -f fixed.txt` failed (exit 1)" in card.question
    notices = [e.text for e in record.entries(orch.store, lead)[0] if e.kind == record.NOTICE]
    assert len(notices) == 1 and "try 1 of 2" in notices[0]

    orch.answer_decision(card.id, done_means.GO_ON)
    entries = record.entries(orch.store, lead)[0]
    assert any("Committed" in e.text for e in entries)
