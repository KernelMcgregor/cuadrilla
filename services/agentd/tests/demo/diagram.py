"""Ethera's Invoice export to CSV with its diagrams (screens 57 and 58): its plan, waiting for you
before any file changes, and what it changed; and the map of Ethera (screen 59). The drawings are the real program's, which the shots
download as the app would: what they show has to be what you get."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from agentd import branch_flow, copies, diagrams, maps
from agentd.core import diagram_views
from agentd.models import Agent

from . import repo, scenes
from .state import Seed

CHAT = "invoice-export"

# (id, type, label, sublabel, row, column, what it is, how it changes)
PARTS = [
    ("csv", "backend", "CSV export", "app/csv.py", 0, 2, "streams rows as CSV", "added"),
    ("button", "frontend", "Export CSV button", "src/ExportButton.tsx", 1, 0, "links with the list filters", "added"),
    ("invoices", "backend", "Invoices router", "routers/invoices.py", 0, 1, "one route added", "modified"),
    ("list", "frontend", "Invoice list page", "src/InvoiceList.tsx", 0, 0, "shows the button", "modified"),
    ("billing", "frontend", "Billing page", "src/Billing.tsx", 2, 0, None, "unchanged"),
    ("client", "frontend", "API client", "src/api/client.ts", 3, 0, None, "unchanged"),
    ("seats", "backend", "Billing router", "routers/billing.py", 1, 1, None, "unchanged"),
    ("stripe", "external", "Stripe", "external", 1, 2, None, "unchanged"),
    ("postgres", "database", "Postgres", "invoices, teams", 2, 1, None, "unchanged"),
]  # fmt: skip
LINKS = [
    ("list", "button", None, None, "added"),
    ("button", "billing", None, None, "unchanged"),
    ("billing", "client", None, None, "unchanged"),
    ("button", "invoices", "GET /export.csv", "a new route", "added"),
    ("client", "invoices", "GET /invoices", None, "unchanged"),
    ("invoices", "csv", None, None, "added"),
    ("invoices", "seats", None, None, "unchanged"),
    ("seats", "stripe", None, None, "unchanged"),
    ("seats", "postgres", None, None, "unchanged"),
]

# The map's own: the file behind each part, what more it says of some, and its links.
SOURCES = {
    "list": "frontend/src/InvoiceList.tsx",
    "button": "frontend/src/ExportButton.tsx",
    "billing": "frontend/src/Billing.tsx",
    "client": "frontend/src/api/client.ts",
    "invoices": "backend/app/routers/invoices.py",
    "csv": "backend/app/csv.py",
    "seats": "backend/app/routers/billing.py",
}
ROUTER = "Lists, filters and exports invoices for the signed-in team."
MAP_LINKS = [
    ("list", "button", None),
    ("list", "client", None),
    ("billing", "client", None),
    ("button", "invoices", "GET /export.csv"),
    ("client", "invoices", "GET /invoices"),
    ("client", "seats", "GET /billing"),
    ("invoices", "csv", None),
    ("invoices", "postgres", "invoices"),
    ("seats", "stripe", None),
    ("seats", "postgres", "teams"),
]

PLAN = """\
# Plan: invoice export to CSV

## Goal
Export what the invoice list shows, with its filters, as a CSV file.

## Steps
1. backend: Add GET /invoices/export.csv, which streams the rows (15 min)
2. frontend: Add an Export CSV button that passes the list's filters (10 min)

## Risks
A large export must not load into memory.

## How we will know it works
Tests for the filters, an empty list and the amounts.
"""


def description(title: str) -> dict[str, Any]:
    def some(**fields: Any) -> dict[str, Any]:
        return {key: value for key, value in fields.items() if value is not None}

    frames = {
        "frontend": ["list", "button", "billing", "client"],
        "backend": ["invoices", "csv", "seats", "stripe", "postgres"],
    }
    return {
        "schema_version": 1,
        "diagram_type": "architecture",
        "meta": {"title": title},
        "layout": {"mode": "grid"},
        "components": [
            some(id=id_, type=kind, label=label, sublabel=sub, row=row, col=col, detail=what, change=change)
            for id_, kind, label, sub, row, col, what, change in PARTS
        ],
        "boundaries": [
            {"kind": "region", "label": label, "wraps": wraps} for label, wraps in frames.items()
        ],
        "connections": [
            some(id=f"{a}-{b}", **{"from": a}, to=b, label=label, detail=what, change=change)
            for a, b, label, what, change in LINKS
        ],
    }  # fmt: skip


def project_map(seed: Seed, folder: Path) -> None:
    """The map of Ethera, drawn once the export was merged, and two commits ago in backend."""
    scenes.easy(seed, folder)
    store, project = seed.store, seed.project
    store.set_settings("", {**store.get_settings(""), "capabilities": {"diagrams": True}})
    with store.transaction() as conn:
        conn.execute(
            "INSERT INTO chat_merges (chat_id, project, merged_at) VALUES (?, ?, ?)",
            (CHAT, project.name, seed.at(30)),
        )
    commits = {}
    for name in ("backend", "frontend"):
        branch_flow.choose(store, project.name, name, {"work_branch": "develop"})
        commits[name] = ("develop", repo.git(folder / name, "rev-parse", "develop"))
    for title, name in (
        ("Architecture", "architecture"),
        ("Request: export invoices", "export-request"),
        ("Data: invoices", "invoices-data"),
    ):
        view = description(title)
        view["components"].sort(key=lambda part: part["type"] != "frontend")
        for part in view["components"]:
            part.pop("change")
            part.pop("detail", None)
            if part["id"] == "invoices":
                part["detail"] = ROUTER
        view["connections"] = [
            {"id": f"{a}-{b}", "from": a, "to": b, **({"label": label} if label else {})}
            for a, b, label in MAP_LINKS
        ]
        if name == "architecture":
            diagram_views.draw_map_page(project, name, view)
        maps.write(project.path, name, view, maps.Drawn(seed.at(20), commits, SOURCES))
    for subject, file in (("Page the invoices", "app/paging.py"), ("Cap an export", "app/caps.py")):
        repo.commit(folder / "backend", subject, {file: "LIMIT = 1_000\n"}, seed.now)


# What the service adds to a comparison: the lines of a part, and what each repository started from.
FACTS = {
    "lines": {"csv": 41},
    "bases": [
        {"name": "backend", "branch": "develop", "commit": "7a1c2e0"},
        {"name": "frontend", "branch": "develop", "commit": "4e9d0b3"},
    ],
}


def draw(seed: Seed, name: str, title: str, facts: dict[str, Any] | None = None) -> None:
    lead = seed.store.get_agent(CHAT)
    assert isinstance(lead, Agent)
    told = description(title)
    diagrams.draw(told, diagram_views.chat_folder(lead.id) / f"{name}.html")
    diagram_views.keep(lead, name, f".agents/tasks/{CHAT}/{name}.json", told, facts)


def changed(seed: Seed, folder: Path) -> None:
    """The chat once its work is done: its plan, then what it changed."""
    scenes.easy(seed, folder)
    draw(seed, "plan", "Invoice export to CSV: the plan")
    draw(seed, "delta", "Invoice export to CSV: what changed", FACTS)


def plan(seed: Seed, folder: Path) -> None:
    """The chat while its plan waits for you: a workspace, and no file changed."""
    home = Path(seed.store.path).parent
    places = home / "worktrees" / seed.project.name
    root, branch = places / CHAT, f"orch/{CHAT}"
    copy = copies.Copy(root, home / "snapshots" / seed.project.name / CHAT)
    copies.make(copy, folder, ("backend", "frontend"))
    starts = repo.workspace(folder, root, branch)
    chat = seed.agent(
        CHAT, "lead", "lead", "claude", scenes.OPUS, root, 6, branch="",
        title="Invoice export to CSV", purpose="Plans the task, splits it and checks the result",
    )  # fmt: skip
    ask = "Add a CSV export to the invoice list. It should export what the list shows."
    run = seed.run(chat, ask, 6, 0.5, cost=0.4, model=scenes.OPUS, tokens=12000)
    seed.record(chat, chat, run, 6, "message", "user", ask)
    seed.record(chat, chat, run, 0.5, "reply", chat, "The plan is ready: 2 steps, one per repo.")
    seed.repos(
        chat, branch, **{name: {"start": start, "changed": 0} for name, start in starts.items()}
    )
    file = root / ".agents" / "tasks" / chat / "plans" / f"{chat}-plan-1.md"
    file.parent.mkdir(parents=True)
    file.write_text(PLAN)
    with seed.store.transaction() as conn:
        conn.execute("UPDATE agents SET plan_state = 'review' WHERE id = ?", (chat,))
        conn.execute(
            "INSERT INTO decisions (agent_id, project, question, options, recommendation, state,"
            " created_at, run_id, kind, plan_path) VALUES (?, ?, ?, ?, NULL, 'open', ?, ?, 'plan', ?)",
            (
                chat,
                seed.project.name,
                f"Review the plan of Invoice export to CSV: {file}",
                json.dumps(["Approve", "Approve with my edits", "Keep planning"]),
                seed.at(0.5),
                run,
                str(file),
            ),
        )
    draw(seed, "plan", "Invoice export to CSV: the plan")
    scenes.easy_list(seed, folder, places, 5)
