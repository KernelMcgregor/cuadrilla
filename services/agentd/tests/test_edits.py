"""Edits with their diffs and commands in batches, in the record of a chat (edits.py, record.py):
every provider's fake CLI in a real turn, then the parts. No real CLI runs."""

from __future__ import annotations

import json
import sqlite3
import subprocess
from pathlib import Path
from typing import Any

import pytest
from fakeprovider import (
    FakeAgy,
    FakeClaude,
    FakeCodex,
    FakeCursor,
    FakeDroid,
    FakeGemini,
    FakeGrok,
    FakeOpencode,
)
from starlette.testclient import TestClient

from agentd import edits, providers, record, runner
from agentd.models import Agent, FileEdit, Run, ToolCall
from agentd.providers.agy import AgyProvider
from agentd.providers.base import turn_stream
from agentd.providers.claude import ClaudeProvider
from agentd.providers.codex import CodexProvider
from agentd.providers.cursor import CursorProvider
from agentd.providers.grok import GrokProvider
from agentd.providers.opencode import OpencodeProvider
from agentd.redact import REDACTED, redact_diff
from agentd.service import Orchestrator
from agentd.store import Store
from agentd.web.app import app

# Chats on Auto run as one team, without a pick (conftest.team_chats).
pytestmark = pytest.mark.usefixtures("team_chats")

FAKES = {
    "agy": FakeAgy,
    "claude": FakeClaude,
    "codex": FakeCodex,
    "cursor": FakeCursor,
    "droid": FakeDroid,
    "gemini": FakeGemini,
    "grok": FakeGrok,
    "opencode": FakeOpencode,
}
OLD = "one\ntwo\nthree\n"
NEW = "one\n\tTWO\nthree\nfour\n"
DIFF = "@@ -1,3 +1,4 @@\n one\n-two\n+\tTWO\n three\n+four\n"


def commit(repo: str | Path, name: str, text: str) -> None:
    (Path(repo) / name).write_text(text)
    who = ("-c", "user.name=t", "-c", "user.email=t@example.com")
    for args in (("add", "-A"), (*who, "commit", "-qm", "files", "--allow-empty")):
        subprocess.run(["git", "-C", str(repo), *args], check=True)


@pytest.fixture
def no_runners(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("agentd.core.launcher.launch", lambda store, run: None)
    monkeypatch.setattr("agentd.store.Store.reconcile", lambda self: None)


def kept(orch: Orchestrator, chat_id: str) -> list[record.Entry]:
    return record.entries(orch.store, chat_id)[0]


# -- every provider ---------------------------------------------------------------------------


@pytest.mark.parametrize("name", FAKES)
def test_a_turns_edits_and_commands(
    orch: Orchestrator,
    project: str,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    name: str,
) -> None:
    for variable in (
        "CODEX_HOME",
        "CURSOR_CONFIG_DIR",
        "GROK_HOME",
        "FACTORY_HOME_OVERRIDE",
        "XDG_DATA_HOME",
    ):
        monkeypatch.setenv(variable, str(tmp_path / variable))
    cls = FAKES[name]
    fakes = f"fake=fakeprovider:FakeProvider,{name}=fakeprovider:{cls.__name__}"
    monkeypatch.setenv("ORCH_PROVIDERS", fakes)
    monkeypatch.setitem(providers.PROVIDERS, name, cls())
    commit(orch.project("demo").path, "a.txt", OLD)
    prompt = "\n".join(
        [
            "Do it",
            f"WRITE a.txt {json.dumps(NEW)}",
            f"WRITE new/b.txt {json.dumps('hello')}",
            "RUN sleep 0.3",
            "RUN echo no; exit 3",
            f"WRITE a.txt {json.dumps(OLD)}",
            "RUN true",
        ]
    )

    started = orch.start_chat("demo", prompt, provider=name)
    lead = started["chat"]["id"]
    assert orch.wait([lead], timeout=60)[0]

    run = orch.store.get_run(started["run_id"])
    assert run.status == "done", run.error
    shown = [entry for entry in kept(orch, lead) if entry.kind not in ("message", "reply")]
    assert [entry.kind for entry in shown] == ["edit", "edit", "commands", "edit", "commands"]
    assert {entry.author for entry in shown} == {lead}
    first, second, batch, third, last = shown
    assert first.edits == [
        {
            "path": "a.txt",
            "change": "update",
            "old_path": None,
            "added": 2,
            "removed": 1,
            "diff": DIFF,
            "truncated": False,
        }
    ]
    (created,) = second.edits
    assert (created["path"], created["change"]) == ("new/b.txt", "add")
    assert (created["added"], created["removed"]) == (1, 0)
    assert created["diff"] == "@@ -0,0 +1 @@\n+hello\n\\ No newline at end of file\n"
    (back,) = third.edits  # against the turn's first edit, not the commit
    assert (back["added"], back["removed"]) == (1, 2)

    slept, failed = batch.commands
    assert "sleep 0.3" in slept.text and "exit 3" in failed.text
    # Measured as the runner reads the lines, so a busy machine shortens it: how long, below.
    assert slept.duration_ms is not None and failed.duration_ms is not None
    assert "no" in failed.output
    if name in ("agy", "gemini", "droid"):  # no exit code (Gemini CLI: of a command with output)
        assert (slept.exit_code, slept.ok, failed.exit_code, failed.ok) == (None,) * 4
        assert batch.ok is None and last.ok is None
    else:
        assert (slept.exit_code, slept.ok, failed.exit_code, failed.ok) == (0, True, 3, False)
        assert batch.ok is False and last.ok is True
    assert len(last.commands) == 1


def test_a_calls_duration_runs_from_the_call_to_its_outcome(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    now = [100.0]
    monkeypatch.setattr(runner.time, "monotonic", lambda: now[0])
    files, called = edits.Files(tmp_path), dict[str, float]()

    runner.complete_call(ToolCall(name="Bash", id="t1"), files, called)
    now[0] += 0.25
    outcome = ToolCall(id="t1", ok=True)
    runner.complete_call(outcome, files, called)
    assert outcome.duration_ms == 250 and called == {}

    runner.complete_call(ToolCall(name="Bash", id="t2"), files, called)
    reported = ToolCall(id="t2", duration_ms=5)
    runner.complete_call(reported, files, called)
    assert reported.duration_ms == 5
    unknown = ToolCall(id="t3")
    runner.complete_call(unknown, files, called)
    assert unknown.duration_ms is None


# -- what the CLIs report -----------------------------------------------------------------------


def calls(provider: Any, *lines: dict) -> list[ToolCall]:
    stream = turn_stream(provider)
    events = [event for line in lines for event in stream.feed(json.dumps(line))]
    return [event.call for event in events if event.call]


def claude(name: str, given: dict, output: Any, content: str = "ok", failed: bool = False):
    use = {"type": "tool_use", "id": "t1", "name": name, "input": given}
    done = {"type": "tool_result", "tool_use_id": "t1", "content": content, "is_error": failed}
    ended = {"type": "user", "message": {"content": [done]}, "tool_use_result": output}
    asked = {"type": "assistant", "message": {"content": [use]}}
    return calls(ClaudeProvider(), asked, ended)[-1]


def test_claude_edits() -> None:
    given = {"file_path": "/w/a.txt"}
    hunk = {"oldStart": 1, "oldLines": 1, "newStart": 1, "newLines": 1, "lines": ["-a", "+b"]}
    same = {"filePath": "/w/a.txt", "structuredPatch": [hunk], "oldString": "a", "newString": "b"}

    every = claude("Edit", given, {**same, "originalFile": "a a\n", "replaceAll": True})
    assert every.edits == [FileEdit("/w/a.txt", texts=("a a\n", "b b\n"))]
    once = claude("Edit", given, {**same, "originalFile": "a a\n", "replaceAll": False})
    assert once.edits[0].texts == ("a a\n", "b a\n")
    deleted = {"filePath": "/w/a.txt", "originalFile": "a\nb\n", "oldString": "a", "newString": ""}
    assert claude("Edit", given, deleted).edits[0].texts == ("a\nb\n", "b\n")
    large = claude("Edit", given, {**same, "originalFile": None})  # left out for its size
    assert large.edits == [FileEdit("/w/a.txt", diff="@@ -1,1 +1,1 @@\n-a\n+b\n")]
    unread = {"type": "update", "originalFile": None, "content": "b\n", "structuredPatch": []}
    assert claude("Write", given, unread).edits == [FileEdit("/w/a.txt")]
    assert claude("NotebookEdit", {"notebook_path": "/w/n.ipynb"}, {}).edits == [
        FileEdit("/w/n.ipynb")
    ]
    assert claude("Edit", given, "Error: no", "no", failed=True).edits == []
    assert claude("Edit", given, {**same, "staged": True}).edits == []  # not written
    assert claude("Read", given, {"type": "text"}).edits == []


def test_claude_commands() -> None:
    given = {"command": "x"}
    done = {"stdout": "", "stderr": "", "interrupted": False}
    explained = claude("Bash", given, {**done, "returnCodeInterpretation": "No matches found"})
    assert (explained.ok, explained.exit_code) == (True, None)
    background = claude("Bash", given, {**done, "backgroundTaskId": "b1"})
    assert (background.ok, background.exit_code) == (None, None)
    refused = claude("Bash", given, "Error: no", "Permission denied", failed=True)
    assert (refused.ok, refused.exit_code) == (False, None)


def test_a_codex_patch_of_several_files() -> None:
    changes = [
        {"path": "/w/a.txt", "kind": "update", "move_path_uri": "file:///w/my%20b.txt"},
        {"path": "/w/c.txt", "kind": "delete"},
    ]
    item = {"id": "i1", "type": "file_change", "changes": changes}

    def patch(status: str) -> ToolCall:
        line = {"type": "item.completed", "item": {**item, "status": status}}
        return calls(CodexProvider(), line)[0]

    assert patch("completed").edits == [
        FileEdit("/w/my b.txt", "update", old_path="/w/a.txt"),
        FileEdit("/w/c.txt", "delete"),
    ]
    assert patch("failed").edits == []


def test_cursor_deletes_and_background_commands() -> None:
    def done(name: str, result: dict) -> ToolCall:
        call = {"tool_call": {name: {"args": {}, "result": result}}}
        return calls(
            CursorProvider(), {"type": "tool_call", "subtype": "completed", "call_id": "c", **call}
        )[0]

    gone = done("deleteToolCall", {"success": {"path": "/w/a.txt", "prevContent": "a\n"}})
    assert gone.edits == [FileEdit("/w/a.txt", "delete", texts=("a\n", None))]
    assert done("deleteToolCall", {"rejected": {"path": "/w/a.txt"}}).edits == []
    left = done("shellToolCall", {"success": {"command": "x"}, "isBackground": True})
    assert (left.ok, left.exit_code) == (None, None)


def test_an_opencode_patch_of_several_files() -> None:
    files = [
        {"file": "a", "patch": "--- a\n+++ a\n@@ -1 +1 @@\n-a\n+b\n", "status": "modified"},
        {"file": "b", "patch": "--- b\n", "status": "added", "additions": 0, "deletions": 0},
    ]
    state = {"status": "completed", "input": {}, "output": "", "metadata": {"files": files}}
    part = {"callID": "c", "tool": "patch", "state": state}

    (call,) = calls(OpencodeProvider(), {"type": "tool_use", "part": part})

    assert [(edit.path, edit.change, edit.added) for edit in call.edits] == [
        ("a", "update", None),
        ("b", "add", 0),
    ]


def agy(name: str, given: dict, **done: Any) -> ToolCall:
    """The outcome of a tool step whose parameters come with the call only."""

    def step(state: str, info: dict) -> dict:
        update = {"step_type": "tool", "step_index": 1, "state": state, "tool_name": name}
        return {"event": "step_update", "step_update": {**update, "tool_info": info}}

    asked = step("ACTIVE", {"name": name, "parameters": given})
    return calls(AgyProvider(), asked, step("DONE", {"name": name, **done}))[-1]


@pytest.mark.parametrize(
    ("name", "key"),
    [
        ("write_file", "Path"),
        ("edit_file", "Path"),
        ("write_to_file", "TargetFile"),
        ("replace_file_content", "TargetFile"),
        ("multi_replace_file_content", "TargetFile"),
    ],
)
def test_agy_edits(name: str, key: str) -> None:
    given = {key: "/w/a.txt"}

    assert agy(name, given, output="ok").edits == [FileEdit("/w/a.txt")]
    assert agy(name, given, error={"message": "denied"}).edits == []
    assert agy(name, {}).edits == []


def test_agy_reads_are_no_edits() -> None:
    assert agy("read_file", {"Path": "/w/a.txt"}, output="text").edits == []
    assert agy("view_file", {"AbsolutePath": "/w/a.txt"}, output="text").edits == []


def grok(name: str, given: Any, status: str = "completed", **more: Any) -> ToolCall:
    """The outcome of a call; `more`: fields of the call (`kind`) or, of `done`, of its end."""
    done = {"type": "tool_call_update", "toolCallId": "c", "status": status, **more.pop("done", {})}
    asked = {"type": "tool_call", "toolCallId": "c", "toolName": name, "rawInput": given, **more}
    return calls(GrokProvider(), asked, done)[-1]


@pytest.mark.parametrize(
    ("name", "key"),
    [
        ("search_replace", "file_path"),
        ("hashline_edit", "file_path"),
        ("write", "file_path"),
        ("StrReplace", "path"),
        ("Write", "path"),
        ("EditNotebook", "target_notebook"),
    ],
)
def test_grok_edits(name: str, key: str) -> None:
    given = {key: "/w/a.txt"}

    assert grok(name, given).edits == [FileEdit("/w/a.txt")]
    assert grok(name, given, "failed").edits == []
    assert grok(name, {}).edits == []


def test_grok_deletes_patches_and_other_calls() -> None:
    assert grok("Delete", {"path": "/w/a.txt"}).edits == [FileEdit("/w/a.txt", "delete")]
    # The text of a patch is its only argument: the files are in what the call reports.
    diff = {"type": "diff", "path": "/w/a.txt", "oldText": "a", "newText": "b"}
    places = [{"path": "/w/a.txt", "line": 1}, {"path": "/w/b.txt"}]
    patched = grok("apply_patch", {"patch": "…"}, done={"content": [diff], "locations": places})
    assert patched.edits == [FileEdit("/w/a.txt"), FileEdit("/w/b.txt")]
    # A tool this does not know, by its kind; the end's empty fields take nothing away.
    known = grok("new_edit", {}, kind="edit", locations=places[:1], done={"locations": []})
    assert known.edits == [FileEdit("/w/a.txt")]
    assert grok("read_file", {"path": "/w/a.txt"}, kind="read", locations=places).edits == []


def test_grok_commands() -> None:
    def ended(output: Any) -> tuple:
        call = grok("run_terminal_command", {"command": "x"}, done={"rawOutput": output})
        return call.ok, call.exit_code

    assert ended({"exit_code": 0}) == (True, 0)
    assert ended({"exit_code": 3}) == (False, 3)
    assert ended({"task_id": "b1"}) == (None, None)  # in the background
    assert ended("text") == (None, None)


# -- what a file held ------------------------------------------------------------------------------


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    folder = tmp_path / "repo"
    folder.mkdir()
    subprocess.run(["git", "init", "-q", str(folder)], check=True)
    (folder / ".gitignore").write_text("*.log\n")
    commit(folder, "a.txt", OLD)
    return folder


def told(files: edits.Files, path: str | Path, change: str | None = None, **more: Any) -> tuple:
    edit = files.edited(FileEdit(str(path), change, **more))
    return edit.path, edit.change, edit.added, edit.removed


def test_the_diff_starts_from_what_the_file_held_as_the_turn_began(repo: Path) -> None:
    (repo / "a.txt").write_text(OLD + "not committed\n")
    (repo / "untracked.txt").write_text("a\n")
    files = edits.Files(repo)
    (repo / "a.txt").write_text(OLD)
    (repo / "untracked.txt").write_text("a\nb\n")
    (repo / "new.txt").write_text("a\n")

    assert told(files, repo / "a.txt") == ("a.txt", "update", 0, 1)
    assert told(files, "untracked.txt") == ("untracked.txt", "update", 1, 0)
    assert told(files, "new.txt") == ("new.txt", "add", 1, 0)
    (repo / "new.txt").unlink()
    assert told(files, "new.txt", "delete") == ("new.txt", "delete", 0, 1)


def test_a_commit_during_the_turn_changes_nothing(repo: Path) -> None:
    files = edits.Files(repo)
    commit(repo, "a.txt", NEW)

    assert files.edited(FileEdit("a.txt")).diff == DIFF


def test_a_moved_file_is_compared_with_the_old_one(repo: Path) -> None:
    files = edits.Files(repo)
    (repo / "a.txt").rename(repo / "b.txt")
    (repo / "b.txt").write_text(NEW)

    moved = files.edited(FileEdit("b.txt", "update", old_path="a.txt"))

    assert (moved.path, moved.old_path, moved.change) == ("b.txt", "a.txt", "update")
    assert moved.diff == DIFF


def test_what_cannot_be_told_stays_unknown(repo: Path, tmp_path: Path) -> None:
    (repo / "x.log").write_text("a\n")
    (tmp_path / "outside.txt").write_text("a\n")
    (repo / "link.txt").symlink_to(tmp_path / "outside.txt")
    (repo / "binary").write_bytes(b"\0\1")
    files = edits.Files(repo)
    (repo / "x.log").write_text("a\nb\n")
    (repo / "binary").write_bytes(b"\0\2")

    assert told(files, "x.log") == ("x.log", "update", None, None)  # ignored: never read before
    (repo / "x.log").write_text("a\n")
    assert told(files, "x.log") == ("x.log", "update", 0, 1)  # known since its first edit
    assert told(files, "binary") == ("binary", "update", None, None)
    assert told(files, "link.txt") == ("link.txt", "update", None, None)
    outside = (tmp_path / "outside.txt").resolve()
    assert told(files, tmp_path / "outside.txt") == (str(outside), "update", None, None)
    (repo / "a.txt").write_text("x" * (edits.FILE_LIMIT + 1))
    assert told(files, "a.txt") == ("a.txt", "update", None, None)
    assert told(files, "bad\0name")[2:] == (None, None)


def test_an_edit_of_an_unexpected_form_does_not_fail_the_turn(repo: Path) -> None:
    files = edits.Files(repo)

    assert files.edited(FileEdit({"a": 1})) == FileEdit("{'a': 1}", "update")  # type: ignore
    odd = files.edited(FileEdit("a.txt", {"type": "add"}, texts=(1, 2)))  # type: ignore
    assert odd == FileEdit("a.txt", "update")
    files.seconds = 0  # git was slow: the path alone
    assert told(files, "a.txt") == ("a.txt", "update", None, None)


def test_a_folder_without_git(tmp_path: Path) -> None:
    (tmp_path / "a.txt").write_text(OLD)
    files = edits.Files(tmp_path)
    (tmp_path / "a.txt").write_text(NEW)
    (tmp_path / "b.txt").write_text("a\n")

    assert told(files, "a.txt") == ("a.txt", "update", None, None)
    assert told(files, "b.txt", "add") == ("b.txt", "add", 1, 0)
    (tmp_path / "a.txt").write_text(OLD)
    assert told(files, "a.txt") == ("a.txt", "update", 1, 2)
    assert told(files, "a.txt", texts=(OLD, NEW)) == ("a.txt", "update", 2, 1)


def test_an_agent_in_a_folder_of_the_repository(repo: Path) -> None:
    (repo / "docs").mkdir()
    commit(repo, "docs/a.txt", OLD)
    files = edits.Files(repo / "docs")
    (repo / "docs" / "a.txt").write_text(NEW)
    (repo / "a.txt").write_text(NEW)

    assert told(files, "a.txt") == ("a.txt", "update", 2, 1)
    assert told(files, repo / "a.txt")[1:] == ("update", 2, 1)


def test_lines_that_look_like_a_header_are_counted() -> None:
    assert edits.count("@@ -1,2 +1,2 @@\n--- a\n+++ b\n c\n") == (1, 1)


# -- the record ----------------------------------------------------------------------------------------


def lead_of(orch: Orchestrator) -> tuple[Agent, Run]:
    return orch.spawn("demo", "Fix it", role="lead", worktree=False)


def ran(orch: Orchestrator, run: Run, command: str, ok: bool | None = True) -> None:
    call_id = f"{run.id}-{command}"
    record.tool(orch.store, run, ToolCall("shell", {"command": command}, call_id))
    record.tool(orch.store, run, ToolCall(id=call_id, ok=ok, exit_code=0, duration_ms=5))


def test_consecutive_commands_of_one_agent_are_one_entry(
    orch: Orchestrator, project: str, no_runners: None
) -> None:
    lead, run = lead_of(orch)
    worker, task = orch.spawn("demo", "Do it", parent_id=lead.id, sender=lead.id, worktree=False)
    ran(orch, run, "ls")
    ran(orch, task, "make")  # another agent's do not come between
    ran(orch, run, "pytest")
    record.reply(orch.store, run, "Done.")
    ran(orch, run, "ls again", ok=None)

    entries = kept(orch, lead.id)

    batches = [entry for entry in entries if entry.kind == "commands"]
    assert [(b.author, [c.text for c in b.commands], b.ok) for b in batches] == [
        (lead.id, ["ls", "pytest"], True),
        (worker.id, ["make"], True),
        (lead.id, ["ls again"], None),
    ]
    assert [command.kind for command in batches[0].commands] == ["command", "test"]
    assert "You used: shell ×2" in record.summary(orch.store, lead, 0)


def test_a_page_has_whole_batches(orch: Orchestrator, project: str, no_runners: None) -> None:
    started = orch.start_chat("demo", "Fix it")
    lead, run = orch.agent(started["chat"]["id"]), orch.store.get_run(started["run_id"])
    record.reply(orch.store, run, "First")
    for command in ("a", "b", "c"):
        ran(orch, run, command)
    record.reply(orch.store, run, "Last")
    client = TestClient(app, base_url="http://localhost")
    url = f"/api/projects/demo/chats/{lead.id}/record"

    page = client.get(url, params={"limit": 2}).json()

    batch, last = page["entries"]
    assert page["more"] and last["text"] == "Last" and last["commands"] is None
    assert [command["text"] for command in batch["commands"]] == ["a", "b", "c"]
    assert batch["commands"][0]["exit_code"] == 0 and batch["commands"][0]["duration_ms"] == 5
    rest = client.get(url, params={"before": batch["id"]}).json()
    assert [entry["text"] for entry in rest["entries"]] == ["First"] and not rest["more"]
    ran(orch, run, "make world")
    ran(orch, run, "make docs")
    (match,) = record.search(orch.store, "demo", "docs")[lead.id]["matches"]
    assert match["batch"] == match["id"] - 1  # the entry that shows it


def test_a_long_diff_is_cut_and_its_counts_are_not(
    orch: Orchestrator, project: str, no_runners: None
) -> None:
    lead, run = lead_of(orch)
    long = "@@ -0,0 +1,9000 @@\n" + "+line\n" * 9000
    many = [FileEdit(f"{n}.txt", "add", added=9000, removed=0, diff=long) for n in range(7)]

    record.tool(orch.store, run, ToolCall("edit", {}, "t1", True, edits=many))

    (entry,) = kept(orch, lead.id)
    assert entry.kind == "edit" and len(entry.edits) == 7
    assert all(edit["truncated"] and edit["added"] == 9000 for edit in entry.edits)
    assert all(edit["diff"].endswith("+line\n") for edit in entry.edits[:5])
    assert sum(len(edit["diff"]) for edit in entry.edits) <= record.DIFFS_LIMIT


def test_a_diff_shows_no_known_token(orch: Orchestrator, project: str, no_runners: None) -> None:
    lead, run = lead_of(orch)
    token = "ghp_" + "a1B2" * 9
    diff = f"@@ -1 +1 @@\n-key = 1\n+key = {token}\n"

    edit = FileEdit(f"{token}.txt", diff=diff)
    record.tool(orch.store, run, ToolCall("edit", {}, "t1", True, edits=[edit]))

    (entry,) = kept(orch, lead.id)
    assert "ghp_" not in json.dumps(entry.to_dict())
    assert entry.edits[0]["diff"] == f"@@ -1 +1 @@\n-key = 1\n+key = {REDACTED}\n"


def test_a_private_key_in_a_diff_keeps_its_lines() -> None:
    kind = "PRIVATE" + " KEY"
    key = [f"-----BEGIN {kind}-----", "A" * 64, "B" * 64, f"-----END {kind}-----"]
    diff = "@@ -0,0 +1,5 @@\n" + "".join(f"+{line}\n" for line in [*key, "after"])

    shown = redact_diff(diff)

    assert shown.splitlines() == ["@@ -0,0 +1,5 @@", *[f"+{REDACTED}"] * 4, "+after"]


def test_a_record_of_an_older_version_is_read(
    orch: Orchestrator, project: str, no_runners: None
) -> None:
    lead, run = lead_of(orch)
    with sqlite3.connect(orch.store.path) as conn:
        for name in ("batch", "edits", "duration_ms", "exit_code"):
            conn.execute("DROP INDEX IF EXISTS chat_record_batch")
            conn.execute(f"ALTER TABLE chat_record DROP COLUMN {name}")
        conn.execute(
            "INSERT INTO chat_record (project, chat_id, agent_id, run_id, ts, kind, author, text)"
            " VALUES ('demo', ?, ?, ?, 't', 'test', ?, 'pytest')",
            (lead.id, lead.id, run.id, lead.id),
        )
    orch.store = Store(orch.store.path)

    ran(orch, run, "ls")

    old, batch = kept(orch, lead.id)
    assert (old.kind, old.text, old.commands) == ("test", "pytest", None)
    assert [command.text for command in batch.commands] == ["ls"]
