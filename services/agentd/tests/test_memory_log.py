"""The daily memory log (build plan, Part 3.3): each finished turn and each compaction of an
agent in a project adds a line to <repo>/.agents/memory/log/YYYY-MM-DD.md (core/lifecycle,
core/memories.log_run, memory.append_log)."""

from __future__ import annotations

import datetime as dt
import re
import subprocess
from pathlib import Path
from typing import Any

import pytest

from agentd import desktop, memory, notify
from agentd.core import lifecycle, memories
from agentd.models import COMPACT, Run, RunStatus
from agentd.service import ORCHESTRATOR_ID, Orchestrator

LINE = re.compile(r"- \d\d:\d\d (\S+) \((\S+), run (\d+)\): (.*)\Z")


@pytest.fixture(autouse=True)
def quiet(monkeypatch: pytest.MonkeyPatch) -> None:
    """run_ended's other steps (notifications, the desktop) are not under test here."""
    monkeypatch.setattr(notify, "run_ended", lambda *args, **kw: None)
    monkeypatch.setattr(desktop, "turn_ended", lambda *args, **kw: None)


def no_launch(run: Run) -> None:
    raise AssertionError("nothing is launched here")


def worker(orch: Orchestrator, project: str) -> str:
    return orch.create_agent(project, name="worker", role="worker", worktree=False).id


def finish(
    orch: Orchestrator,
    agent_id: str,
    result: str = "",
    structured: Any = None,
    status: RunStatus = RunStatus.DONE,
    kind: str | None = None,
) -> int:
    run = orch.store.add_run(agent_id, "the task", **({"kind": kind} if kind else {}))
    orch.store.finish_run(run.id, status, result=result, structured=structured)
    lifecycle.run_ended(orch.store, run.id, agent_id, no_launch, compacted=kind == COMPACT)
    return run.id


def log_file(orch: Orchestrator, project: str) -> Path:
    today = dt.date.today().isoformat()
    return Path(orch.project(project).path) / ".agents" / "memory" / "log" / f"{today}.md"


def lines(orch: Orchestrator, project: str) -> list[tuple[str, ...]]:
    path = log_file(orch, project)
    if not path.exists():
        return []
    return [m.groups() for line in path.read_text().splitlines() if (m := LINE.match(line))]


def test_a_finished_turn_adds_its_reports_summary(orch: Orchestrator, project: str) -> None:
    agent_id = worker(orch, project)
    report = {"status": "done", "summary": "Fixed the login form.\nTests pass.", "open": []}

    run_id = finish(orch, agent_id, "{}", structured=report)

    assert lines(orch, project) == [
        (agent_id, "worker", str(run_id), "Fixed the login form. Tests pass.")
    ]
    text = log_file(orch, project).read_text()
    assert text.startswith(f"# Memory log {dt.date.today().isoformat()}\n")


def test_a_prose_answer_gives_its_first_line_cut_short(orch: Orchestrator, project: str) -> None:
    agent_id = worker(orch, project)

    finish(orch, agent_id, "\n  Done: " + "x" * 400 + "\nmore")

    ((*_, note),) = lines(orch, project)
    assert note.startswith("Done: xxx") and note.endswith("…")
    assert len(note) == memories.LOG_LINE_CHARS


def test_a_compaction_says_so_and_what_the_last_turn_did(orch: Orchestrator, project: str) -> None:
    agent_id = worker(orch, project)
    finish(orch, agent_id, "Wrote the parser.")

    run_id = finish(orch, agent_id, "compacted 48k -> 1k tokens", kind=COMPACT)

    assert lines(orch, project)[-1] == (
        agent_id,
        "worker",
        str(run_id),
        "compacted 48k -> 1k tokens; last turn: Wrote the parser.",
    )


def test_failed_runs_and_agents_without_a_project_add_nothing(
    orch: Orchestrator, project: str
) -> None:
    agent_id = worker(orch, project)
    finish(orch, agent_id, "half way", status=RunStatus.FAILED)
    orch.orchestrator()
    finish(orch, ORCHESTRATOR_ID, "Planned the week.")

    assert lines(orch, project) == []
    assert not (memory.root(memory.Scope.USER, None) / "log").exists()


def test_a_line_that_looks_like_a_secret_is_left_out(orch: Orchestrator, project: str) -> None:
    agent_id = worker(orch, project)

    finish(orch, agent_id, "Set api_key = abcdefgh12345678 in the config")

    ((*_, note),) = lines(orch, project)
    assert note == "(left out: it looks like it holds a secret)"
    assert "abcdefgh" not in log_file(orch, project).read_text()


def test_a_run_is_logged_once(orch: Orchestrator, project: str) -> None:
    agent_id = worker(orch, project)
    run_id = finish(orch, agent_id, "Done.")

    lifecycle.run_ended(orch.store, run_id, agent_id, no_launch, recheck=True)  # reconcile

    assert len(lines(orch, project)) == 1


def test_only_the_start_of_a_line_counts_as_logged(repo: Path) -> None:
    def logged(key: str) -> re.Pattern:
        return re.compile(rf"- \d\d:\d\d {re.escape(key)}: ")

    day = dt.date(2026, 12, 17)
    first = "- 09:00 data (worker, run 1): saw a (worker, run 1): in the output"
    assert memory.append_log(repo, first, day, unless=logged("data (worker, run 1)"))

    # Another id that ends the same way, quoted in a note too: not logged yet.
    assert memory.append_log(
        repo, "- 09:01 a (worker, run 1): one", day, unless=logged("a (worker, run 1)")
    )
    assert not memory.append_log(
        repo, "- 09:02 a (worker, run 1): again", day, unless=logged("a (worker, run 1)")
    )
    text = (repo / ".agents" / "memory" / "log" / "2026-12-17.md").read_text()
    assert text.count("\n- ") == 2


def test_a_log_folder_that_is_a_link_is_refused_and_the_turn_ends_anyway(
    orch: Orchestrator, project: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    agent_id = worker(orch, project)
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    folder = log_file(orch, project).parent
    folder.parent.mkdir(parents=True)
    folder.symlink_to(elsewhere)

    finish(orch, agent_id, "Done.")  # no exception

    assert list(elsewhere.iterdir()) == []
    assert "writing the memory log failed" in capsys.readouterr().err


def test_append_log_keeps_earlier_lines(repo: Path) -> None:
    day = dt.date(2026, 12, 17)
    memory.append_log(repo, "- 09:00 a (worker, run 1): one", day)
    memory.append_log(repo, "- 09:05 b (worker, run 2): two", day)

    text = (repo / ".agents" / "memory" / "log" / "2026-12-17.md").read_text()
    assert text == (
        "# Memory log 2026-12-17\n\n"
        "- 09:00 a (worker, run 1): one\n"
        "- 09:05 b (worker, run 2): two\n"
    )
    assert memory.read(memory.Scope.PROJECT, repo) == []  # not taken for entries


def test_the_log_stays_out_of_git(repo: Path) -> None:
    memory.append_log(repo, "- 09:00 a (worker, run 1): one")

    assert (repo / ".agents" / "memory" / "log" / ".gitignore").read_text() == "*\n"
    status = subprocess.run(
        ["git", "-C", str(repo), "status", "--porcelain"], capture_output=True, text=True
    )
    assert status.returncode == 0 and status.stdout == ""
