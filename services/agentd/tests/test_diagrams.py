"""The Diagrams capability (diagrams.py, core/diagrams.py): installing its pinned release and
removing it, the Node it needs, who gets it, and drawing. The release is a small zip of the test's
and Node a script, so nothing is downloaded and no real program runs."""

from __future__ import annotations

import hashlib
import json
import subprocess
import sys
import threading
import zipfile
from pathlib import Path

import pytest

from agentd import capabilities, config, diagrams, mcp_server, providers, skill_routing
from agentd.core import diagrams as diagram_ops
from agentd.errors import OrchestratorError
from agentd.runner import routed_skills
from agentd.service import Orchestrator

# What the real program answers: a receipt, or what is wrong with the description.
NODE = """\
#!{python}
import json, os, sys
if sys.argv[1:] == ["--version"]:
    print("{version}")
    sys.exit(0)
program, command, kind, source, page, *options = sys.argv[1:]
said = json.load(open(source))
if command == "compare":  # by id, as the real one: page is the second description
    after = json.load(open(page))
    if not {{p["id"] for p in said["components"]}} & {{p["id"] for p in after["components"]}}:
        print(json.dumps({{"ok": False, "diagnostics": [{{"message": "no shared id"}}]}}))
        sys.exit(1)
    changes = {{}}
    for name in ("components", "connections", "boundaries"):
        key = lambda each: each.get("id") or each["kind"] + ":" + each["label"]
        old, new = ({{key(e): e for e in d.get(name, [])}} for d in (said, after))
        changes[name] = [
            {{"key" if name == "boundaries" else "id": k,
              "status": "added" if k not in old else "removed" if k not in new
              else "moved" if {{**old[k], "col": 0}} == {{**new[k], "col": 0}} else "changed"}}
            for k in sorted({{*old, *new}}) if old.get(k) != new.get(k)]
    print(json.dumps({{"ok": True, "changes": changes}}))
    sys.exit(0)
unknown = [each for each in said.get("components", []) if "files" in each]
if unknown:
    print(json.dumps({{"ok": False, "diagnostics": [{{"message": "unknown field files"}}]}}))
    sys.exit(1)
with open({calls!r}, "a") as calls:
    calls.write(json.dumps({{"argv": sys.argv[2:], "env": dict(os.environ), "meta": said["meta"]}}) + "\\n")
wrong = [each for each in said.get("connections", []) if each["to"] == "nope"]
if wrong:
    print(json.dumps({{"ok": False, "diagnostics": [
        {{"message": "unknown target nope", "supportedFixes": ["name a part"]}}] * len(wrong)}}))
    sys.exit(1)
open(page, "w").write("<head></head><h1>" + said["meta"]["title"] + "</h1>")
print(json.dumps({{"ok": True}}))
"""
DESCRIPTION = {"schema_version": 1, "diagram_type": "architecture", "meta": {"title": "Checkout"}}


@pytest.fixture
def bin_(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The only folder on the PATH, without a Node."""
    path = tmp_path / "only-bin"
    path.mkdir()
    monkeypatch.setenv("PATH", str(path))
    return path


def put_node(bin_: Path, version: str = "v22.11.0") -> None:
    script = NODE.format(python=sys.executable, version=version, calls=str(bin_ / "calls"))
    (bin_ / "node").write_text(script)
    (bin_ / "node").chmod(0o755)


def calls(bin_: Path) -> list[dict]:
    return [json.loads(line) for line in (bin_ / "calls").read_text().splitlines()]


@pytest.fixture
def release(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    package = tmp_path / "release.zip"
    with zipfile.ZipFile(package, "w") as archive:
        archive.writestr(str(diagrams.PROGRAM), "// the program")
    monkeypatch.setattr(diagrams, "URL", package.as_uri())
    monkeypatch.setattr(diagrams, "SHA256", hashlib.sha256(package.read_bytes()).hexdigest())
    return package


@pytest.fixture
def orch() -> Orchestrator:
    return Orchestrator()


@pytest.fixture
def project(orch: Orchestrator, tmp_path: Path) -> str:
    path = tmp_path / "my-app"
    path.mkdir()
    subprocess.run(["/usr/bin/env", "git", "init", "-q", str(path)], check=True)
    return orch.add_project(str(path)).name


def settle() -> None:
    if diagram_ops._installing is not None:
        diagram_ops._installing.join(10)


# -- installing and removing --------------------------------------------------------------


def test_it_is_off_and_nothing_is_installed_by_default(orch: Orchestrator) -> None:
    found = orch.diagrams()

    assert (found["on"], found["installed"], found["installing"]) == (False, False, False)
    assert not diagrams.folder().exists()


def test_turning_it_on_installs_the_release_and_off_removes_it(
    orch: Orchestrator, bin_: Path, release: Path
) -> None:
    put_node(bin_)

    orch.set_capability("diagrams", True)

    assert diagrams.program().is_file() and orch.diagrams()["on"]
    assert [path.name for path in diagrams.folder().iterdir()] == [diagrams.VERSION]

    orch.set_capability("diagrams", False)

    assert not diagrams.folder().exists() and not orch.diagrams()["on"]


def test_an_install_replaces_an_older_version(bin_: Path, release: Path) -> None:
    put_node(bin_)
    (diagrams.folder() / "0.1.0").mkdir(parents=True)

    diagrams.install()

    assert [path.name for path in diagrams.folder().iterdir()] == [diagrams.VERSION]


def test_a_wrong_checksum_installs_and_turns_on_nothing(
    orch: Orchestrator, bin_: Path, release: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    put_node(bin_)
    monkeypatch.setattr(diagrams, "SHA256", "0" * 64)

    with pytest.raises(OrchestratorError, match="checksum"):
        orch.set_capability("diagrams", True)

    assert not diagrams.folder().exists() and not orch.diagrams()["on"]


def test_a_download_that_fails_leaves_nothing(
    orch: Orchestrator, bin_: Path, release: Path
) -> None:
    put_node(bin_)
    release.unlink()

    with pytest.raises(OrchestratorError, match="could not install Diagrams"):
        orch.set_capability("diagrams", True)

    assert not diagrams.folder().exists() and not orch.diagrams()["on"]


@pytest.mark.parametrize(
    ("version", "problem"),
    [
        (None, "needs Node 18 or later on the PATH"),
        ("v16.20.2", "needs Node 18 or later on the PATH: found 16.20.2"),
    ],
)
def test_without_a_node_that_will_do_it_is_not_turned_on(
    orch: Orchestrator, bin_: Path, release: Path, version: str | None, problem: str
) -> None:
    if version:
        put_node(bin_, version)

    assert orch.diagrams()["node"]["problem"] == problem
    for turn_on in (
        lambda: orch.set_capability("diagrams", True),
        lambda: orch.switch_diagrams(True),
    ):
        with pytest.raises(OrchestratorError, match=problem):
            turn_on()
    assert not diagrams.folder().exists() and not orch.diagrams()["on"]


def test_the_status_says_what_is_missing(bin_: Path, release: Path) -> None:
    assert diagrams.check() == ("unavailable", "needs Node 18 or later on the PATH")
    put_node(bin_)
    assert diagrams.check()[0] == "unknown"
    diagrams.install()
    assert diagrams.check() == ("available", "installed")


def test_a_node_known_to_be_too_old_is_in_the_status(bin_: Path) -> None:
    put_node(bin_, "v16.20.2")
    diagrams.node()

    assert diagrams.check() == (
        "unavailable",
        "needs Node 18 or later on the PATH: found 16.20.2",
    )


def test_two_installs_at_once_download_it_once(
    bin_: Path, release: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    put_node(bin_)
    go, started = threading.Event(), []
    download = diagrams._download
    monkeypatch.setattr(
        diagrams, "_download", lambda to: (started.append(to), go.wait(10), download(to))
    )
    both = [threading.Thread(target=diagrams.install) for _ in range(2)]
    for each in both:
        each.start()
    go.set()
    for each in both:
        each.join(10)

    assert len(started) == 1 and diagrams.installed()


def test_it_stays_installed_while_a_project_or_an_agent_has_it_on(
    orch: Orchestrator, project: str, bin_: Path, release: Path
) -> None:
    put_node(bin_)
    lead = orch.create_agent(project, role="lead", provider="codex")
    orch.set_capability("diagrams", True)
    orch.set_capability("diagrams", True, project)
    orch.set_agent_capabilities(lead.id, {"diagrams": True})

    orch.set_capability("diagrams", False)
    assert diagrams.installed()
    orch.set_capability("diagrams", None, project)
    assert diagrams.installed()
    orch.set_agent_capabilities(lead.id, {"diagrams": None})
    assert not diagrams.folder().exists()


# -- from Settings ------------------------------------------------------------------------


def test_settings_answers_while_it_installs(
    orch: Orchestrator, bin_: Path, release: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    put_node(bin_)
    go = threading.Event()
    download = diagrams._download
    monkeypatch.setattr(diagrams, "_download", lambda to: (go.wait(10), download(to)))

    found = orch.switch_diagrams(True)

    assert found["installing"] and not found["installed"] and not found["on"]
    with pytest.raises(OrchestratorError, match="being installed"):
        orch.switch_diagrams(False)
    go.set()
    settle()
    found = orch.diagrams()
    assert (found["on"], found["installed"], found["installing"]) == (True, True, False)
    assert found["node"] == {"version": "22.11.0", "problem": None}
    assert orch.switch_diagrams(False)["installed"] is False


def test_settings_says_why_an_install_failed_until_the_next_try(
    orch: Orchestrator, bin_: Path, release: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    put_node(bin_)
    right = diagrams.SHA256
    monkeypatch.setattr(diagrams, "SHA256", "0" * 64)

    orch.switch_diagrams(True)
    settle()
    assert "checksum" in orch.diagrams()["error"] and not orch.diagrams()["on"]

    monkeypatch.setattr(diagrams, "SHA256", right)
    orch.switch_diagrams(True)
    settle()
    assert orch.diagrams()["error"] is None and orch.diagrams()["on"]
    orch.switch_diagrams(False)


# -- who gets it --------------------------------------------------------------------------


@pytest.mark.parametrize("provider", [cls.name for cls in providers.BUILTIN])
def test_every_harness_carries_it_with_nothing_on_its_command_line(
    orch: Orchestrator, project: str, provider: str
) -> None:
    """A harness that reads no skills too: the lead's prompt has the skill's text."""
    lead = orch.create_agent(project, role="lead", provider=provider)
    lead.capabilities = json.dumps({"diagrams": True})

    found = capabilities.resolve(orch.store, lead)

    assert "diagrams" in found.on
    assert "### diagrams" in routed(orch, lead, found.on)


def routed(orch: Orchestrator, agent, on: list[str]) -> str:
    run = orch.store.add_run(agent.id, "go")
    return routed_skills(orch.store, run.id, agent, lead=agent.role == "lead", on=on)[0]


def test_a_harness_without_support_skips_it(orch: Orchestrator, project: str) -> None:
    lead = orch.create_agent(project, role="lead", provider="codex")
    lead.provider, lead.capabilities = "other", json.dumps({"diagrams": True})

    found = capabilities.resolve(orch.store, lead)

    assert found.skipped == {"diagrams": "other does not support it"}


def test_only_a_lead_with_it_on_gets_the_skill_and_the_tool(
    orch: Orchestrator, project: str, bin_: Path, release: Path
) -> None:
    put_node(bin_)
    lead = orch.create_agent(project, role="lead", provider="codex")
    worker = orch.create_agent(project, provider="codex", worktree=False)
    assert "### diagrams" not in routed(orch, lead, [])
    assert mcp_server.DRAW_TOOL in mcp_server.removed_tools(lead.id)

    orch.set_capability("diagrams", True)

    assert mcp_server.DRAW_TOOL not in mcp_server.removed_tools(lead.id)
    assert mcp_server.DRAW_TOOL in mcp_server.removed_tools(worker.id)
    assert mcp_server.DRAW_TOOL in mcp_server.removed_tools(None)
    assert "### diagrams" not in routed(orch, worker, ["diagrams"])


def test_the_skill_is_among_the_projects_skills_while_it_is_on(
    orch: Orchestrator, project: str, bin_: Path, release: Path
) -> None:
    put_node(bin_)

    def rows() -> list[dict]:
        return [row for row in orch.inventory(project)["skills"] if row["source"]["kind"] == "app"]

    assert rows() == []
    orch.set_capability("diagrams", True)

    (row,) = rows()
    assert row["name"] == "diagrams" and {"claude", "codex", "opencode"} <= set(row["harnesses"])
    assert not row["editable"] and not row["routable"]
    assert "draw_diagram" in orch.skill_text(project, row["path"])["text"]
    with pytest.raises(OrchestratorError, match="isn't copied"):
        orch.skill_copy(project, row["path"])
    orch.set_capability("diagrams", False, project)
    assert rows() == []


# -- drawing ------------------------------------------------------------------------------


@pytest.fixture
def lead(orch: Orchestrator, project: str, bin_: Path, release: Path):
    put_node(bin_)
    orch.set_capability("diagrams", True)
    return orch.create_agent(project, role="lead", provider="codex")


def shown(page: Path) -> str:
    """The heading of a page that has its policy first in its head."""
    policy, heading = page.read_text().split("</head>")
    assert policy == (
        f'<head><meta http-equiv="Content-Security-Policy" content="{diagrams.POLICY}">'
    )
    assert "default-src 'none'" in diagrams.POLICY and "http" not in diagrams.POLICY
    return heading.removeprefix("<h1>").removesuffix("</h1>")


def write(agent, description: object, name: str = "plan.json") -> str:
    text = description if isinstance(description, str) else json.dumps(description)
    (Path(agent.cwd) / name).write_text(text)
    return name


def test_a_lead_has_its_description_drawn(
    orch: Orchestrator, lead, bin_: Path, monkeypatch
) -> None:
    monkeypatch.setenv("SOME_API_KEY", "secret")
    mine = {**DESCRIPTION, "meta": {"title": "Checkout", "feedback_links": True}}

    page = Path(orch.draw_diagram(lead.id, write(lead, mine))["page"])

    assert shown(page) == "Checkout"
    assert page == config.agent_files_dir(lead.id) / "diagrams" / "plan.html"
    assert sorted(path.name for path in page.parent.iterdir()) == ["plan.html", "plan.json"]
    (call,) = calls(bin_)
    assert call["argv"][:2] == ["deliver", "architecture"]
    assert call["meta"]["feedback_links"] is False and call["meta"]["title"] == "Checkout"
    assert call["env"]["ARCHIFY_UPDATE_CHECK_DISABLED"] == "1"
    assert "SOME_API_KEY" not in call["env"]


def test_what_is_wrong_comes_back_and_the_last_page_stays(orch: Orchestrator, lead) -> None:
    page = Path(orch.draw_diagram(lead.id, write(lead, DESCRIPTION))["page"])
    wrong = {**DESCRIPTION, "connections": [{"from": "a", "to": "nope"}] * 14}

    with pytest.raises(OrchestratorError) as said:
        orch.draw_diagram(lead.id, write(lead, wrong))

    lines = str(said.value).splitlines()
    assert lines[1] == "- unknown target nope Fix: name a part."
    assert lines[-1] == "- and 2 more"
    assert shown(page) == "Checkout"


@pytest.mark.parametrize(
    ("description", "problem"),
    [
        ("{", "is not JSON"),
        ("[]", "one JSON object"),
        ({**DESCRIPTION, "diagram_type": "explainer"}, "diagram_type must be one of"),
        ({"diagram_type": "tree"}, "meta must be an object"),
    ],
)
def test_a_file_that_describes_nothing_is_refused(
    orch: Orchestrator, lead, description: object, problem: str
) -> None:
    with pytest.raises(OrchestratorError, match=problem):
        orch.draw_diagram(lead.id, write(lead, description))


def test_only_a_file_of_its_working_directory_is_read(
    orch: Orchestrator, lead, tmp_path: Path
) -> None:
    outside = tmp_path / "outside.json"
    outside.write_text(json.dumps(DESCRIPTION))
    (Path(lead.cwd) / "link.json").symlink_to(outside)

    for file in (str(outside), "../outside.json", "link.json", "README.md"):
        with pytest.raises(OrchestratorError, match="in your working directory"):
            orch.draw_diagram(lead.id, file)
    with pytest.raises(OrchestratorError, match="can't be read"):
        orch.draw_diagram(lead.id, "gone.json")


def test_it_draws_nothing_once_it_is_off(orch: Orchestrator, lead) -> None:
    file = write(lead, DESCRIPTION)
    orch.set_capability("diagrams", False)

    with pytest.raises(OrchestratorError, match="with Diagrams on"):
        orch.draw_diagram(lead.id, file)


def test_a_release_that_is_gone_is_installed_again_to_draw(orch: Orchestrator, lead) -> None:
    diagrams.remove()

    assert orch.draw_diagram(lead.id, write(lead, DESCRIPTION))["page"]
    assert diagrams.installed()


def test_the_skills_example_is_a_description() -> None:
    text = (skill_routing.built_in_dir() / diagrams.SKILL / "SKILL.md").read_text()
    example = json.loads(text.split("```json\n")[1].split("```")[0])

    assert example["diagram_type"] in diagrams.TYPES and example["meta"]["title"]
    ids = {part["id"] for part in example["components"]}
    assert {end for each in example["connections"] for end in (each["from"], each["to"])} <= ids
