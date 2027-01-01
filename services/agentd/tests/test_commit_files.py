# ruff: noqa: F811  (the fixtures of the other tests, imported, are parameters here)
"""Committing the files and hunks the owner chooses (core/commit_files.py): what is taken, what
stays, and what is refused. The repositories are real."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient
from test_chat_repos import chat, folder  # noqa: F401  (fixtures)
from test_code_view import agent_id, client, commit_all, run_git, tree  # noqa: F401
from test_step_blocks import identity  # noqa: F401

from agentd import git, record, repo_trees
from agentd.core import commit_files
from agentd.service import Orchestrator, OrchestratorError

pytestmark = pytest.mark.usefixtures("identity")

LINES = [f"line {n}" for n in range(1, 41)]


def text(**changed: str) -> str:
    """LINES with some replaced: l3="x"."""
    return "".join(f"{changed.get(f'l{n}', line)}\n" for n, line in enumerate(LINES, 1))


@pytest.fixture
def base(tree: Path) -> Path:
    """The worktree with a few committed files."""
    (tree / "app.txt").write_text(text())
    (tree / "old.txt").write_text("old\n")
    (tree / "kept.txt").write_text("kept\n")
    commit_all(tree, "base")
    return tree


def rows(orch: Orchestrator, agent: str) -> dict[str, dict[str, Any]]:
    return {row["path"]: row for repo in listed(orch, agent) for row in repo["files"]}


def listed(orch: Orchestrator, agent: str) -> list[dict[str, Any]]:
    return orch.code_uncommitted(agent)["repos"]


def pick(orch: Orchestrator, agent: str, *paths: str, **hunks: list[int]) -> list[dict[str, Any]]:
    """The files as the screen sends them: `app=[0]` is hunk 0 of app.txt."""
    seen = rows(orch, agent)
    files = [{"path": path, "version": seen[path]["version"]} for path in paths]
    for name, chosen in hunks.items():
        path = f"{name}.txt"
        files.append({"path": path, "version": seen[path]["version"], "hunks": chosen})
    return files


def shown(where: Path, path: str, commit: str = "HEAD") -> str:
    return run_git(where, "show", f"{commit}:{path}")


def status(where: Path) -> list[str]:
    return run_git(where, "status", "--porcelain", "--untracked-files=all").splitlines()


# -- what is not committed ------------------------------------------------------------------------


def test_only_what_is_not_committed_is_listed_with_a_message(
    orch: Orchestrator, agent_id: str, base: Path
) -> None:
    (base / "app.txt").write_text(text(l3="x"))
    (base / "old.txt").unlink()
    (base / "new.txt").write_text("a\nb\n")
    (base / ".env").write_text("KEY=1\n")
    (base / ".agents/tasks/x").mkdir(parents=True)
    (base / ".agents/tasks/x/plan.md").write_text("no part of the work\n")
    run_git(base, "add", "new.txt")
    index = run_git(base, "ls-files", "-s")

    found = orch.code_uncommitted(agent_id)

    [repo] = found["repos"]
    assert repo["name"] is None and repo["branch"] == orch.agent(agent_id).branch
    keys = ("path", "status", "added", "removed", "secret")
    assert [tuple(row[key] for key in keys) for row in repo["files"]] == [
        (".env", "A", 1, 0, True),
        ("app.txt", "M", 1, 1, False),
        ("new.txt", "A", 2, 0, False),
        ("old.txt", "D", 0, 1, False),
    ]
    assert repo["total"] == 4 and not repo["truncated"]
    assert found["message"] == "fix-login"
    assert run_git(base, "ls-files", "-s") == index


def test_a_files_hunks_are_numbered(orch: Orchestrator, agent_id: str, base: Path) -> None:
    (base / "app.txt").write_text(text(l3="x", l30="y"))
    (base / "new.txt").write_text("a\nb")

    found = orch.code_hunks(agent_id, "app.txt")
    assert found["splits"] and found["version"] == rows(orch, agent_id)["app.txt"]["version"]
    assert [(h["index"], h["added"], h["removed"]) for h in found["hunks"]] == [
        (0, 1, 1),
        (1, 1, 1),
    ]
    assert "+y" in found["hunks"][1]["lines"]

    new = orch.code_hunks(agent_id, "new.txt")
    assert not new["splits"]
    assert new["hunks"][0]["lines"] == ["+a", "+b", "\\ No newline at end of file"]
    with pytest.raises(OrchestratorError, match="nothing to commit"):
        orch.code_hunks(agent_id, "kept.txt")


# -- committing -----------------------------------------------------------------------------------


def test_the_chosen_files_are_committed_and_the_others_stay(
    orch: Orchestrator, agent_id: str, base: Path
) -> None:
    (base / "app.txt").write_text(text(l3="x"))
    (base / "old.txt").unlink()
    (base / "new.txt").write_text("new\n")
    (base / "run.sh").write_text("#!/bin/sh\n")
    (base / "run.sh").chmod(0o755)
    (base / "link").symlink_to("kept.txt")
    (base / "rest.txt").write_text("rest\n")

    files = pick(orch, agent_id, "old.txt", "new.txt", "run.sh", "link")
    done = orch.commit_files(agent_id, "  Tidy up\n\nWith a body\n", files)

    assert done["commit"] == run_git(base, "rev-parse", "HEAD").strip()
    assert (done["files"], done["repo"]) == (4, None)
    assert run_git(base, "log", "-1", "--format=%B").strip() == "Tidy up\n\nWith a body"
    modes = [
        line.split()[0] for line in run_git(base, "ls-tree", "HEAD", "link", "run.sh").splitlines()
    ]
    assert modes == ["120000", "100755"]
    assert status(base) == [" M app.txt", "?? rest.txt"]
    assert not list(Path(run_git(base, "rev-parse", "--absolute-git-dir").strip()).glob("*.lock"))


@pytest.mark.parametrize(
    ("chosen", "committed"),
    [
        ([0], {"l3": "x"}),
        ([1], {"l15": "one\nmore"}),
        ([2, 0], {"l3": "x", "l40": "end"}),
        ([0, 1, 2], {"l3": "x", "l15": "one\nmore", "l40": "end"}),
    ],
)
def test_the_chosen_hunks_are_committed_and_the_others_stay(
    orch: Orchestrator, agent_id: str, base: Path, chosen: list[int], committed: dict[str, str]
) -> None:
    now = text(l3="x", l15="one\nmore", l40="end")
    (base / "app.txt").write_text(now)

    orch.commit_files(agent_id, "Part", pick(orch, agent_id, app=chosen))

    assert shown(base, "app.txt") == text(**committed)
    assert (base / "app.txt").read_text() == now
    assert status(base) == ([] if len(chosen) == 3 else [" M app.txt"])


def test_a_hunk_lands_at_its_own_place_among_equal_lines(
    orch: Orchestrator, agent_id: str, base: Path
) -> None:
    same = ["{", "  a", "  b", "  c", "  d", "  e", "  f", "}"] * 6
    (base / "same.txt").write_text("\n".join(same) + "\n")
    commit_all(base, "same")
    first, last = same.copy(), same.copy()
    first[4] = last[4 + 8] = last[4 + 32] = "  changed"
    both = last.copy()
    both[4] = "  changed"
    (base / "same.txt").write_text("\n".join(both) + "\n")
    found = orch.code_hunks(agent_id, "same.txt")["hunks"]
    assert len(found) == 3

    orch.commit_files(agent_id, "Later ones", pick(orch, agent_id, same=[1, 2]))

    assert shown(base, "same.txt") == "\n".join(last) + "\n"


@pytest.mark.parametrize("ending", ["\n", "\r\n"])
def test_hunks_keep_line_endings_and_a_missing_last_newline(
    orch: Orchestrator, agent_id: str, base: Path, ending: str
) -> None:
    def data(*lines: str) -> bytes:
        return ending.join(lines).encode()

    (base / "raw.txt").write_bytes(data(*LINES))
    commit_all(base, "raw")
    (base / "raw.txt").write_bytes(data("first", *LINES, "last", ""))

    orch.commit_files(agent_id, "The end", pick(orch, agent_id, raw=[1]))
    assert git.feed(base, git.own_env(), "show", "HEAD:raw.txt") == data(*LINES, "last", "")
    orch.commit_files(agent_id, "The start", pick(orch, agent_id, raw=[0]))
    assert git.feed(base, git.own_env(), "show", "HEAD:raw.txt") == (base / "raw.txt").read_bytes()


def test_the_one_hunk_of_a_new_file_is_the_whole_file(
    orch: Orchestrator, agent_id: str, base: Path
) -> None:
    (base / "new.txt").write_text("a\nb\n")
    run_git(base, "add", "new.txt")
    with pytest.raises(OrchestratorError, match="only be committed whole"):
        orch.commit_files(agent_id, "m", pick(orch, agent_id, new=[0, 1]))
    orch.commit_files(agent_id, "New", pick(orch, agent_id, new=[0]))
    assert shown(base, "new.txt") == "a\nb\n" and status(base) == []


def test_a_lock_taken_after_the_commit_is_left_alone(
    orch: Orchestrator, agent_id: str, base: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (base / "app.txt").write_text(text(l3="x"))
    files = pick(orch, agent_id, "app.txt")
    real = os.replace

    def then_another(source: Any, target: Any) -> None:
        real(source, target)
        if str(source).endswith("index.lock"):
            Path(source).touch()

    monkeypatch.setattr(os, "replace", then_another)
    orch.commit_files(agent_id, "m", files)
    assert Path(run_git(base, "rev-parse", "--absolute-git-dir").strip(), "index.lock").exists()


def test_a_mode_change_goes_with_the_whole_file_only(
    orch: Orchestrator, agent_id: str, base: Path
) -> None:
    (base / "app.txt").write_text(text(l3="x", l30="y"))
    (base / "app.txt").chmod(0o755)

    orch.commit_files(agent_id, "Part", pick(orch, agent_id, app=[0]))
    assert run_git(base, "ls-tree", "HEAD", "app.txt").startswith("100644")
    orch.commit_files(agent_id, "Rest", pick(orch, agent_id, "app.txt"))
    assert run_git(base, "ls-tree", "HEAD", "app.txt").startswith("100755")
    assert status(base) == []


def test_what_an_agent_staged_is_not_committed_and_stays_staged(
    orch: Orchestrator, agent_id: str, base: Path
) -> None:
    (base / "app.txt").write_text(text(l3="x"))
    (base / "kept.txt").write_text("staged\n")
    (base / "new.txt").write_text("staged\n")
    run_git(base, "add", "kept.txt", "new.txt")

    orch.commit_files(agent_id, "Only the app", pick(orch, agent_id, "app.txt"))

    assert run_git(base, "show", "--format=", "--name-only").split() == ["app.txt"]
    assert status(base) == ["M  kept.txt", "A  new.txt"]


def test_the_owners_patch_settings_do_not_change_what_is_committed(
    orch: Orchestrator, agent_id: str, base: Path
) -> None:
    for name, value in (("diff.noprefix", "true"), ("diff.context", "0"), ("color.ui", "always")):
        run_git(base, "config", name, value)
    (base / "app.txt").write_text(text(l3="x", l30="y"))

    orch.commit_files(agent_id, "Part", pick(orch, agent_id, app=[1]))
    assert shown(base, "app.txt") == text(l30="y")


def test_a_filter_runs_on_what_is_committed_and_the_file_is_not_split(
    orch: Orchestrator, agent_id: str, base: Path
) -> None:
    (base / ".gitattributes").write_text("app.txt filter=upper\n")
    commit_all(base, "attributes")
    run_git(base, "config", "filter.upper.clean", "tr a-z A-Z")
    (base / "app.txt").write_text(text(l3="x", l30="y"))
    assert not orch.code_hunks(agent_id, "app.txt")["splits"]

    with pytest.raises(OrchestratorError, match="only be committed whole"):
        orch.commit_files(agent_id, "Part", pick(orch, agent_id, app=[0]))
    orch.commit_files(agent_id, "Whole", pick(orch, agent_id, "app.txt"))
    assert shown(base, "app.txt") == text(l3="x", l30="y").upper()


# -- hooks ---------------------------------------------------------------------------------------


def hook(where: Path, name: str, script: str) -> None:
    folder = Path(
        run_git(where, "rev-parse", "--path-format=absolute", "--git-path", "hooks").strip()
    )
    folder.mkdir(exist_ok=True)
    (folder / name).write_text(f"#!/bin/sh\n{script}\n")
    (folder / name).chmod(0o755)


def test_a_hook_that_refuses_says_why_and_nothing_is_committed(
    orch: Orchestrator, agent_id: str, base: Path
) -> None:
    hook(base, "pre-commit", "echo 'lint: app.txt is wrong' >&2; exit 1")
    (base / "app.txt").write_text(text(l3="x"))
    run_git(base, "add", "app.txt")
    before = run_git(base, "rev-parse", "HEAD")

    with pytest.raises(OrchestratorError, match="did not commit: lint: app.txt is wrong"):
        orch.commit_files(agent_id, "Try", pick(orch, agent_id, "app.txt"))
    assert run_git(base, "rev-parse", "HEAD") == before
    assert status(base) == ["M  app.txt"]


def test_what_a_hook_adds_is_committed_and_leaves_nothing_staged(
    orch: Orchestrator, agent_id: str, base: Path
) -> None:
    hook(base, "pre-commit", "echo made > made.txt; git add made.txt")
    (base / "app.txt").write_text(text(l3="x"))

    done = orch.commit_files(agent_id, "With more", pick(orch, agent_id, "app.txt"))
    assert done["files"] == 2 and status(base) == []


# -- refusals ------------------------------------------------------------------------------------


def test_a_file_that_changed_since_it_was_seen_is_refused(
    orch: Orchestrator, agent_id: str, base: Path
) -> None:
    (base / "app.txt").write_text(text(l3="x"))
    (base / "new.txt").write_text("a\n")
    files = pick(orch, agent_id, "app.txt", "new.txt")
    before = run_git(base, "rev-parse", "HEAD")
    (base / "new.txt").write_text("b\n")

    with pytest.raises(OrchestratorError, match=r"new\.txt or the branch changed since you saw"):
        orch.commit_files(agent_id, "Stale", files)
    assert run_git(base, "rev-parse", "HEAD") == before
    (base / "new.txt").unlink()
    with pytest.raises(OrchestratorError, match="changed since you saw"):
        orch.commit_files(agent_id, "Gone", files)


def test_a_file_that_changes_while_it_is_read_is_refused(
    orch: Orchestrator, agent_id: str, base: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (base / "app.txt").write_text(text(l3="x"))
    files = pick(orch, agent_id, "app.txt")
    real = git.choose_files

    def meanwhile(*args: Any) -> None:
        (base / "app.txt").write_text(text(l3="unseen"))
        real(*args)

    monkeypatch.setattr(git, "choose_files", meanwhile)
    with pytest.raises(OrchestratorError, match="changed since you saw"):
        orch.commit_files(agent_id, "Race", files)
    assert shown(base, "app.txt") == text()


@pytest.mark.parametrize(
    ("message", "files", "error"),
    [
        (" \n", [{"path": "app.txt", "version": "v"}], "write a message"),
        ("m" * (commit_files.MAX_MESSAGE + 1), [{"path": "app.txt", "version": "v"}], "longer"),
        ("m", [], "at least one file"),
        ("m", ["app.txt"], "each file"),
        ("m", [{"path": "app.txt"}], "the version of app.txt"),
        ("m", [{"path": "../x", "version": "v"}], "'..'"),
        ("m", [{"path": "app.txt", "version": "v", "hunks": []}], "hunks of app.txt"),
        ("m", [{"path": "app.txt", "version": "v", "hunks": [True]}], "hunks of app.txt"),
        ("m", [{"path": "app.txt", "version": "v"}] * 2, "named twice"),
        ("m", [{"path": "kept.txt", "version": "v"}], "changed since you saw"),
    ],
)
def test_what_cannot_be_committed_is_refused(
    orch: Orchestrator, agent_id: str, base: Path, message: str, files: list, error: str
) -> None:
    (base / "app.txt").write_text(text(l3="x"))
    with pytest.raises(OrchestratorError) as refused:
        orch.commit_files(agent_id, message, files)
    assert error in str(refused.value)


def test_an_unknown_hunk_another_branch_and_a_busy_worktree_are_refused(
    orch: Orchestrator, agent_id: str, base: Path
) -> None:
    (base / "app.txt").write_text(text(l3="x", l30="y"))
    with pytest.raises(OrchestratorError, match="no such hunk"):
        orch.commit_files(agent_id, "m", pick(orch, agent_id, app=[2]))
    lock = Path(run_git(base, "rev-parse", "--absolute-git-dir").strip(), "index.lock")
    lock.touch()
    with pytest.raises(OrchestratorError, match="another git command"):
        orch.commit_files(agent_id, "m", pick(orch, agent_id, "app.txt"))
    assert lock.exists()
    os.unlink(lock)
    run_git(base, "switch", "-q", "-c", "elsewhere")
    with pytest.raises(OrchestratorError, match="`elsewhere` checked out"):
        orch.commit_files(agent_id, "m", pick(orch, agent_id, "app.txt"))


# -- several repositories, the chat and the routes -------------------------------------------------


@pytest.mark.usefixtures("team_chats", "owner_commits")
def test_each_repository_is_committed_on_its_own(orch: Orchestrator, folder: Path) -> None:
    lead, root = chat(orch)
    (root / "backend/code.txt").write_text("b\n")
    (root / "frontend/code.txt").write_text("f\n")
    (root / "compose.yml").write_text("more\n")
    found = listed(orch, lead.id)
    assert [(repo["name"], [f["path"] for f in repo["files"]]) for repo in found] == [
        ("backend", ["backend/code.txt"]),
        ("frontend", ["frontend/code.txt"]),
    ]
    files = pick(orch, lead.id, "backend/code.txt", "frontend/code.txt")
    with pytest.raises(OrchestratorError, match="one at a time"):
        orch.commit_files(lead.id, "Both", files)
    with pytest.raises(OrchestratorError, match="in no Git repository"):
        orch.commit_files(lead.id, "m", [{"path": "compose.yml", "version": "v"}])

    done = orch.commit_files(lead.id, "The front", files[1:])

    assert (done["repo"], done["files"]) == ("frontend", 1)
    assert run_git(root / "frontend", "log", "-1", "--format=%s").strip() == "The front"
    assert status(root / "frontend") == [] and status(root / "backend") == [" M code.txt"]
    assert record.entries(orch.store, lead.id)[0][-1].text == (
        f"You committed 1 file on `{repo_trees.branch_of(lead)}` in frontend ({done['commit'][:12]}): The front"
    )


def test_the_routes_list_the_hunks_and_commit_for_this_site_only(
    client: TestClient, orch: Orchestrator, agent_id: str, base: Path
) -> None:
    (base / "app.txt").write_text(text(l3="x", l30="y"))
    url = f"/api/agents/{agent_id}/code"
    row = client.get(f"{url}/uncommitted").json()["repos"][0]["files"][0]
    found = client.get(f"{url}/uncommitted/patch", params={"path": "app.txt"}).json()
    assert row["version"] == found["version"] and len(found["hunks"]) == 2
    file = {"path": "app.txt", "version": row["version"], "hunks": [0]}
    body = {"message": "From the page", "files": [file]}

    foreign = client.post(f"{url}/commit", json=body, headers={"origin": "http://evil.example"})
    assert foreign.status_code == 403 and client.get(f"{url}/commit").status_code == 405
    mine = {"origin": "http://localhost"}
    done = client.post(f"{url}/commit", json=body, headers=mine)
    assert done.status_code == 200 and shown(base, "app.txt") == text(l3="x")
    again = client.post(f"{url}/commit", json=body, headers=mine)
    assert again.status_code == 400 and "changed since you saw it" in again.json()["error"]
