"""Memory as the owner sees it: the facade (core/memories.py) and the dashboard's routes
(web/memory_api.py), and the `memory` command."""

from __future__ import annotations

import datetime as dt
import re
from pathlib import Path

import pytest
from starlette.testclient import TestClient
from typer.testing import CliRunner, Result

from agentd import cli, memory
from agentd.core import memories
from agentd.memory import Scope
from agentd.models import Agent
from agentd.service import Orchestrator, OrchestratorError
from agentd.web.app import app

OLD_AGE = dt.timedelta(days=120)  # past the staleness limit, counted from the day the test runs
ORIGIN = {"origin": "http://localhost"}  # the page's own POSTs carry it (app.LocalOnly)


def write(scope: Scope, repo: Path | None, **fields: object) -> memory.Entry:
    values: dict[str, object] = {
        "topic": "typography",
        "title": "Fonts are Inter",
        "body": "Use Inter for every font.",
        "type": "preference",
        "source": "all fonts should be like this",
        "origin": "owner",
    }
    values.update(fields)
    return memory.write(scope, repo, **values)  # type: ignore[arg-type]


@pytest.fixture
def entries(repo: Path) -> None:
    write(Scope.USER, None)
    write(Scope.PROJECT, repo, body="Use Geist for every font.")
    write(Scope.PROJECT, repo, title="Spacing", body="Use an 8 px grid.", type="decision")
    write(
        Scope.PRIVATE,
        repo,
        title="Old note",
        body="Ask before deploys.",
        today=dt.date.today() - OLD_AGE,
    )


@pytest.fixture
def client() -> TestClient:
    return TestClient(app, base_url="http://localhost")


def keys(rows: list[dict]) -> list[tuple[str, str]]:
    return [(row["scope"], row["id"]) for row in rows]


# The facade


@pytest.mark.usefixtures("entries")
def test_list_every_location_with_flags(orch: Orchestrator, project: str) -> None:
    rows = orch.memory_list(project)
    assert keys(rows) == [
        ("user", "fonts-are-inter"),
        ("project", "fonts-are-inter"),
        ("project", "spacing"),
        ("private", "old-note"),
    ]
    flags = {(row["scope"], row["id"]): row["flags"] for row in rows}
    assert flags[("user", "fonts-are-inter")] == ["conflict"]
    assert flags[("project", "fonts-are-inter")] == ["conflict"]
    assert flags[("private", "old-note")] == ["stale"]
    assert flags[("project", "spacing")] == []
    assert rows[2]["type"] == "decision" and rows[2]["active"] is True


@pytest.mark.usefixtures("entries")
def test_list_without_a_project_is_user_memory(orch: Orchestrator) -> None:
    assert keys(orch.memory_list()) == [("user", "fonts-are-inter")]
    # alone, the user entry has nothing to conflict with
    assert orch.memory_list()[0]["flags"] == []
    with pytest.raises(OrchestratorError, match="needs a project"):
        orch.memory_list(scope="project")


@pytest.mark.usefixtures("entries")
def test_filters_and_search(orch: Orchestrator, project: str) -> None:
    assert keys(orch.memory_list(project, scope="project")) == [
        ("project", "fonts-are-inter"),
        ("project", "spacing"),
    ]
    assert keys(orch.memory_list(project, type="decision")) == [("project", "spacing")]
    assert keys(orch.memory_list(project, query="GEIST")) == [("project", "fonts-are-inter")]
    assert keys(orch.memory_list(project, query="like this")) == [  # the source
        ("user", "fonts-are-inter"),
        ("project", "fonts-are-inter"),
        ("project", "spacing"),
        ("private", "old-note"),
    ]
    with pytest.raises(OrchestratorError, match="scope"):
        orch.memory_list(project, scope="team")
    with pytest.raises(OrchestratorError, match="type"):
        orch.memory_list(project, type="rumour")


def test_all_shows_superseded_entries(orch: Orchestrator, project: str, repo: Path) -> None:
    old = write(Scope.PROJECT, repo)
    write(Scope.PROJECT, repo, title="Fonts are Geist", body="Use Geist.", replaces=old.id)
    assert keys(orch.memory_list(project)) == [("project", "fonts-are-geist")]
    rows = orch.memory_list(project, all=True)
    assert [(row["id"], row["active"], row["status"]) for row in rows] == [
        ("fonts-are-inter", False, "superseded"),
        ("fonts-are-geist", True, "active"),
    ]


@pytest.mark.usefixtures("entries")
def test_edit_validate_and_remove(orch: Orchestrator, project: str, repo: Path) -> None:
    edited = orch.memory_edit(
        project, "project", "fonts-are-inter", {"body": "Use Inter for every font."}
    )
    assert edited["body"] == "Use Inter for every font." and edited["flags"] == []
    until = (dt.date.today() + dt.timedelta(days=30)).isoformat()
    edited = orch.memory_edit(project, "project", "spacing", {"expires": until, "paths": "web/**"})
    assert (edited["expires"], edited["paths"]) == (until, "web/**")
    cleared = orch.memory_edit(project, "project", "spacing", {"expires": "", "paths": ""})
    assert (cleared["expires"], cleared["paths"]) == (None, None)

    checked = orch.memory_validate(project, "private", "old-note")
    assert checked["last_validated"] == dt.date.today().isoformat() and checked["flags"] == []

    gone = orch.memory_remove(project, "user", "fonts-are-inter")
    assert gone["id"] == "fonts-are-inter"
    assert memory.read(Scope.USER, None) == []


@pytest.mark.usefixtures("entries")
@pytest.mark.parametrize(
    ("scope", "entry_id", "changes", "match"),
    [
        ("project", "nope", {"body": "x"}, "no entry"),
        ("team", "spacing", {"body": "x"}, "scope"),
        ("project", "spacing", {"expires": "soon"}, "date"),
        ("project", "spacing", {"body": "password=hunter2hunter2"}, "secret"),
        ("project", "spacing", {"origin": "me"}, "cannot change"),
    ],
)
def test_edit_refusals_are_orchestrator_errors(
    orch: Orchestrator, project: str, scope: str, entry_id: str, changes: dict, match: str
) -> None:
    with pytest.raises(OrchestratorError, match=match):
        orch.memory_edit(project, scope, entry_id, changes)


def test_unknown_project(orch: Orchestrator) -> None:
    with pytest.raises(OrchestratorError):
        orch.memory_list("nope")


# The routes


@pytest.mark.usefixtures("entries")
def test_route_list(client: TestClient, project: str) -> None:
    response = client.get("/api/memory", params={"project": project, "type": "decision"})
    assert response.status_code == 200
    assert keys(response.json()["entries"]) == [("project", "spacing")]
    everything = client.get("/api/memory", params={"project": project, "all": "1", "q": "inter"})
    assert len(everything.json()["entries"]) == 2
    assert keys(client.get("/api/memory").json()["entries"]) == [("user", "fonts-are-inter")]


@pytest.mark.usefixtures("entries")
def test_route_writes(client: TestClient, project: str) -> None:
    named = {"project": project, "scope": "project", "id": "spacing"}
    edited = client.post(
        "/api/memory/edit", json={**named, "changes": {"title": "Grid"}}, headers=ORIGIN
    )
    assert edited.status_code == 200 and edited.json()["entry"]["title"] == "Grid"
    checked = client.post("/api/memory/validate", json=named, headers=ORIGIN)
    assert checked.json()["entry"]["last_validated"] == dt.date.today().isoformat()
    gone = client.post("/api/memory/delete", json=named, headers=ORIGIN)
    assert gone.status_code == 200 and gone.json()["entry"]["id"] == "spacing"
    left = client.get("/api/memory", params={"project": project, "scope": "project"})
    assert keys(left.json()["entries"]) == [("project", "fonts-are-inter")]


NOTE = {"title": "Deploy on Mondays", "body": "Never on a Friday.", "type": "preference"}


@pytest.mark.usefixtures("entries")
def test_route_add(client: TestClient, project: str, repo: Path) -> None:
    named = {"project": project, "scope": "project"}
    added = client.post("/api/memory/add", json={**named, "entry": NOTE}, headers=ORIGIN)
    assert added.status_code == 200
    entry = added.json()["entry"]
    assert (entry["scope"], entry["id"]) == ("project", "deploy-on-mondays")
    assert (entry["file"], entry["origin"]) == ("notes.md", "owner, added by hand")
    assert entry["source"] == NOTE["body"] and not entry["learned"]
    # The same title again takes its place, never a second answer beside it.
    changed = {**NOTE, "body": "Never on a Thursday."}
    client.post("/api/memory/add", json={**named, "entry": changed}, headers=ORIGIN)
    live = [e.body for e in memory.active(Scope.PROJECT, repo) if e.title == NOTE["title"]]
    assert live == [changed["body"]]
    # What an entry there says already stays that entry, under its own title and type.
    again = {**changed, "title": "Another title", "type": "fact"}
    kept = client.post("/api/memory/add", json={**named, "entry": again}, headers=ORIGIN)
    held = kept.json()["entry"]
    assert (held["title"], held["type"]) == (NOTE["title"], NOTE["type"])


def test_route_add_for_every_project(client: TestClient) -> None:
    response = client.post("/api/memory/add", json={"scope": "user", "entry": NOTE}, headers=ORIGIN)
    assert response.status_code == 200
    assert [e.title for e in memory.read(Scope.USER, None)] == [NOTE["title"]]


@pytest.mark.parametrize(
    ("body", "why"),
    [
        ({"scope": "project"}, "required"),
        ({"scope": "learned", "entry": NOTE}, "corrections"),
        ({"scope": "nowhere", "entry": NOTE}, "scope"),
        ({"scope": "project", "entry": {**NOTE, "title": " "}}, "needs a title"),
        ({"scope": "project", "entry": {**NOTE, "body": ""}}, "needs a text"),
        ({"scope": "project", "entry": {**NOTE, "body": None}}, "must be text"),
        ({"scope": "project", "entry": {**NOTE, "type": "x"}}, "type"),
        ({"scope": "project", "entry": {**NOTE, "origin": "agent"}}, "unknown fields"),
        ({"scope": "project", "entry": {**NOTE, "body": "password: hunter2hunter2"}}, "secret"),
    ],
)
def test_route_add_refusals(
    client: TestClient, project: str, repo: Path, body: dict, why: str
) -> None:
    response = client.post("/api/memory/add", json={"project": project, **body}, headers=ORIGIN)
    assert response.status_code == 400 and why in response.json()["error"]
    assert memory.read(Scope.PROJECT, repo) == []


@pytest.mark.usefixtures("entries")
def test_route_edit_global(client: TestClient, project: str) -> None:
    named = {"project": project, "scope": "user", "id": "fonts-are-inter"}
    for value in (True, False):
        response = client.post(
            "/api/memory/edit", json={**named, "changes": {"global": value}}, headers=ORIGIN
        )
        assert response.status_code == 200 and response.json()["entry"]["global"] is value
        assert memory.read(Scope.USER, None)[0].is_global is value
    for scope, value in (("user", "true"), ("project", True)):
        refused = client.post(
            "/api/memory/edit",
            json={**named, "scope": scope, "changes": {"global": value}},
            headers=ORIGIN,
        )
        assert refused.status_code == 400 and "global" in refused.json()["error"]


@pytest.mark.usefixtures("entries")
@pytest.mark.parametrize(
    ("path", "body"),
    [
        ("/api/memory/edit", {"scope": "project", "id": "spacing", "changes": "x"}),
        ("/api/memory/edit", {"scope": "project", "id": "spacing", "changes": {"type": "x"}}),
        ("/api/memory/validate", {"scope": "project"}),
        ("/api/memory/delete", {"scope": "user", "id": "nope"}),
    ],
)
def test_route_refusals_are_400(client: TestClient, project: str, path: str, body: dict) -> None:
    response = client.post(path, json={"project": project, **body}, headers=ORIGIN)
    assert response.status_code == 400 and set(response.json()) == {"error"}


@pytest.mark.usefixtures("entries")
@pytest.mark.parametrize(
    "changes",
    [{"body": None}, {"title": None}, {"body": 42}, {"type": None}, {"paths": ["a/**"]},
     {"expires": 20270301}],
)  # fmt: skip
def test_route_edit_takes_only_text(
    client: TestClient, project: str, repo: Path, changes: dict
) -> None:
    """JSON values that are not text are refused, never stored as their repr ("None")."""
    named = {"project": project, "scope": "project", "id": "spacing"}
    topic = memory.root(Scope.PROJECT, repo) / "typography.md"
    before = topic.read_text()
    response = client.post("/api/memory/edit", json={**named, "changes": changes}, headers=ORIGIN)
    assert response.status_code == 400 and "must be" in response.json()["error"]
    assert topic.read_text() == before


@pytest.mark.usefixtures("entries")
@pytest.mark.parametrize(
    "headers",
    [{"origin": "http://evil.example"}, {"sec-fetch-site": "cross-site"}],
)
def test_other_sites_are_refused(client: TestClient, headers: dict[str, str]) -> None:
    assert client.get("/api/memory", headers=headers).status_code == 403
    named = {"scope": "user", "id": "fonts-are-inter"}
    assert client.post("/api/memory/delete", json=named, headers=headers).status_code == 403
    assert memory.read(Scope.USER, None) != []


# The command


def run(*args: str, input: str | None = None) -> Result:
    return CliRunner().invoke(cli.app, ["memory", *args], input=input)


@pytest.mark.usefixtures("entries")
def test_cli_lists_by_scope_with_marks(project: str) -> None:
    listed = run("-p", project)
    assert listed.exit_code == 0, listed.output
    lines = listed.output.splitlines()
    assert lines[0] == "user memory"
    assert "  fonts-are-inter  preference: Fonts are Inter  [conflict]" in lines
    assert "  old-note  preference: Old note  [stale]" in lines
    assert "  spacing  decision: Spacing" in lines
    assert run().output.splitlines() == [
        "user memory",
        "  fonts-are-inter  preference: Fonts are Inter",
    ]
    decisions = run("-p", project, "--type", "decision")
    assert decisions.output.splitlines() == ["project memory", "  spacing  decision: Spacing"]


@pytest.mark.usefixtures("entries")
def test_cli_search_and_show(project: str) -> None:
    found = run("search", "grid", "-p", project)
    assert found.output.splitlines() == ["project memory", "  spacing  decision: Spacing"]
    assert "no memory entries match" in run("search", "nothing like it", "-p", project).output
    ambiguous = run("show", "fonts-are-inter", "-p", project)
    assert ambiguous.exit_code != 0 and "--scope" in ambiguous.output
    shown = run("show", "fonts-are-inter", "-p", project, "-s", "project")
    assert shown.exit_code == 0, shown.output
    assert "  source: all fonts should be like this" in shown.output
    assert "  status: active  [conflict]" in shown.output
    assert "  | Use Geist for every font." in shown.output


@pytest.mark.usefixtures("entries")
def test_cli_edit_validate_rm(project: str) -> None:
    edited = run(
        "edit", "spacing", "-s", "project", "-p", project, "--title", "Grid", "--paths", "web/**"
    )
    assert edited.exit_code == 0, edited.output
    assert "  spacing  decision: Grid" in edited.output
    assert (
        run("edit", "spacing", "-s", "project", "-p", project).exit_code != 0
    )  # nothing to change
    refused = run("edit", "spacing", "-s", "project", "-p", project, "--expires", "soon")
    assert refused.exit_code != 0 and "date" in refused.output
    validated = run("validate", "old-note", "-s", "private", "-p", project)
    assert f"old-note validated {dt.date.today().isoformat()}" in validated.output
    kept = run("rm", "spacing", "-s", "project", "-p", project, input="n\n")
    assert kept.exit_code == 1 and len(memory.read(Scope.PROJECT, Path(project_repo(project)))) == 2
    gone = run("rm", "spacing", "-s", "project", "-p", project, "--yes")
    assert gone.exit_code == 0 and "spacing deleted from project memory" in gone.output
    assert run("rm", "spacing", "-s", "project", "-p", project, "--yes").exit_code != 0


@pytest.mark.usefixtures("entries")
def test_cli_edit_global(project: str) -> None:
    marked = run("edit", "fonts-are-inter", "-s", "user", "--global")
    assert marked.exit_code == 0, marked.output
    assert "  fonts-are-inter  preference: Fonts are Inter  [global]" in marked.output
    assert memory.read(Scope.USER, None)[0].is_global
    listed = run("-p", project, "-s", "user").output
    assert "  fonts-are-inter  preference: Fonts are Inter  [global]  [conflict]" in listed
    shown = run("show", "fonts-are-inter", "-s", "user").output
    assert "  status: active  [global]" in shown
    unmarked = run("edit", "fonts-are-inter", "-s", "user", "--no-global")
    assert unmarked.exit_code == 0 and "[global]" not in unmarked.output
    assert not memory.read(Scope.USER, None)[0].is_global
    refused = run("edit", "spacing", "-s", "project", "-p", project, "--global")
    assert refused.exit_code != 0 and "only user entries" in refused.output


def project_repo(name: str) -> str:
    return Orchestrator().project(name).path


# The page

STATIC = Path(__file__).resolve().parent.parent / "src" / "agentd" / "web" / "static"


def test_memory_js_exports_only_the_dialog() -> None:
    """One IIFE: no top-level name of its own clashes with app.js (a classic script shares
    the page's global scope)."""
    source = (STATIC / "memory.js").read_text()
    assert re.findall(r"^(?:const|let|var|function|class)\s", source, re.MULTILINE) == []
    assert "window.MemoryDialog = { open, setup };" in source


def test_app_js_works_without_memory_js() -> None:
    """A page whose memory.js failed to load keeps working: app.js names MemoryDialog only
    behind optional chaining."""
    source = (STATIC / "app.js").read_text()
    uses = [line for line in source.splitlines() if "MemoryDialog" in line]
    assert len(uses) == 2 and all("MemoryDialog?." in line for line in uses)


def test_the_page_has_the_memory_dialogs(client: TestClient) -> None:
    page = client.get("/").text
    assert 'id="memoryDialog"' in page and 'id="memoryEntryDialog"' in page
    assert '<input type="checkbox" name="global">' in page


# What the service knows of an entry, and moving one


def test_a_learned_entry_names_the_chats_its_corrections_were_said_in(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    for agent_id, title in (("fix-login-3f2a", "Fix the login"), ("add-dark-1b2c", "Dark mode")):
        orch.store.add_agent(
            Agent(id=agent_id, project=project, name="lead", role="lead", provider="claude",
                  cwd="/w", title=title)
        )  # fmt: skip
    with orch.store.transaction() as conn:
        for words, chat in (("no, use pnpm", "fix-login-3f2a"), ("pnpm please", "gone-9z9z")):
            conn.execute(
                "INSERT INTO corrections (project, chat_id, agent_id, entry_id, ts, words, rule,"
                " terms, action_id, action) VALUES (?, ?, ?, 1, '2026-12-20T10:00:00+00:00', ?, ?,"
                " '[]', 0, '')",
                (project, chat, chat, words, words),
            )
    write(Scope.LEARNED, repo, title="Use pnpm", body="Use pnpm.", type="feedback",
          source="no, use pnpm\npnpm please", origin="owner, corrected 2 times")  # fmt: skip
    write(Scope.PROJECT, repo, title="Dark is default", body="Dark first.", type="decision",
          origin="owner, decision #3, proposed by add-dark-1b2c")  # fmt: skip
    rows = {row["id"]: row for row in orch.memory_list(project, told=True)}
    learned = rows["use-pnpm"]
    assert [(each["words"], each["chat"]) for each in learned["evidence"]] == [
        ("no, use pnpm", "Fix the login"), ("pnpm please", None),
    ]  # fmt: skip
    assert (learned["corrected"], learned["chats"]) == (2, ["Fix the login"])
    decided = rows["dark-is-default"]
    assert (decided["evidence"], decided["corrected"]) == ([], None)
    assert decided["chats"] == ["Dark mode"]


def test_an_entry_says_how_many_agents_were_given_it(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    entry = write(Scope.PROJECT, repo)
    other = write(Scope.PROJECT, repo, title="Spacing", body="An 8 px grid.")
    for agent_id in ("fix-login-3f2a", "add-dark-1b2c"):
        orch.store.add_agent(
            Agent(
                id=agent_id, project=project, name="lead", role="lead", provider="claude", cwd="/w"
            )
        )
        for _ in range(2):  # two turns of an agent count once
            memories.record_received(orch.store, orch.store.add_run(agent_id, "x").id, [entry])
    for broken in ("not json", "3", '{"scope": "project"}', '["x"]'):  # never seen, never fatal
        run = orch.store.add_run("add-dark-1b2c", "x")
        with orch.store.connection() as conn:
            conn.execute("UPDATE run_meta SET memory = ? WHERE run_id = ?", (broken, run.id))
    rows = {row["id"]: row["given"] for row in orch.memory_list(project, told=True)}
    assert rows == {entry.id: 2, other.id: 0}


def test_an_entry_moves_between_a_project_and_all_of_them(
    orch: Orchestrator, project: str, repo: Path, client: TestClient
) -> None:
    write(Scope.LEARNED, repo, title="Use pnpm", body="Use pnpm.", type="convention",
          origin="owner, corrected 2 times")  # fmt: skip
    named = {"project": project, "scope": "learned", "id": "use-pnpm"}
    moved = client.post("/api/memory/move", json={**named, "to": "user"}, headers=ORIGIN).json()
    assert (moved["entry"]["scope"], moved["entry"]["type"]) == ("user", "convention")
    assert keys(orch.memory_list(project)) == [("user", "use-pnpm")]
    # Kept from corrections, it goes back to learned memory.
    back = orch.memory_move(project, "user", "use-pnpm", "project")
    assert back["scope"] == "learned" and back["origin"] == "owner, corrected 2 times"
    assert keys(orch.memory_list(project)) == [("learned", "use-pnpm")]


def test_a_move_is_refused_where_two_entries_would_say_it(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    write(Scope.USER, None)
    write(Scope.PROJECT, repo, body="Use Geist for every font.")
    before = keys(orch.memory_list(project))
    with pytest.raises(OrchestratorError, match="an entry with this title"):
        orch.memory_move(project, "project", "fonts-are-inter", "user")
    with pytest.raises(OrchestratorError, match="already"):
        orch.memory_move(project, "project", "fonts-are-inter", "project")
    with pytest.raises(OrchestratorError, match="corrections only"):
        orch.memory_move(project, "project", "fonts-are-inter", "learned")
    assert keys(orch.memory_list(project)) == before


def test_a_private_entry_is_never_moved_out(orch: Orchestrator, project: str, repo: Path) -> None:
    write(Scope.PRIVATE, repo, title="Salary", body="Never mention it.")
    for to in ("project", "user"):
        with pytest.raises(OrchestratorError, match="stays private"):
            orch.memory_move(project, "private", "salary", to)
    assert keys(orch.memory_list(project)) == [("private", "salary")]


def test_a_move_that_fails_half_way_leaves_the_entry_where_it_was(
    orch: Orchestrator, project: str, repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    write(Scope.PROJECT, repo)
    real = memory.remove

    def fails(scope: Scope, *args: object) -> memory.Entry:
        if scope is Scope.PROJECT:
            raise OSError("disk is full")
        return real(scope, *args)  # type: ignore[arg-type]

    monkeypatch.setattr(memory, "remove", fails)
    with pytest.raises(OrchestratorError, match="could not be moved: disk is full"):
        orch.memory_move(project, "project", "fonts-are-inter", "user")
    assert keys(orch.memory_list(project)) == [("project", "fonts-are-inter")]


def test_a_move_takes_a_free_id_beside_a_superseded_entry(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    old = write(Scope.USER, None)
    write(Scope.USER, None, title="Type", body="Use Geist.", replaces=old.id)
    write(Scope.PROJECT, repo, body="Use Inter, always.")
    assert orch.memory_move(project, "project", "fonts-are-inter", "user")["id"] == (
        "fonts-are-inter-2"
    )
    with pytest.raises(OrchestratorError, match="only an active entry"):
        orch.memory_move(project, "user", old.id, "project")
