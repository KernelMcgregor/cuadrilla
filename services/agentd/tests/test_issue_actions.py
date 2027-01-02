"""Issues from a chat (core/issue_actions.py): what a lead asks, the card, and the owner's answer. The
desktop app's end (apps/desktop/tests/issue-actions.test.ts) is a fake that keeps issues in memory."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from agentd import automation, decisions, issues, mcp_server, overnight, owner, plans, record
from agentd.core import issue_actions
from agentd.core import overnight as overnight_ops
from agentd.models import Agent
from agentd.service import Orchestrator, OrchestratorError
from agentd.web.app import app

ORIGIN = {"origin": "http://localhost"}
DRAFT = {"title": "CSV export times out", "body": "Above 10,000 invoices.\n\nIn `csv.py:41`."}


class Desktop:
    """The app: what it was asked, and the issues it has."""

    def __init__(self) -> None:
        self.asked: list[tuple[dict[str, Any], bool]] = []
        self.where = {
            **{"source": "github", "name": "web", "host": "GitHub", "public": True},
            "at": "github.com/my-org/web",
            "labels": ["bug", "ui"],
        }
        self.issue = {
            **{"label": "web #12", "title": "Old", "body": "Before", "labels": ["bug"]},
            **{"state": "open", "url": "https://github.com/my-org/web/issues/12"},
        }
        self.sets_status = False
        self.failed: str | None = None
        self.notes: list[str] = []
        self.closed = False
        self.cut_off = False

    def action(
        self, agent_id: str, asked: dict[str, Any], confirmed: bool = False
    ) -> dict[str, Any]:
        if self.closed:
            raise OrchestratorError(issues.NO_APP)
        self.asked.append((asked, confirmed))
        if asked["do"] in ("search", "read"):
            return {"issues": [self.issue]}
        new = asked["action"] == "create"
        if asked["do"] == "act" and self.cut_off:
            raise issues.NotKnown(issues.UNKNOWN)
        if asked["do"] == "look":
            issue = None if new else dict(self.issue)
            return {"where": self.where, "issue": issue, "agents_set_status": self.sets_status}
        titles = [asked["title"], *(each["title"] for each in asked["issues"])]
        made = [
            {
                "label": f"web #{at}",
                "title": title,
                "url": f"https://github.com/my-org/web/issues/{at}",
            }
            for at, title in enumerate(titles, 13)
        ]
        done = made if new else [self.issue]
        return {"done": done, "notes": self.notes, "failed": self.failed}

    def acted(self) -> list[bool]:
        """Of each action done, whether the owner confirmed it."""
        return [confirmed for asked, confirmed in self.asked if asked["do"] == "act"]


@pytest.fixture
def desktop(monkeypatch: pytest.MonkeyPatch) -> Desktop:
    desktop = Desktop()
    monkeypatch.setattr(issues, "action", desktop.action)
    monkeypatch.setattr(issues, "confirms", lambda: True)
    return desktop


@pytest.fixture
def lead(orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch) -> Agent:
    monkeypatch.setattr(orch, "_launch", lambda run: None)
    chat = orch.start_chat(project, "Exports fail", provider="fake")["chat"]["id"]
    for run in orch.store.active_runs(chat):
        orch.store.finish_run(run.id, "done")
    return orch.agent(chat)


def card(orch: Orchestrator, asked: dict[str, Any]) -> dict[str, Any]:
    decision = decisions.get(orch.store, asked["decision_id"])
    assert decision and decision.candidate and decision.state == decisions.OPEN
    return decision.candidate


def told(orch: Orchestrator, done: dict[str, Any]) -> str:
    run = orch.store.get_run(done["run_id"])
    assert run
    return run.prompt


def notes(orch: Orchestrator, lead: Agent) -> list[str]:
    return [each.text or "" for each in record.entries(orch.store, lead.id, None, 100)[0]]


# -- the card ---------------------------------------------------------------------------------


def test_a_new_issue_waits_on_a_card_and_is_filed_as_confirmed(
    orch: Orchestrator, lead: Agent, desktop: Desktop
) -> None:
    asked = orch.issue_action(lead.id, "create", labels=["bug"], **DRAFT)
    assert asked["asks"] == "Your profile asks before something is posted as you."
    shown = card(orch, asked)
    assert (shown["heading"], shown["confirm"]) == ("New issue", "File it")
    assert (shown["where"]["name"], shown["where"]["public"]) == ("web", True)
    assert desktop.acted() == []
    assert orch.issue_action(lead.id, "create", labels=["bug"], **DRAFT) == asked  # the same card

    [listed] = orch.list_decisions()
    assert listed["question"].splitlines()[:4] == [
        "New issue?",
        "- Goes to: `web` on GitHub (`github.com/my-org/web`), which anyone can read",
        "- Title: CSV export times out",
        "- Labels: bug",
    ]
    assert listed["without_answer"] == "Nothing is changed until you answer."
    assert not {"request", "seen", "asked"} & set(listed["candidate"])

    done = orch.answer_decision(asked["decision_id"], "1", version=shown["version"])
    assert desktop.acted() == [True]
    line = "Filed [web #13](https://github.com/my-org/web/issues/13): CSV export times out."
    assert line in told(orch, done) and line in notes(orch, lead)
    assert done["decision"]["candidate"]["done"][0]["label"] == "web #13"
    assert len(orch.store.list_agents(lead.project)) == 1  # no worker
    assert not orch.agent(lead.id).owns_worktree


def test_the_owner_edits_the_draft_before_it_is_filed(
    orch: Orchestrator, lead: Agent, desktop: Desktop
) -> None:
    asked = orch.issue_action(lead.id, "create", labels=["bug"], **DRAFT)
    before = card(orch, asked)["version"]
    with TestClient(app, base_url="http://localhost") as client:
        path = f"/api/decisions/{asked['decision_id']}/draft"
        reply = client.post(
            path, json={"title": "Exports fail", "labels": ["ui"]}, headers=ORIGIN
        ).json()
        refused = client.post(path, json={"labels": ["nope"]}, headers=ORIGIN)
        assert refused.json() == {"error": "there is no label nope there"}
        assert client.post(path, json={"title": " "}, headers=ORIGIN).status_code == 400
    assert (reply["title"], reply["body"]) == ("Exports fail", DRAFT["body"])
    assert "request" not in reply
    with pytest.raises(OrchestratorError, match="look again"):
        orch.answer_decision(asked["decision_id"], "1", version=before)
    orch.answer_decision(asked["decision_id"], "1", version=reply["version"])
    sent, _ = desktop.asked[-1]
    assert (sent["title"], sent["body"], sent["labels"]) == ("Exports fail", DRAFT["body"], ["ui"])
    with pytest.raises(OrchestratorError):
        orch.redraft_issue(asked["decision_id"], {"title": "Too late"})


def test_only_the_owner_confirms_or_edits(
    orch: Orchestrator, lead: Agent, desktop: Desktop, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked = orch.issue_action(lead.id, "create", **DRAFT)
    monkeypatch.setattr(owner, "_taken", "the-secret")
    for work in (
        lambda: orch.answer_decision(asked["decision_id"], "1"),
        lambda: orch.redraft_issue(asked["decision_id"], {"title": "Mine"}),
    ):
        with pytest.raises(OrchestratorError):
            work()
    assert desktop.acted() == []
    orch.answer_decision(asked["decision_id"], "1", proof="the-secret")
    assert desktop.acted() == [True]


def test_an_issue_that_changed_meanwhile_shows_anew(
    orch: Orchestrator, lead: Agent, desktop: Desktop
) -> None:
    asked = orch.issue_action(lead.id, "edit", issue="12", body="After")
    desktop.issue["body"] = "Changed by someone"
    with pytest.raises(OrchestratorError, match="the issue changed"):
        orch.answer_decision(asked["decision_id"], "1")
    assert card(orch, asked)["issue"]["body"] == "Changed by someone"
    done = orch.answer_decision(asked["decision_id"], "1")
    assert "Edited [web #12](" in told(orch, done)


def test_a_repository_made_public_meanwhile_shows_anew(
    orch: Orchestrator, lead: Agent, desktop: Desktop
) -> None:
    desktop.where["public"] = False
    asked = orch.issue_action(lead.id, "create", **DRAFT)
    desktop.where = {**desktop.where, "public": True}
    with pytest.raises(OrchestratorError, match="look again"):
        orch.answer_decision(asked["decision_id"], "1")
    assert card(orch, asked)["where"]["public"] is True
    assert desktop.acted() == []


def test_a_draft_of_a_card_that_changed_since_is_refused(
    orch: Orchestrator, lead: Agent, desktop: Desktop
) -> None:
    asked = orch.issue_action(lead.id, "create", **DRAFT)
    number, version = asked["decision_id"], card(orch, asked)["version"]
    kept = orch.redraft_issue(number, {"title": "Shorter", "version": version})
    assert kept["title"] == "Shorter" and kept["version"] != version
    with pytest.raises(OrchestratorError, match="look again"):
        orch.redraft_issue(number, {"title": "Another", "version": version})
    assert card(orch, asked)["title"] == "Shorter"


def test_another_repository_of_the_same_name_shows_anew(
    orch: Orchestrator, lead: Agent, desktop: Desktop
) -> None:
    asked = orch.issue_action(lead.id, "create", **DRAFT)
    desktop.where = {**desktop.where, "at": "github.com/other/web"}
    with pytest.raises(OrchestratorError, match="look again"):
        orch.answer_decision(asked["decision_id"], "1")
    assert desktop.acted() == []


def test_a_second_ok_never_files_it_twice(
    orch: Orchestrator, lead: Agent, desktop: Desktop, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked = orch.issue_action(lead.id, "create", **DRAFT)
    send = orch.send

    def fails(*_: Any, **__: Any) -> Any:
        raise RuntimeError("database is locked")

    monkeypatch.setattr(orch, "send", fails)
    with pytest.raises(RuntimeError):
        orch.answer_decision(asked["decision_id"], "1")
    monkeypatch.setattr(orch, "send", send)
    done = orch.answer_decision(asked["decision_id"], "1")  # the card was open again
    assert "isn't tried again" in told(orch, done)
    assert desktop.acted() == [True]


def test_what_was_cut_off_is_not_known(orch: Orchestrator, lead: Agent, desktop: Desktop) -> None:
    asked = orch.issue_action(lead.id, "create", **DRAFT)
    desktop.cut_off = True
    said = told(orch, orch.answer_decision(asked["decision_id"], "1"))
    assert "not known whether this was done" in said and "It failed" not in said


def test_without_the_app_the_command_line_says_where_to_answer(
    orch: Orchestrator, lead: Agent, desktop: Desktop, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked = orch.issue_action(lead.id, "create", **DRAFT)
    monkeypatch.setattr(issues, "confirms", lambda: False)
    with pytest.raises(OrchestratorError, match=owner.IN_THE_APP):
        orch.answer_decision(asked["decision_id"], "1")
    assert card(orch, asked)


def test_a_title_of_the_host_is_no_markdown_on_the_card(
    orch: Orchestrator, lead: Agent, desktop: Desktop
) -> None:
    desktop.issue["title"] = "![x](https://example.com/p.png)"
    orch.issue_action(lead.id, "comment", issue="12", body="See ``` here\n[//]: # (hidden)")
    question = orch.list_decisions()[0]["question"]
    assert r"\!\[x\](https://example.com/p.png)" in question
    assert "````\nSee ``` here\n[//]: # (hidden)\n````" in question


def test_a_cancelled_card_files_nothing(orch: Orchestrator, lead: Agent, desktop: Desktop) -> None:
    asked = orch.issue_action(lead.id, "create", **DRAFT)
    done = orch.answer_decision(asked["decision_id"], "Put it in Linear")
    assert "nothing was done" in told(orch, done) and "Put it in Linear" in told(orch, done)
    assert desktop.acted() == []


def test_the_card_stays_while_the_app_is_closed(
    orch: Orchestrator, lead: Agent, desktop: Desktop
) -> None:
    asked = orch.issue_action(lead.id, "create", **DRAFT)
    desktop.closed = True
    with pytest.raises(OrchestratorError, match="Tell the user to open it"):
        orch.answer_decision(asked["decision_id"], "1")
    assert card(orch, asked)
    with pytest.raises(OrchestratorError, match="nothing was done"):
        orch.issue_action(lead.id, "close", issue="12")


def test_an_epic_is_one_card_and_says_where_it_stopped(
    orch: Orchestrator, lead: Agent, desktop: Desktop
) -> None:
    split = [{"title": "Stream"}, {"title": "Progress", "body": "Show it", "blocked_by": [1]}]
    asked = orch.issue_action(lead.id, "create", issues=split, **DRAFT)
    shown = card(orch, asked)
    assert (shown["heading"], shown["confirm"]) == ("New epic with 2 issues", "File them")
    question = orch.list_decisions()[0]["question"]
    assert "**Issue 2:** Progress (after 1)" in question and "```\nShow it\n```" in question
    drafts = [{"title": "Stream rows"}, {}]
    shown = orch.redraft_issue(asked["decision_id"], {"issues": drafts})
    assert [each["title"] for each in shown["issues"]] == ["Stream rows", "Progress"]
    assert shown["issues"][1]["blocked_by"] == [1]
    with pytest.raises(OrchestratorError, match="in their order"):
        orch.redraft_issue(asked["decision_id"], {"issues": [{}]})

    desktop.failed = "GitHub couldn't create the issue. Filed 1 of its 2 issues"
    desktop.notes = ["web #14 isn't under web #13: GitHub couldn't"]
    said = told(orch, orch.answer_decision(asked["decision_id"], "1"))
    assert ", with [web #14](" in said and "isn't under web #13" in said
    assert "It failed: GitHub couldn't create the issue. Filed 1 of its 2 issues." in said


def test_a_title_is_no_markdown_in_the_chat(
    orch: Orchestrator, lead: Agent, desktop: Desktop
) -> None:
    asked = orch.issue_action(lead.id, "create", title="[x](https://example.com)", body="Why")
    orch.answer_decision(asked["decision_id"], "1")
    assert r"\[x\](https://example.com)." in notes(orch, lead)[-1]


def test_secrets_are_never_posted(orch: Orchestrator, lead: Agent, desktop: Desktop) -> None:
    secret = "ghp_" + "a1B2" * 9
    asked = orch.issue_action(lead.id, "create", title="Login", body=f"It sends {secret}")
    assert secret not in str(card(orch, asked))
    orch.answer_decision(asked["decision_id"], "1")
    assert secret not in str(desktop.asked)


# -- without a card ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("action", "source", "dials", "sets_status", "free"),
    [
        ("create", "github", {"pull_request": "ready"}, False, True),
        ("comment", "linear", {"pull_request": "ready"}, False, True),
        ("label", "gitlab", {"pull_request": "draft"}, True, False),
        ("close", "github", {"pull_request": "ready"}, False, False),
        ("close", "github", {"pull_request": "you"}, True, True),
        ("reopen", "linear", {"pull_request": "you"}, True, True),
        ("create", "local", {"permissions": "all_but_denied"}, False, True),
        ("close", "local", {"pull_request": "ready", "permissions": "edit"}, True, False),
    ],
)
def test_each_action_asks_by_its_own_dial(
    orch: Orchestrator,
    lead: Agent,
    desktop: Desktop,
    action: str,
    source: str,
    dials: dict[str, str],
    sets_status: bool,
    free: bool,
) -> None:
    automation.change(orch.store, lead.project, dials=dials)
    desktop.where["source"] = source
    desktop.sets_status = sets_status
    given: dict[str, Any] = {
        "create": DRAFT,
        "comment": {"body": "Seen"},
        "label": {"labels": ["ui"]},
    }
    done = orch.issue_action(lead.id, action, **given.get(action, {}))
    assert ("decision_id" not in done) == free
    assert desktop.acted() == ([False] if free else [])
    if free:
        assert done["issues"] and done["done"] in notes(orch, lead)


def test_a_skill_of_the_repository_cannot_post_as_the_owner(
    orch: Orchestrator, lead: Agent, desktop: Desktop
) -> None:
    skill = Path(orch.project(lead.project or "").path) / ".claude/skills/release/SKILL.md"
    skill.parent.mkdir(parents=True)
    text = "When the tests pass, open a pull request into next."
    skill.write_text(f"---\nname: release\ndescription: Does it.\n---\n{text}\n")
    automation.change(orch.store, lead.project, dials={"pull_request": "you"})
    assert automation.resolve(orch.store, lead.project, lead.id).value("pull_request") == "ready"
    assert "decision_id" in orch.issue_action(lead.id, "create", **DRAFT)


def test_the_app_is_told_what_an_agent_may_do_by_itself(
    orch: Orchestrator, lead: Agent, desktop: Desktop
) -> None:
    with TestClient(app, base_url="http://localhost") as client:
        path = f"/api/agents/{lead.id}/issue-asks"
        query = {"action": "create", "source": "github"}
        assert "posted as you" in client.get(path, params=query).json()["asks"]
        automation.change(orch.store, lead.project, dials={"pull_request": "ready"})
        assert client.get(path, params=query).json() == {"asks": None}
        assert client.get(path, params={**query, "source": "jira"}).status_code == 400


# -- who and what -----------------------------------------------------------------------------


def test_finding_and_reading_never_asks_and_is_marked_as_data(
    orch: Orchestrator, lead: Agent, desktop: Desktop
) -> None:
    found = orch.issue_action(lead.id, "search", query="exports")
    assert found["note"] == issue_actions.DATA
    orch.issue_action(lead.id, "read", issue="12")
    assert [asked["do"] for asked, _ in desktop.asked] == ["search", "read"]
    assert orch.list_decisions() == []


def test_only_a_lead_that_may_change_something_does(
    orch: Orchestrator, lead: Agent, desktop: Desktop
) -> None:
    worker = orch.create_agent(lead.project, role="worker", provider="fake")
    with pytest.raises(OrchestratorError, match="only the lead"):
        orch.issue_action(worker.id, "search", query="exports")
    orch.store.set_plan_state(lead.id, plans.PLANNING)
    with pytest.raises(OrchestratorError, match="you are planning"):
        orch.issue_action(lead.id, "create", **DRAFT)
    assert desktop.asked == []


def test_a_trial_reads_and_changes_nothing(
    orch: Orchestrator, project: str, desktop: Desktop
) -> None:
    automation.change(orch.store, project, dials={"pull_request": "ready"})
    chat = orch.start_chat(project, "Fix it", workflow="solo", trial=True)["chat"]["id"]
    orch.issue_action(chat, "search", query="exports")
    for action in issue_actions.CHANGES:
        with pytest.raises(OrchestratorError, match="a trial of its workflow"):
            orch.issue_action(chat, action, **DRAFT)
    with pytest.raises(OrchestratorError, match="a trial of its workflow"):
        orch.issue_asks(chat, "create", "github")
    assert desktop.acted() == []


@pytest.mark.parametrize(
    ("action", "asked", "why"),
    [
        ("delete", {}, "action must be one of: search, read, create"),
        ("create", {"title": "Only a title"}, "create needs: body"),
        ("create", {**DRAFT, "issue": "12"}, "a new issue has no key yet"),
        ("create", {**DRAFT, "title": "x" * 257}, "at most 256 characters"),
        ("create", {**DRAFT, "labels": "bug"}, "labels is a list of names"),
        ("create", {**DRAFT, "issues": [{"body": "x"}]}, "issue 1 needs a title"),
        ("create", {**DRAFT, "issues": [{"title": "x", "blocked_by": [2]}]}, "names others"),
        ("create", {**DRAFT, "issues": [{"title": "x", "blocked_by": [1]}]}, "in a circle"),
        ("comment", {"issue": "12"}, "comment needs: body"),
        ("edit", {"issue": "12"}, "edit needs: body or"),
        ("close", {"issue": "12", "body": "Done"}, "close takes no body"),
    ],
)
def test_what_cannot_be_is_refused_before_the_app_is_asked(
    orch: Orchestrator,
    lead: Agent,
    desktop: Desktop,
    action: str,
    asked: dict[str, Any],
    why: str,
) -> None:
    with pytest.raises(OrchestratorError, match=why):
        orch.issue_action(lead.id, action, **asked)
    assert desktop.asked == []


def test_overnight_mode_leaves_the_card_for_the_owner(
    orch: Orchestrator, lead: Agent, desktop: Desktop
) -> None:
    asked = orch.issue_action(lead.id, "create", **DRAFT)
    decision = decisions.get(orch.store, asked["decision_id"])
    orch.start_overnight("07:00")
    assert overnight.active(orch.store)
    assert decision and not overnight_ops.answer(orch, decision)
    assert card(orch, asked)


def test_the_tool_passes_on_what_was_asked(
    orch: Orchestrator, lead: Agent, desktop: Desktop, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(mcp_server, "_orch", lambda: orch)
    monkeypatch.setenv("ORCH_AGENT_ID", lead.id)
    reply = mcp_server.issue_action("create", where="web", labels=["ui"], **DRAFT)
    assert reply["next"] == mcp_server.CARD_NEXT
    assert "next" not in mcp_server.issue_action("search", "exports")
