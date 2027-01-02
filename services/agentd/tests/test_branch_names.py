"""Branches and worktree folders named after the chat's title (branch_names.py)."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path

import pytest
from test_chat_repos import commit, folder  # noqa: F401  (a folder of two repositories)

from agentd import branch_names, config, git, record, repo_trees
from agentd.core import chat_titles, folders, launcher, worktrees
from agentd.models import Agent
from agentd.service import Orchestrator

TITLE = "Show odds from every source"
CHAT = "show-odds-every-source"

pytestmark = pytest.mark.usefixtures("team_chats")


@pytest.fixture(autouse=True)
def no_runners(monkeypatch: pytest.MonkeyPatch) -> None:
    """Turns are queued and never run."""
    monkeypatch.setattr(launcher, "launch", lambda store, run: None)
    monkeypatch.setattr("agentd.store.Store.reconcile", lambda self: None)


def chat(orch: Orchestrator, project: str, title: str = TITLE) -> Agent:
    return orch.agent(orch.start_chat(project, title, provider="fake")["chat"]["id"])


def worker(orch: Orchestrator, lead: Agent, name: str = "Home strip", **options: object) -> Agent:
    return orch.create_agent(lead.project or "", name=name, parent_id=lead.id, **options)


def own(orch: Orchestrator, lead: Agent, name: str = "Home strip") -> Agent:
    return worker(orch, lead, name, worktree=True)


def repo_of(orch: Orchestrator, project: str) -> str:
    return orch.project(project).path


@pytest.mark.parametrize(
    ("text", "name"),
    [
        (TITLE, CHAT),
        ("Fix the login", "fix-login"),
        ("Don't show Café prices", "dont-show-cafe-prices"),
        ("One two three four five six seven", "one-two-three-four-five"),
        ("Of the", "of-the"),  # nothing but joining words
        ("x" * 80, "x" * 40),
        ("Rename internationalization configuration everywhere", "rename-internationalization"),
        ("../..; rm -rf ~", "rm-rf"),
        ("日本語", ""),
    ],
)
def test_a_name_is_the_first_words_that_say_something(text: str, name: str) -> None:
    assert branch_names.words(text) == name


def test_the_chats_branch_and_its_agents_say_what_they_are(
    orch: Orchestrator, project: str
) -> None:
    lead = chat(orch, project)

    first = worker(orch, lead, "Odds paths")
    second = own(orch, lead)

    assert first.branch == f"orch/{CHAT}"
    assert first.cwd == str(config.worktrees_dir(project) / CHAT)
    assert second.branch == f"orch/{CHAT}--home-strip"
    assert Path(second.cwd).name == f"{CHAT}--home-strip"
    for agent in (first, second):  # git holds both at once
        git.add_worktree(repo_of(orch, project), agent.cwd, agent.branch or "", "main")
        assert git.current_branch(agent.cwd) == agent.branch


def test_a_title_no_branch_can_have_is_a_chat(orch: Orchestrator, project: str) -> None:
    lead = chat(orch, project, "日本語")
    assert worker(orch, lead).branch == "orch/chat"
    assert own(orch, lead, "日本").branch == "orch/chat--agent"


def test_a_taken_name_gets_a_number(orch: Orchestrator, project: str) -> None:
    leads = [chat(orch, project) for _ in range(3)]
    assert [worker(orch, lead).branch for lead in leads] == [
        f"orch/{CHAT}",
        f"orch/{CHAT}-2",
        f"orch/{CHAT}-3",
    ]
    assert own(orch, leads[1]).branch == f"orch/{CHAT}-2--home-strip"
    assert own(orch, leads[1]).branch == f"orch/{CHAT}-2--home-strip-2"


@pytest.mark.parametrize(
    "ref",
    [
        f"refs/heads/orch/{CHAT}",
        f"refs/heads/orch/{CHAT.capitalize()}",  # the same file on some disks
        f"refs/heads/orch/{CHAT}/old",  # git refuses a branch where it has a folder
        f"refs/heads/orch/{CHAT}--home-strip",  # of a chat deleted since
        f"refs/remotes/origin/orch/{CHAT}",
    ],
)
def test_a_branch_in_the_repository_is_never_taken_over(
    orch: Orchestrator, project: str, ref: str
) -> None:
    git.git(repo_of(orch, project), "update-ref", ref, "HEAD")
    assert worker(orch, chat(orch, project)).branch == f"orch/{CHAT}-2"


def test_a_folder_left_behind_is_not_used(orch: Orchestrator, project: str) -> None:
    (config.worktrees_dir(project) / CHAT).mkdir(parents=True)
    assert worker(orch, chat(orch, project)).branch == f"orch/{CHAT}-2"


def test_agents_started_at_once_get_names_of_their_own(orch: Orchestrator, project: str) -> None:
    lead = chat(orch, project)
    with ThreadPoolExecutor(4) as pool:
        made = list(pool.map(lambda _: own(orch, lead), range(4)))
    below = f"orch/{CHAT}--home-strip"
    assert {agent.branch for agent in made} == {
        f"orch/{CHAT}", below, f"{below}-2", f"{below}-3",
    }  # fmt: skip


def test_a_branch_from_before_keeps_its_name(orch: Orchestrator, project: str) -> None:
    lead = chat(orch, project)
    old = "worker-5a90"
    orch.store.add_agent(
        replace(
            lead,
            id=old,
            parent_id=lead.id,
            role="worker",
            title=None,
            branch=f"orch/{old}",
            cwd=str(config.worktrees_dir(project) / old),
        )
    )
    orch.store.set_title(lead.id, "Something else")

    assert worker(orch, lead).cwd == orch.agent(old).cwd  # the chat's worktree
    assert orch.agent(old).branch == f"orch/{old}"
    assert own(orch, lead).branch == f"orch/{old}--home-strip"


def test_steps_side_by_side_share_the_chats_name(orch: Orchestrator, project: str) -> None:
    """The first one's worktree is the chat's once they are joined (core/step_parallel.py)."""
    lead = chat(orch, project)
    names = branch_names.Names(orch.store, orch.project(project), lead)
    assert [names.of_agent(lead, step) for step in ("api", "web")] == [CHAT, f"{CHAT}--web"]


def test_the_chats_own_branch_may_come_after_one_below_it(orch: Orchestrator, project: str) -> None:
    lead = chat(orch, project)
    first = own(orch, lead)
    with orch.store.connection() as conn:
        name = f"{CHAT}--home-strip"
        conn.execute(
            "UPDATE agents SET branch = ?, cwd = ?, role = 'lead' WHERE id = ?",
            (f"orch/{name}", str(config.worktrees_dir(project) / name), first.id),
        )  # a lead inside the chat, whose tree is its own task's
    assert own(orch, lead).branch == f"orch/{CHAT}"


def test_a_new_title_leaves_the_branches_as_they_are(orch: Orchestrator, project: str) -> None:
    lead = chat(orch, project)
    first = worker(orch, lead)
    orch.store.set_title(lead.id, "Something else")
    assert orch.agent(first.id).branch == f"orch/{CHAT}"
    assert own(orch, lead).branch == f"orch/{CHAT}--home-strip"


def test_an_agent_outside_a_chat_is_named_by_its_id(orch: Orchestrator, project: str) -> None:
    agent = orch.create_agent(project, name="Fix login")
    assert agent.branch == f"orch/{agent.id}" and Path(agent.cwd).name == agent.id


# -- a folder of several repositories, whose branches are made before the title is there -------

FIRST_LINE = "So i have like multiple odds sources"
MADE_AS = "orch/i-have-like-multiple-odds"


def entitled(orch: Orchestrator, lead: Agent, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(chat_titles, "ask", lambda *_: TITLE)
    assert chat_titles.write(orch.store, lead.id)


def make(orch: Orchestrator, agent: Agent) -> str:
    return folders.make_copy(orch.store, agent, orch.project("my-app"))[0]


def branches(orch: Orchestrator, agent: Agent) -> set[str]:
    """The branch of each repository, as recorded and as checked out."""
    trees = repo_trees.read(orch.store, agent)
    assert len(trees) == 2
    assert [git.current_branch(tree.path) for tree in trees] == [tree.branch for tree in trees]
    return {tree.branch for tree in trees}


def notes(orch: Orchestrator, lead: Agent) -> list[str]:
    return [entry.text for entry in record.entries(orch.store, lead.id)[0]]


def test_the_branches_are_renamed_when_the_title_arrives(
    orch: Orchestrator,
    folder: Path,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    lead = chat(orch, "my-app", FIRST_LINE)
    make(orch, lead)
    assert branches(orch, lead) == {MADE_AS}
    below = own(orch, lead)
    make(orch, below)

    entitled(orch, lead, monkeypatch)

    assert branches(orch, lead) == {f"orch/{CHAT}"}
    assert not git.branch_exists(folder / "backend", MADE_AS)
    assert orch.agent(lead.id).cwd == lead.cwd  # a turn runs in it
    assert notes(orch, lead)[-1] == f"The chat's branch is now `orch/{CHAT}`, after its title."
    assert {tree.base_ref for tree in repo_trees.read(orch.store, below)} == {f"orch/{CHAT}"}
    assert Path(own(orch, lead, "Odds paths").cwd).name == f"{CHAT}--odds-paths"


def test_a_renamed_branch_comes_back_with_its_work(
    orch: Orchestrator,
    folder: Path,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    lead = chat(orch, "my-app", FIRST_LINE)
    make(orch, lead)
    entitled(orch, lead, monkeypatch)
    head = commit(Path(lead.cwd) / "frontend", "page.txt")

    worktrees.remove(orch.store, orch.project("my-app"), lead)
    assert not Path(lead.cwd).exists()
    worktrees.bring_back(orch.store, lead)

    assert branches(orch, lead) == {f"orch/{CHAT}"}
    assert git.git(Path(lead.cwd) / "frontend", "rev-parse", "HEAD") == head


def test_a_title_there_first_names_the_branches(
    orch: Orchestrator,
    folder: Path,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    lead = chat(orch, "my-app", FIRST_LINE)
    entitled(orch, lead, monkeypatch)
    assert f"`orch/{CHAT}`" in make(orch, lead)
    assert branches(orch, lead) == {f"orch/{CHAT}"}


def test_a_branch_with_work_on_it_keeps_its_name(
    orch: Orchestrator,
    folder: Path,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    lead = chat(orch, "my-app", FIRST_LINE)
    make(orch, lead)
    commit(Path(lead.cwd) / "frontend", "page.txt")
    entitled(orch, lead, monkeypatch)
    assert branches(orch, lead) == {MADE_AS}


def test_a_rename_that_fails_leaves_every_repository_as_it_was(
    orch: Orchestrator,
    folder: Path,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    lead = chat(orch, "my-app", FIRST_LINE)
    make(orch, lead)
    real = git.git

    def refuses(repo: Path, *args: str, **options: object) -> str:
        if args[:2] == ("branch", "-m") and Path(repo).name == "frontend" and CHAT in args[-1]:
            raise git.GitError("no room")
        return real(repo, *args, **options)

    monkeypatch.setattr(git, "git", refuses)
    entitled(orch, lead, monkeypatch)
    assert branches(orch, lead) == {MADE_AS}
    assert orch.agent(lead.id).title == TITLE
