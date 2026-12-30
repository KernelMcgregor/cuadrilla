"""Folders without Git (copies.py, core/folders.py): the copy a chat works on, its snapshots, the
diff against them, undo, apply, and Initialize Git."""

from __future__ import annotations

import json
import os
import stat
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest
from fakeprovider import FakeClaude
from starlette.testclient import TestClient

from agentd import copies, git, providers
from agentd.service import NeedsConfirmation, Orchestrator, OrchestratorError
from agentd.web.app import app

# Chats on Auto run as one team, without a pick (conftest.team_chats).
pytestmark = pytest.mark.usefixtures("team_chats")

ORIGIN = {"origin": "http://localhost"}


def write(root: Path, files: dict[str, str]) -> None:
    for path, text in files.items():
        (root / path).parent.mkdir(parents=True, exist_ok=True)
        (root / path).write_text(text)


def files(root: Path) -> set[str]:
    return {
        str(path.relative_to(root))
        for path in root.rglob("*")
        if not path.is_dir() and ".git" not in path.relative_to(root).parts
    }


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    path = tmp_path / "sales"
    write(path, {"a.txt": "one\n", "src/b.txt": "b\n", "src/c.txt": "c\n"})
    return path


@pytest.fixture
def copy(tmp_path: Path, folder: Path) -> copies.Copy:
    made = copies.Copy(tmp_path / "copies" / "chat", tmp_path / "store" / "chat")
    copies.make(made, folder)
    return made


# -- the copy ----------------------------------------------------------------------------


def test_the_copy_leaves_out_what_is_ignored_or_too_large_and_says_so(
    tmp_path: Path, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(copies, "FILE_LIMIT", 100)
    write(folder, {".gitignore": "*.tmp\n", "x.tmp": "", "src/y.tmp": "", "dump.csv": "x" * 101})
    write(folder, {"node_modules/m/index.js": "", "lib/.git/HEAD": "ref", "lib/l.txt": "l"})
    (folder / "empty").mkdir()
    (folder / "link").symlink_to("a.txt")
    (folder / "run.sh").write_text("#!/bin/sh\n")
    (folder / "run.sh").chmod(0o755)
    copy = copies.Copy(tmp_path / "copies" / "chat", tmp_path / "store")

    about = copies.make(copy, folder)

    kept = {".gitignore", "a.txt", "src/b.txt", "src/c.txt", "lib/l.txt", "link", "run.sh"}
    assert files(copy.root) == kept
    assert (copy.root / "empty").is_dir() and os.readlink(copy.root / "link") == "a.txt"
    assert os.access(copy.root / "run.sh", os.X_OK)
    assert {(each["path"], each["reason"]) for each in about["left_out"]} == {
        ("x.tmp", "ignored"),
        ("src/y.tmp", "ignored"),
        ("node_modules", "ignored"),
        ("dump.csv", "large"),
        ("lib/.git", "git"),
    }
    assert "`dump.csv` (0 MB, too large)" in copies.described(about)
    assert copies.about(copy) == about
    assert not (copy.root / ".git").exists() and not (folder / ".git").exists()


def test_a_folder_over_the_total_limit_leaves_out_its_largest_files(
    tmp_path: Path, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    write(folder, {"big.bin": "x" * 500, "bigger.bin": "x" * 600})
    monkeypatch.setattr(copies, "TOTAL_LIMIT", 550)
    copy = copies.Copy(tmp_path / "copies" / "chat", tmp_path / "store")

    about = copies.make(copy, folder)

    assert [each["path"] for each in about["left_out"]] == ["bigger.bin"]
    assert "big.bin" in files(copy.root)


def test_a_folder_with_too_many_files_is_refused_and_leaves_nothing(
    tmp_path: Path, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(copies, "FILES_LIMIT", 2)
    copy = copies.Copy(tmp_path / "copies" / "chat", tmp_path / "store")

    with pytest.raises(copies.CopyError, match="gitignore"):
        copies.make(copy, folder)

    assert not copy.made and list((tmp_path / "copies").iterdir()) == []


def test_files_are_kept_byte_for_byte_whatever_the_attributes_say(
    copy: copies.Copy, folder: Path
) -> None:
    (copy.root / ".gitattributes").write_text("* text=auto eol=lf\n*.txt filter=evil\n")
    (copy.root / "crlf.txt").write_bytes(b"one\r\ntwo\r\n")
    taken = copies.take(copy, "crlf")
    (copy.root / "crlf.txt").write_bytes(b"changed")

    copies.undo(copy, "crlf.txt", taken)

    assert (copy.root / "crlf.txt").read_bytes() == b"one\r\ntwo\r\n"


# -- snapshots and undo ------------------------------------------------------------------


def test_a_snapshot_is_taken_only_of_a_change(copy: copies.Copy) -> None:
    first = copies.take(copy, "nothing new")
    write(copy.root, {"a.txt": "two\n", "new.txt": "n"})
    second = copies.take(copy, "Edited a.txt", "lead-1", 7)
    os.unlink(copy.root / "src/b.txt")
    copies.take(copy, "After a command", "lead-1", 7)

    third, again, start = copies.snapshots(copy)

    assert start.id == first == copies.base(copy) and start.files == []
    assert (again.id, again.label, again.agent, again.run) == (second, "Edited a.txt", "lead-1", 7)
    assert again.files == ["a.txt", "new.txt"] and third.files == ["src/b.txt"]


def test_undo_puts_a_file_back_and_can_be_undone(copy: copies.Copy) -> None:
    write(copy.root, {"a.txt": "two\n"})
    middle = copies.take(copy, "two")
    write(copy.root, {"a.txt": "three\n", "deep/new.txt": "n"})
    os.unlink(copy.root / "src/b.txt")

    before = copies.undo(copy, "a.txt")["snapshot"]
    assert (copy.root / "a.txt").read_text() == "one\n"
    copies.undo(copy, "a.txt", middle)
    assert (copy.root / "a.txt").read_text() == "two\n"
    copies.undo(copy, "a.txt", before)
    assert (copy.root / "a.txt").read_text() == "three\n"

    copies.undo(copy, "deep/new.txt")
    copies.undo(copy, "src/b.txt")
    assert not (copy.root / "deep").exists()
    assert (copy.root / "src/b.txt").read_text() == "b\n"

    with pytest.raises(copies.CopyError, match="no changes"):
        copies.undo(copy, "src/b.txt")
    with pytest.raises(copies.CopyError, match="no snapshot"):
        copies.undo(copy, "a.txt", "f" * 40)


def test_undo_never_writes_through_a_link(copy: copies.Copy, tmp_path: Path) -> None:
    outside = tmp_path / "outside"
    write(outside, {"b.txt": "mine"})
    copies.shutil.rmtree(copy.root / "src")
    (copy.root / "src").symlink_to(outside)

    copies.undo(copy, "src/b.txt")

    assert (outside / "b.txt").read_text() == "mine"
    assert (copy.root / "src/b.txt").read_text() == "b\n"


def test_a_repository_an_agent_makes_inside_is_kept_as_files(copy: copies.Copy) -> None:
    write(copy.root, {"tool/t.txt": "t"})
    subprocess.run(["git", "init", "-q", str(copy.root / "tool")], check=True)

    copies.take(copy, "cloned")

    assert copies.snapshots(copy)[0].files == ["tool/t.txt"]


# -- apply -------------------------------------------------------------------------------


def test_apply_writes_only_what_changed_and_then_nothing_is_left(
    copy: copies.Copy, folder: Path
) -> None:
    (folder / "a.txt").chmod(0o600)
    write(folder, {"src/c.txt": "the owner's\n", "mine.txt": "m"})
    write(copy.root, {"a.txt": "two\n", "new/n.txt": "n", "run.sh": "x"})
    (copy.root / "run.sh").chmod(0o755)
    os.unlink(copy.root / "src/b.txt")

    done = copies.apply(copy, folder)

    assert done == {"applied": ["a.txt", "new/n.txt", "run.sh", "src/b.txt"], "too_large": []}
    assert files(folder) == {"a.txt", "new/n.txt", "run.sh", "src/c.txt", "mine.txt"}
    assert (folder / "a.txt").read_text() == "two\n"
    assert stat.S_IMODE((folder / "a.txt").stat().st_mode) == 0o600
    assert os.access(folder / "run.sh", os.X_OK)
    assert (folder / "src/c.txt").read_text() == "the owner's\n"
    assert copies.changed(copy) == 0
    assert copies.apply(copy, folder)["applied"] == []


def test_apply_asks_before_it_overwrites_the_owners_change(copy: copies.Copy, folder: Path) -> None:
    write(copy.root, {"a.txt": "two\n", "src/b.txt": "bb\n", "new.txt": "agent"})
    write(folder, {"a.txt": "the owner's\n", "new.txt": "the owner's"})

    with pytest.raises(copies.Conflict) as refused:
        copies.apply(copy, folder)
    assert refused.value.paths == ["a.txt", "new.txt"]
    assert (folder / "src/b.txt").read_text() == "b\n"  # nothing was written

    assert copies.apply(copy, folder, ["src/b.txt"])["applied"] == ["src/b.txt"]
    copies.apply(copy, folder, overwrite=True)
    assert (folder / "a.txt").read_text() == "two\n"
    assert (folder / "new.txt").read_text() == "agent"


def test_apply_never_writes_through_a_link_of_the_folder(
    copy: copies.Copy, folder: Path, tmp_path: Path
) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    (folder / "out").symlink_to(outside)
    write(copy.root, {"out/x.txt": "x"})

    with pytest.raises(copies.CopyError, match="in the way"):
        copies.apply(copy, folder)

    assert list(outside.iterdir()) == []


def test_apply_replaces_a_folder_by_a_file_and_back(copy: copies.Copy, folder: Path) -> None:
    copies.shutil.rmtree(copy.root / "src")
    write(copy.root, {"src": "a file now"})
    os.unlink(copy.root / "a.txt")
    write(copy.root, {"a.txt/inner": "i"})

    copies.apply(copy, folder)

    assert (folder / "src").read_text() == "a file now"
    assert (folder / "a.txt/inner").read_text() == "i"


def test_apply_of_a_file_renamed_in_case_only_keeps_it(copy: copies.Copy, folder: Path) -> None:
    os.rename(copy.root / "a.txt", copy.root / "A.txt")

    copies.apply(copy, folder)

    assert "A.txt" in os.listdir(folder) and (folder / "A.txt").read_text() == "one\n"


def test_a_file_grown_too_large_is_named_and_not_applied(
    copy: copies.Copy, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(copies, "FILE_LIMIT", 100)
    write(copy.root, {"a.txt": "x" * 101, "out.bin": "x" * 101})

    assert copies.changed(copy) == 2
    assert copies.apply(copy, folder) == {"applied": [], "too_large": ["a.txt", "out.bin"]}
    assert (folder / "a.txt").read_text() == "one\n"


def test_a_copy_that_grows_past_the_file_limit_keeps_what_it_had(
    copy: copies.Copy, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(copies, "FILES_LIMIT", 4)
    write(copy.root, {"a.txt": "two\n", "m1": "", "m2": "", "m3": ""})

    done = copies.apply(copy, folder)

    assert done == {"applied": ["a.txt", "m1"], "too_large": ["m2", "m3"]}


def test_a_copy_without_its_snapshots_is_not_taken_for_unchanged(copy: copies.Copy) -> None:
    copies.shutil.rmtree(copy.store)

    with pytest.raises(copies.CopyError, match="missing"):
        copies.changed(copy)


def test_a_link_out_of_the_folder_is_left_out(tmp_path: Path, folder: Path) -> None:
    (folder / "data").symlink_to(tmp_path)
    (folder / "up").symlink_to("../elsewhere")
    copy = copies.Copy(tmp_path / "copies" / "links", tmp_path / "links")

    about = copies.make(copy, folder)

    assert [(each["path"], each["reason"]) for each in about["left_out"]] == [
        ("data", "link"),
        ("up", "link"),
    ]
    assert not {"data", "up"} & files(copy.root)


def test_a_file_name_with_control_characters_is_listed(copy: copies.Copy) -> None:
    write(copy.root, {"odd\x01\n\x03name": "x"})
    copies.take(copy, "odd")
    assert copies.snapshots(copy)[0].files == ["odd\x01\n\x03name"]


# -- joining copies ----------------------------------------------------------------------


def copy_of(tmp_path: Path, source: Path, name: str) -> copies.Copy:
    made = copies.Copy(tmp_path / "copies" / name, tmp_path / "store" / name)
    copies.make(made, source)
    return made


def test_a_copy_of_a_copy_joins_it_with_what_both_changed(
    copy: copies.Copy, tmp_path: Path
) -> None:
    api, web = copy_of(tmp_path, copy.root, "api"), copy_of(tmp_path, copy.root, "web")
    write(copy.root, {"src/b.txt": "the chat's\n"})
    write(api.root, {"api.txt": "api\n", "a.txt": "two\n"})
    os.unlink(web.root / "src/c.txt")
    write(web.root, {"web/w.txt": "w\n"})

    assert copies.join(copy, api, "api") == []
    assert copies.join(copy, web, "web") == []

    assert files(copy.root) == {"a.txt", "api.txt", "src/b.txt", "web/w.txt"}
    assert (copy.root / "a.txt").read_text() == "two\n"
    assert (copy.root / "src/b.txt").read_text() == "the chat's\n"
    assert copies.snapshots(copy)[0].label == "Joined web"
    assert copies.changed(api) == 0  # its changes are the chat's now
    assert copies.join(copy, api, "api") == []  # joining again changes nothing
    assert copies.snapshots(copy)[0].label == "Joined web"


def test_a_copy_that_conflicts_leaves_both_sides_marked_in_the_chats_copy(
    copy: copies.Copy, tmp_path: Path
) -> None:
    other = copy_of(tmp_path, copy.root, "web")
    write(copy.root, {"a.txt": "mine\n"})
    write(other.root, {"a.txt": "theirs\n", "new.txt": "n\n"})

    assert copies.join(copy, other, "web") == ["a.txt"]

    text = (copy.root / "a.txt").read_text()
    assert "<<<<<<<" in text and "mine" in text and "theirs" in text
    assert (copy.root / "new.txt").read_text() == "n\n"
    before = next(each for each in copies.snapshots(copy) if each.label == "Before joining web")
    copies.undo(copy, "a.txt", before.id)
    assert (copy.root / "a.txt").read_text() == "mine\n"
    write(copy.root, {"a.txt": "solved\n"})
    assert copies.join(copy, other, "web") == []  # once marked, it is joined
    assert (copy.root / "a.txt").read_text() == "solved\n"


def test_a_copy_of_the_folder_joins_a_chats_copy_made_after_it(
    copy: copies.Copy, folder: Path, tmp_path: Path
) -> None:
    write(copy.root, {"a.txt": "step\n"})
    write(folder, {"src/b.txt": "the owner's\n"})
    chat = copy_of(tmp_path, folder, "chat-later")

    assert copies.join(chat, copy, "step") == []

    assert (chat.root / "a.txt").read_text() == "step\n"
    assert (chat.root / "src/b.txt").read_text() == "the owner's\n"


# -- the chats of such a folder ----------------------------------------------------------


@pytest.fixture
def client() -> TestClient:
    return TestClient(app, base_url="http://localhost")


@pytest.fixture
def plain(orch: Orchestrator, folder: Path, monkeypatch: pytest.MonkeyPatch) -> str:
    monkeypatch.setenv(
        "ORCH_PROVIDERS", "fake=fakeprovider:FakeProvider,claude=fakeprovider:FakeClaude"
    )
    monkeypatch.setitem(providers.PROVIDERS, "claude", FakeClaude())
    for who in ("AUTHOR", "COMMITTER"):  # Initialize Git asks for an identity
        monkeypatch.setenv(f"GIT_{who}_NAME", "t")
        monkeypatch.setenv(f"GIT_{who}_EMAIL", "t@example.com")
    project = orch.add_project(str(folder), "sales", "fake")
    assert not project.git and "copy" in (orch.project_note(project) or "")
    return project.name


def chat(orch: Orchestrator, prompt: str, provider: str = "claude") -> tuple[str, Path]:
    """A chat whose first turn has ended, and its copy."""
    started = orch.start_chat("sales", prompt, provider=provider, workflow="solo")
    lead = started["chat"]["id"]
    assert orch.wait([lead], timeout=60)[0]
    run = orch.store.get_run(started["run_id"])
    assert run and run.status == "done", run and run.error
    return lead, Path(orch.agent(lead).cwd)


def post(client: TestClient, route: str, **body: Any) -> dict[str, Any]:
    reply = client.post(f"/api/projects/sales{route}", json=body, headers=ORIGIN)
    assert reply.status_code == 200, reply.text
    return reply.json()


def test_a_chat_is_not_called_finished_before_its_changes_are_applied(
    orch: Orchestrator, client: TestClient, plain: str
) -> None:
    lead, _ = chat(orch, f"Do it\nWRITE a.txt {json.dumps('two')}")
    deadline = time.monotonic() + 60  # its workflow's end runs in a process of its own
    while (before := orch.chat_outcome("sales", lead))["state"] == "working":
        assert time.monotonic() < deadline
        time.sleep(0.05)
    assert (before["state"], before["repos"], before["next"]) == ("in_review", [], None)
    post(client, f"/chats/{lead}/apply")
    # It reads as working again for a moment, as what follows the workflow's end begins.
    while (after := orch.chat_outcome("sales", lead))["state"] == "working":
        assert time.monotonic() < deadline
        time.sleep(0.05)
    assert after["next"] == "mark_done"


def test_a_chat_works_on_a_copy_and_its_changes_are_reviewed_undone_and_applied(
    orch: Orchestrator, client: TestClient, plain: str, folder: Path
) -> None:
    write(folder, {"node_modules/m.js": ""})
    prompt = f"Do it\nWRITE a.txt {json.dumps('two')}\nWRITE new.txt {json.dumps('n')}\nRUN true"

    lead, root = chat(orch, prompt)

    assert (folder / "a.txt").read_text() == "one\n" and not (folder / "new.txt").exists()
    (view,) = client.get("/api/projects/sales/chats").json()["chats"]
    assert view["branch"] is None and view["worktree"] == str(root)
    assert view["copy"]["left_out"] == [{"path": "node_modules", "reason": "ignored", "size": None}]
    entries = orch.chat_record("sales", lead)["entries"]
    assert any("node_modules" in entry["text"] for entry in entries if entry["kind"] == "note")
    edit = next(entry for entry in entries if entry["kind"] == "edit")
    assert edit["edits"][0]["diff"].startswith("@@") and edit["edits"][0]["removed"] == 1

    code = f"/api/agents/{lead}/code"
    changes = client.get(f"{code}/changes").json()
    assert [(row["path"], row["status"]) for row in changes["files"]] == [
        ("a.txt", "M"),
        ("new.txt", "A"),
    ]
    assert "+two" in client.get(f"{code}/patch?path=a.txt").json()["patch"]
    revert = client.post(
        f"{code}/revert", json={"path": "a.txt"}, headers={"origin": "http://localhost"}
    )
    assert "undoes a file of the chat's copy" in revert.json()["error"]
    commits = client.get(f"{code}/commits").json()
    assert (commits["commits"], commits["branch"], commits["upstream"]) == ([], None, None)
    url = f"/chats/{lead}"
    taken = client.get(f"/api/projects/sales{url}/snapshots").json()["snapshots"]
    edited = next(each for each in taken if each["files"] == ["a.txt"])
    assert edited["label"] == "Edited a.txt" and edited["agent"] == lead
    since = client.get(f"{code}/changes?since={edited['id']}").json()
    assert [row["path"] for row in since["files"]] == ["new.txt"]
    assert "new.txt" in orch.changes(lead)
    assert "2 changed files not applied" in (orch.unsaved(orch.agent(lead)) or "")

    post(client, f"{url}/undo", path="new.txt")
    write(folder, {"a.txt": "the owner's"})
    assert "a.txt" in post(client, f"{url}/apply")["confirm"]
    assert post(client, f"{url}/apply", confirm=True)["applied"] == ["a.txt"]

    assert (folder / "a.txt").read_text() == "two" and not (folder / "new.txt").exists()
    assert orch.unsaved(orch.agent(lead)) is None
    assert client.get(f"{code}/changes").json()["files"] == []

    assert "copy of the folder" in post(client, f"{url}/delete")["confirm"]
    post(client, f"{url}/delete", confirm=True)
    assert not root.exists() and folder.is_dir()


def test_an_applied_file_is_its_chats_until_it_changes_again(
    orch: Orchestrator, client: TestClient, plain: str, folder: Path
) -> None:
    def applied() -> list[tuple[str, str]]:
        files = client.get("/api/projects/sales/applied").json()["files"]
        return [(each["path"], each["chat_id"]) for each in files]

    writes = "\n".join(f"WRITE {name} {json.dumps('one chat')}" for name in ("a.txt", "new.txt"))
    first, _ = chat(orch, f"Do it\n{writes}\nRUN rm src/b.txt")
    assert applied() == []

    post(client, f"/chats/{first}/apply")
    assert applied() == [("a.txt", first), ("new.txt", first), ("src/b.txt", first)]

    write(folder, {"new.txt": "the owner's", "src/b.txt": "back"})
    assert applied() == [("a.txt", first)]
    write(folder, {"new.txt": "one chat"})  # as the chat left it again
    assert applied() == [("a.txt", first), ("new.txt", first)]

    second, _ = chat(orch, f"Do it\nWRITE a.txt {json.dumps('another')}")
    post(client, f"/chats/{second}/apply")
    assert applied() == [("a.txt", second), ("new.txt", first)]

    post(client, f"/chats/{first}/delete", confirm=True)
    assert applied() == [("a.txt", second)]


def test_apply_tells_what_it_wrote_even_when_it_stops_halfway(
    copy: copies.Copy, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    write(copy.root, {"a.txt": "two\n", "same.txt": "s", "z.txt": "z"})
    write(folder, {"same.txt": "s"})  # nothing to write
    told: list[copies.Written] = []
    written = copies._written

    def stops(*given: Any) -> Any:
        yield next(written(*given))
        raise OSError("disk full")

    monkeypatch.setattr(copies, "_written", stops)
    with pytest.raises(copies.CopyError, match="disk full"):
        copies.apply(copy, folder, on_written=told.append)
    monkeypatch.undo()
    copies.apply(copy, folder, on_written=told.append)
    copies.apply(copy, folder, on_written=told.append)  # nothing is left

    assert [list(each) for each in told] == [["a.txt"], ["z.txt"]]
    assert told[0]["a.txt"] == copies.held(folder / "a.txt")


def test_sub_agents_share_the_chats_copy_or_get_a_copy_of_it(
    orch: Orchestrator, plain: str, folder: Path
) -> None:
    lead, root = chat(orch, "TOUCH made.txt", "fake")

    worker = orch.create_agent("sales", parent_id=lead)
    reviewer = orch.create_agent("sales", parent_id=lead, role="reviewer")
    alone, _ = orch.spawn("sales", "TOUCH alone.txt", parent_id=lead, worktree=True)
    assert orch.wait([alone.id], timeout=60)[0]

    assert (worker.cwd, reviewer.cwd) == (str(root), str(root))
    assert {"made.txt", "alone.txt"} <= files(Path(alone.cwd))
    assert not (root / "alone.txt").exists() and "made.txt" not in files(folder)
    with pytest.raises(OrchestratorError, match="not a Git repository"):
        orch.create_agent("sales", parent_id=lead, base="main")


def test_a_chat_of_a_folder_without_git_has_no_branch_to_start_from(
    orch: Orchestrator, plain: str
) -> None:
    with pytest.raises(OrchestratorError, match="not a Git repository"):
        orch.start_chat("sales", "hello", branch="main")
    assert orch.store.list_agents("sales") == []


def test_the_lead_is_told_that_there_is_no_git(
    orch: Orchestrator, plain: str, folder: Path
) -> None:
    from agentd import config

    started = orch.start_chat("sales", "hello", provider="fake")
    assert orch.wait([started["chat"]["id"]], timeout=60)[0]

    ctx = json.loads((config.run_dir(started["run_id"]) / "ctx.json").read_text())
    prompt = ctx["system_prompt"]
    assert "This folder has no Git" in prompt and "You work on branch" not in prompt
    assert "- Pull request: this task opens none" in prompt and "- Commits: none" in prompt


# -- Initialize Git ----------------------------------------------------------------------


def run_git(root: Path, *args: str) -> str:
    return git.git(root, *args)


def test_initialize_git_makes_the_chats_copies_worktrees_that_merge(
    orch: Orchestrator, client: TestClient, plain: str, folder: Path
) -> None:
    write(folder, {".env": "KEY=value", "node_modules/m.js": ""})
    lead, root = chat(orch, "TOUCH made.txt", "fake")
    write(root, {"a.txt": "two\n"})
    write(folder, {"src/b.txt": "the owner's\n"})  # after the chat's copy
    before = files(root)

    done = post(client, "/init-git")

    branch = f"orch/{root.name}"
    assert done["agents"] == [lead] and orch.project("sales").git
    assert {each["path"] for each in done["left_out"]} == {".env", "node_modules"}
    assert run_git(folder, "status", "--porcelain") == ""
    tracked = run_git(folder, "log", "--all", "--name-only", "--format=").split()
    assert ".env" not in tracked and "a.txt" in tracked
    assert files(root) == before and git.current_branch(root) == branch
    assert (root / "a.txt").read_text() == "two\n"
    agent = orch.agent(lead)
    assert (agent.branch, agent.base_ref) == (branch, done["branch"])
    changed = {row["path"] for row in orch.code_changes(lead)["files"]}
    assert {"a.txt", "made.txt"} <= changed and "src/b.txt" not in changed

    run_git(root, "add", "a.txt")
    run_git(root, "commit", "-qm", "two")
    run_git(folder, "merge", "-q", branch)
    assert (folder / "a.txt").read_text() == "two\n"
    assert (folder / "src/b.txt").read_text() == "the owner's\n"

    orch.send(lead, "TOUCH more.txt")
    assert orch.wait([lead], timeout=60)[0] and (root / "more.txt").exists()
    (view,) = orch.chat_list("sales")
    assert view["branch"] == branch and view["copy"] is None


def test_initialize_git_that_fails_changes_nothing(
    orch: Orchestrator, plain: str, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead, root = chat(orch, "TOUCH made.txt", "fake")
    before = files(root), files(folder)

    def broken(*args: object) -> None:
        raise git.GitError("no room")

    with monkeypatch.context() as patched:
        patched.setattr(copies, "_link", broken)
        with pytest.raises(OrchestratorError, match="no room"):
            orch.initialize_git("sales")

    assert not (folder / ".git").exists() and not (root / ".git").exists()
    assert (files(root), files(folder)) == before
    assert orch.agent(lead).owns_copy and not orch.project("sales").git
    orch.initialize_git("sales")
    assert git.current_branch(root) == f"orch/{root.name}"


def test_initialize_git_asked_twice_at_once_happens_once(
    orch: Orchestrator, plain: str, folder: Path
) -> None:
    _, root = chat(orch, "TOUCH made.txt", "fake")

    def once(_: int) -> str:
        try:
            return Orchestrator().initialize_git("sales")["branch"]
        except OrchestratorError as exc:
            return str(exc)

    with ThreadPoolExecutor(2) as pool:
        answers = sorted(pool.map(once, range(2)))

    assert any("has Git already" in answer for answer in answers)
    assert git.has_commits(folder) and git.has_commits(root) and orch.project("sales").git


def test_initialize_git_is_refused_where_it_cannot_be_right(
    orch: Orchestrator, plain: str, folder: Path
) -> None:
    write(folder, {"lib/l.txt": "l"})
    subprocess.run(["git", "init", "-q", str(folder / "lib")], check=True)
    with pytest.raises(OrchestratorError, match="holds Git repositories already: lib"):
        orch.initialize_git("sales")
    assert not (folder / ".git").exists()

    started = orch.start_chat("sales", "SLEEP 30", provider="fake")
    with pytest.raises(OrchestratorError, match="queued or running"):
        orch.initialize_git("sales")
    orch.stop(started["chat"]["id"])


def test_a_folder_the_owner_made_a_repository_is_taken_as_it_is(
    orch: Orchestrator, plain: str, folder: Path
) -> None:
    subprocess.run(["git", "init", "-q", "-b", "trunk", str(folder)], check=True)

    assert orch.initialize_git("sales")["branch"] == "trunk"
    assert orch.project("sales").base_branch == "trunk"
    with pytest.raises(OrchestratorError, match="has Git already"):
        orch.initialize_git("sales")


def test_a_chat_of_a_repository_has_no_copy(orch: Orchestrator, project: str) -> None:
    started = orch.start_chat(project, "hello", provider="fake")
    lead = started["chat"]["id"]
    assert orch.wait([lead], timeout=60)[0]

    assert started["chat"]["copy"] is None
    with pytest.raises(OrchestratorError, match="Git repository"):
        orch.apply_chat(project, lead)
    assert not isinstance(OrchestratorError("x"), NeedsConfirmation)
