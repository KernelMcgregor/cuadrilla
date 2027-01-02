"""Web UI backend: one page plus a small JSON API over the Orchestrator facade.

The API can start agents that run code, so writes are guarded against other web pages
open in the same browser: the Host header must be a loopback name (DNS rebinding), a
write must come from this very origin, and its body must be JSON (which a cross-site
form cannot send).
"""

from __future__ import annotations

import contextlib
import functools
import hashlib
import sys
from collections.abc import AsyncIterator
from dataclasses import asdict
from html import escape
from importlib import resources
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import anyio
from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import HTMLResponse, JSONResponse, Response
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

from .. import __version__, config, owner, roles
from ..core.chats import title_of
from ..models import Agent, RunStatus
from ..service import (
    LEAD_ROLE,
    ORCHESTRATOR_ID,
    ConfirmAgents,
    NeedsConfirmation,
    Orchestrator,
    OrchestratorError,
)
from ..settings import (
    ADVISOR_PROVIDER,
    ARCHIVE_AFTER,
    ARCHIVE_AFTER_DEFAULT,
    COMPACT_AT,
    COMPACT_AT_DEFAULT,
    ROLE_MODELS,
    TIERS,
)
from . import (
    automation_api,
    board_api,
    chat_api,
    code_api,
    keys_api,
    live,
    memory_api,
    run_api,
    workflow_api,
)

LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})


class LocalOnly(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next: Any) -> Response:
        allowed = getattr(request.app.state, "allowed_hosts", LOOPBACK_HOSTS)
        host = request.headers.get("host", "")
        if allowed is not None and urlsplit(f"//{host}").hostname not in allowed:
            return JSONResponse({"error": "unexpected Host header"}, status_code=403)
        if request.method not in ("GET", "HEAD"):
            origin = urlsplit(request.headers.get("origin", ""))
            if origin.netloc != host:
                return JSONResponse({"error": "cross-origin request refused"}, status_code=403)
            if request.headers.get("content-type", "").split(";")[0] != "application/json":
                return JSONResponse({"error": "JSON body required"}, status_code=415)
        return await call_next(request)


class NoCacheStatic(StaticFiles):
    """Always revalidate, so an upgraded orchestrator never runs a stale page script."""

    async def get_response(self, path: str, scope: Any) -> Response:
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "no-cache"
        return response


def api(handler: Any) -> Any:
    """Run a blocking handler(orch, request, body) in a thread; map errors to JSON."""

    async def endpoint(request: Request) -> JSONResponse:
        body = await request.json() if request.method == "POST" else {}
        try:
            result = await anyio.to_thread.run_sync(handler, Orchestrator(), request, body)
        except (OrchestratorError, KeyError) as exc:
            message = exc.args[0] if exc.args else str(exc)
            return JSONResponse({"error": str(message)}, status_code=400)
        return JSONResponse(result)

    return endpoint


def required(body: dict[str, Any], key: str) -> str:
    value = str(body.get(key) or "").strip()
    if not value:
        raise OrchestratorError(f"'{key}' is required")
    return value


def optional(body: dict[str, Any], key: str) -> Any:
    value = body.get(key)
    return value.strip() or None if isinstance(value, str) else value


def queued(agent_id: str, run_id: int) -> dict[str, Any]:
    return {"agent_id": agent_id, "run_id": run_id}


def dispatched(agent: Agent, run_id: int) -> dict[str, Any]:
    """The reply to a message that may have created its agent; `note`: what choosing the
    agent's provider had to tell (a fallback, a lead that keeps its own), else null."""
    return {**queued(agent.id, run_id), "note": agent.provider_note}


def index(request: Request) -> HTMLResponse:
    page = resources.files("agentd.web") / "index.html"
    html = page.read_text(encoding="utf-8")
    html = html.replace("{{project_name}}", escape(config.PROJECT_NAME))
    html = html.replace("{{cli_name}}", escape(config.CLI_NAME))
    return HTMLResponse(html.replace("{{orchestrator_name}}", escape(config.ORCHESTRATOR_NAME)))


# The installable page: Chrome wants a name, start_url, display and 192/512 px icons; Safari's
# "Add to Dock" reads name, display, start_url, scope and id. Colours: the light theme's.
ICONS = [
    {"src": "/static/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any"},
    {"src": "/static/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any"},
    {
        "src": "/static/icon-maskable-512.png",
        "sizes": "512x512",
        "type": "image/png",
        "purpose": "maskable",
    },
]


def manifest(request: Request) -> JSONResponse:
    return JSONResponse(
        {
            "id": "/",
            "name": config.PROJECT_NAME,
            "short_name": config.PROJECT_NAME,
            "start_url": "/",
            "scope": "/",
            "display": "standalone",
            "theme_color": "#f4f5f8",
            "background_color": "#f4f5f8",
            "icons": ICONS,
        },
        media_type="application/manifest+json",
    )


def ping(request: Request) -> JSONResponse:
    """Who serves here, for `cuadrilla app` and `cuadrilla service status`: this tool, its version and
    a digest of the home it serves (never the path itself); and for `cuadrilla decide`, whether it
    holds the owner's secret (owner.py; never the secret itself). No store access."""
    home = hashlib.sha256(str(config.home().resolve()).encode()).hexdigest()[:16]
    return JSONResponse(
        {
            "tool": "orchestrator",
            "version": __version__,
            "home": home,
            "owner_secret": owner.held() is not None,
        }
    )


def state(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    agents = orch.overview()
    top = next((a for a in agents if a["id"] == ORCHESTRATOR_ID), None)
    return {
        # Display names; the ids, roles and API paths stay "orchestrator".
        "project_name": config.PROJECT_NAME,
        "orchestrator_name": config.ORCHESTRATOR_NAME,
        # The installed version, shown in the settings (the same /api/ping reports).
        "version": __version__,
        "orchestrator": top,
        # Its model and effort before the first message, so they can be chosen up front.
        # Its provider is the one it would get now, without waiting for a check.
        "orchestrator_setup": None if top else orch.setup(ORCHESTRATOR_ID, wait=False),
        "projects": [
            {
                **asdict(project),
                "git": project.git,
                # Its repositories, found on the disk: {name, path, branch} (ADR 0019).
                "repos": orch.project_repositories(project),
                # The system refuses to let it be read: `repos` is then not known, not none.
                "refused": orch.project_refused(project),
                # When its map last changed; null: it has none (core/diagram_views.py).
                "map": orch.map_drawn_at(project),
                "agents": [a for a in agents if a["project"] == project.name],
            }
            for project in orch.projects()
        ],
        # The supported harnesses and which can run here; never waits for a CLI: what is
        # not checked yet is `unknown` with its models loading, and a later poll has it.
        "providers": orch.provider_list(wait=False),
        # The registered capabilities with their settings and status; never waits either.
        "capabilities": orch.capability_list(),
        "tiers": list(TIERS),
        # Ids only: the archive view loads the agents themselves (/api/archive).
        "archived": orch.archived_ids(),
        # Tokens and cost of every run ever recorded, archived agents' too: the summary.
        "spent": orch.total_spent(),
        "archive_after_default": ARCHIVE_AFTER_DEFAULT,
        "archive_after_key": ARCHIVE_AFTER,
        "compact_at_default": COMPACT_AT_DEFAULT,
        "compact_at_key": COMPACT_AT,
        "role_models_key": ROLE_MODELS,
        "advisor_providers": [ADVISOR_PROVIDER],  # the per-role tab's advisor field
        "settings": {
            "global": orch.settings(),
            "projects": {p.name: orch.settings(p.name) for p in orch.projects()},
        },
        "roles": [
            {
                "name": r.name,
                "description": r.description,
                "worktree": r.worktree,
                "lead": r.lead,
                "provider": r.provider,  # its default provider; null: the project's
            }
            for r in roles.available()
            if r.name != ORCHESTRATOR_ID
        ],
        # The open ones, oldest first: the header count and the decisions dialog.
        "decisions": orch.list_decisions(),
        # The chats whose work is checked now: no turn of theirs runs, so without them nothing here
        # would change, and no page would read its chats again, when the checks end.
        "checking": orch.checking(),
        # The chats whose change waits for the owner to try it (core/ready.py): the desktop app
        # starts their Preview.
        "ready": orch.ready_to_test(),
        # How the checks of the chats' open pull requests stand on their host (watch_pulls).
        "pull_checks": orch.pull_checks(),
        # Overnight mode: on, until, and the morning summary not put away (core/overnight.py).
        "overnight": orch.overnight(),
        # The servers that run for the chats (watch_servers), for the Terminal and the Preview.
        "servers": orch.running_servers(),
        # A second `cuadrilla app` asks the window's page (`?app=`) to show a target (app_open.py):
        # {id, target} while the request is fresh, else null.
        "app_open": orch.app_open_request(),
    }


def list_providers(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """The supported harnesses with their availability, checked now when `?refresh=1` (or
    when the last check is old); waits for the check."""
    return {"providers": orch.provider_list(refresh=_refresh_asked(request))}


def list_models(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """The models of every usable provider as one list, each with its provider and vendor;
    the CLIs are asked again when `?refresh=1`. Waits for the check."""
    return orch.model_list(refresh=_refresh_asked(request))


def _refresh_asked(request: Request) -> bool:
    return request.query_params.get("refresh") in ("1", "true")


def events(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """The agent's detail and events (the latest 400, or those after `?after=`), with what
    its session shows besides: the latest bus messages it sent or received, and the decisions
    it asked for."""
    agent = orch.agent(request.path_params["agent_id"])
    after = int(request.query_params.get("after", 0))
    rows = orch.events(agent.id, after=after, tail=None if after else 400)
    setup = orch.setup(agent.id)
    return {
        "agent": {
            **orch.view(agent, detail=True),
            "changes": orch.changes(agent.id),
            # model/effort: in effect, inherited without the agent's own values (those are
            # model_override/effort_override) and what switching them does to the cache
            "effective": setup["effective"],
            "inherited": setup["inherited"],
            "cache_effect": setup["cache_effect"],
            "cache_hint": setup["cache_hint"],
            "recent_runs": orch.run_history(agent, limit=10),
            # whose team thread its messages are in (/api/teams/<id>/messages); null: none
            "team_lead": orch.team_lead_of(agent),
        },
        "events": event_rows(rows),
        "messages": [message.to_dict() for message in orch.agent_messages(agent.id)],
        "decisions": [decision.to_dict() for decision in orch.agent_decisions(agent.id)],
    }


def inbox(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """The agent's waiting messages, oldest first: neither delivered nor withdrawn."""
    agent = orch.agent(request.path_params["agent_id"])
    return {"agent_id": agent.id, "messages": [m.to_dict() for m in orch.inbox(agent.id)]}


def team_messages(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Every message of the lead's team, oldest first, delivered and withdrawn ones too."""
    lead = orch.agent(request.path_params["lead_id"])
    return {"lead_id": lead.id, "messages": [m.to_dict() for m in orch.team_messages(lead.id)]}


def event_rows(rows: list[Any]) -> list[dict[str, Any]]:
    return [
        {"id": e.id, "run_id": e.run_id, "ts": e.ts, "kind": e.kind, "text": e.text} for e in rows
    ]


async def live_state(request: Request) -> Response:
    """`/api/live`: the state, with `?agent=` that agent's new events and with `?chat=` that
    chat's checklists and record, pushed as server-sent events (live.py). One facade for the whole stream:
    its ticks run one at a time, and each opens its own database connection."""
    orch = Orchestrator()

    def snapshot() -> dict[str, Any]:
        return state(orch, request, {})

    checklists = record = None
    if chat_id := request.query_params.get("chat"):
        try:
            project = (await anyio.to_thread.run_sync(orch.agent, chat_id)).project or ""
            await anyio.to_thread.run_sync(orch.chat_checklists, project, chat_id)
        except OrchestratorError as exc:
            return live.refused(str(exc))

        def checklists() -> dict[str, Any]:
            try:
                now = orch.chat_checklists(project, chat_id)
                checks = orch.chat_checks(project, chat_id)
            except OrchestratorError:  # deleted since
                now, checks = [], None
            return {"chat_id": chat_id, "checklists": now, "checks": checks}

        def record() -> dict[str, Any]:
            try:
                page = orch.chat_record(project, chat_id)
            except OrchestratorError:  # deleted since
                page = {"entries": [], "more": False}
            return {"chat_id": chat_id, **page}

    agent_id = request.query_params.get("agent")
    if not agent_id:
        return live.response(request, snapshot, checklists=checklists, record=record)
    after = request.query_params.get("after")
    try:
        if after is not None and not after.isdigit():
            raise ValueError("'after' must be an event id, 0 for all")
        agent = await anyio.to_thread.run_sync(orch.agent, agent_id)
        if after is None:
            latest = await anyio.to_thread.run_sync(lambda: orch.events(agent.id, tail=1))
            start = latest[-1].id if latest else 0
        else:
            start = int(after)
    except (OrchestratorError, KeyError, ValueError) as exc:
        return live.refused(str(exc.args[0] if exc.args else exc))

    def new_events(cursor: int) -> list[dict[str, Any]]:
        return event_rows(orch.events(agent.id, after=cursor))

    return live.response(request, snapshot, agent.id, new_events, start, checklists, record)


def _is_repo(path: Path) -> bool:
    try:
        return (path / ".git").exists()
    except OSError:
        return False


def browse(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """List the sub-directories of a directory, for the folder picker."""
    home = Path.home()
    raw = request.query_params.get("path")
    start = home / "Projects" if not raw and (home / "Projects").is_dir() else home
    path = Path(raw).expanduser().resolve() if raw else start
    try:
        children = [child for child in path.iterdir() if not child.name.startswith(".")]
        folders = sorted((c for c in children if c.is_dir()), key=lambda c: c.name.lower())
    except NotADirectoryError, FileNotFoundError:
        raise OrchestratorError(f"{path} is not a directory") from None
    except PermissionError:
        raise OrchestratorError(f"no permission to read {path}") from None
    registered = {project.path: project.name for project in orch.projects()}
    return {
        "path": str(path),
        "parent": str(path.parent) if path.parent != path else None,
        "home": str(home),
        "git": _is_repo(path),
        "project": registered.get(str(path)),
        "entries": [
            {
                "name": folder.name,
                "path": str(folder),
                "git": _is_repo(folder),
                "project": registered.get(str(folder)),
            }
            for folder in folders
        ],
    }


def add_project(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """`provider`: the project's default; missing or null: the first available one."""
    project = orch.add_project(
        required(body, "path"), optional(body, "name"), optional(body, "provider")
    )
    return {**asdict(project), "git": project.git, "note": orch.project_note(project)}


def initialize_git(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Make the folder a Git repository and its chats' copies worktrees (core/folders.py):
    {project, branch, agents, left_out}."""
    return orch.initialize_git(request.path_params["name"])


def set_project_provider(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """The provider of the project's new agents; it must be available."""
    project = orch.set_default_provider(request.path_params["name"], required(body, "provider"))
    return {"project": asdict(project), "note": orch.default_provider_note(project)}


def remove_project(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Remove the project with its board; archived agents come back as `confirm` (who they
    are) and `agents` (their ids) instead, until the request is repeated with `confirm`: those
    ids (refused again if they changed meanwhile)."""
    confirm = body.get("confirm")
    if confirm is not None and not (
        isinstance(confirm, list) and all(isinstance(i, str) for i in confirm)
    ):
        raise OrchestratorError("'confirm' must be the list of agent ids to delete")
    try:
        return orch.remove_project(request.path_params["name"], confirm)
    except ConfirmAgents as exc:
        return {"confirm": str(exc), "agents": exc.agents}


def spawn_agent(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    project, task = required(body, "project"), required(body, "task")
    name = optional(body, "name")
    role, worktree = optional(body, "role") or "worker", optional(body, "worktree")
    # A task's lead without a name is a chat like start_chat's: titled from its message.
    title = title_of(task) if role == LEAD_ROLE and worktree and not name else None
    agent, run = orch.spawn(
        project,
        task,
        name=name,
        title=title,
        role=role,
        provider=optional(body, "provider"),
        model=optional(body, "model"),
        effort=optional(body, "effort"),
        worktree=worktree,
        share_with=optional(body, "share_with"),
        base=optional(body, "base"),
        repo=optional(body, "repo"),
        after=optional(body, "after"),
        capabilities=body.get("capabilities") or None,
        workflow=optional(body, "workflow"),
    )
    return dispatched(agent, run.id)


def message_agent(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    agent_id = request.path_params["agent_id"]
    return queued(agent_id, orch.send(agent_id, required(body, "message"), typed=True).id)


def queue_agent_message(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """The owner's message in the agent's inbox, for its next turn; it starts none."""
    message = orch.queue_message(request.path_params["agent_id"], required(body, "message"))
    return {"message": message.to_dict()}


def message_orchestrator(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    agent = orch.orchestrator()
    run = orch.send(agent.id, required(body, "message"))
    return dispatched(agent, run.id)


def message_lead(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """`provider`: the lead's when it is created now (default: the project's)."""
    lead = orch.lead(request.path_params["name"], provider=optional(body, "provider"))
    run = orch.send(lead.id, required(body, "message"), typed=True)
    return dispatched(lead, run.id)


def set_agent_model(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Set (a string) or clear (null) the agent's own `model` and/or `effort`; a missing
    key keeps the value. Creates the orchestrator on first use, like a message does.
    `provider` moves the agent to that provider first (set_provider); a move of an agent
    with a conversation answers `confirm` (what happens) instead, until the request is
    repeated with `confirm: true`. Returns the agent's setup, with `note` when
    this created the orchestrator on a fallback provider."""
    agent_id = request.path_params["agent_id"]
    changes = {key: value for key, value in body.items() if key not in ("provider", "confirm")}
    setup = None
    if provider := optional(body, "provider"):
        try:
            setup = orch.set_provider(agent_id, provider, bool(body.get("confirm")))
        except NeedsConfirmation as exc:
            return {"confirm": str(exc)}
    if changes or setup is None:  # the newer setup, keeping a note of the move's
        setup = (setup or {}) | orch.set_overrides(agent_id, changes)
    return setup


def list_capabilities(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Every capability with its settings and status; `?project=` adds that project's."""
    return {"capabilities": orch.capability_list(request.query_params.get("project") or None)}


def set_capability(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """`{"name", "state": true|false|null, "project"?, "role"?}`: on, off or inherit,
    globally, for a project and/or a role. Returns the listing of that scope."""
    entries = orch.set_capability(
        required(body, "name"), body.get("state"), optional(body, "project"), optional(body, "role")
    )
    return {"capabilities": entries}


def read_diagrams(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """The Diagrams capability as Settings shows it (core/diagrams.py)."""
    return orch.diagrams()


def switch_diagrams(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """`{"on": true|false}`, for every project. On answers while it installs: read it again."""
    return orch.switch_diagrams(body.get("on"))


def chat_diagrams(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """A chat's drawn diagrams, with their parts and links (core/diagram_views.py)."""
    return {"diagrams": orch.chat_diagrams(request.path_params["agent_id"])}


def chat_diagram_page(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """The file of the page of one of them, for the desktop app to show."""
    return orch.chat_diagram_page(request.path_params["agent_id"], request.path_params["diagram"])


def project_map(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """The project's map: its views, as a chat's diagrams, and how old it is
    (core/project_map.map_view)."""
    return orch.map_view(request.path_params["name"])


def ask_map(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """`{}`: a chat draws the map, or draws it again. Returns `{"chat": its id}`."""
    return orch.ask_map(request.path_params["name"])


def project_map_page(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """The file of the page of one of them, drawn first when it has none of its description."""
    return orch.project_map_page(request.path_params["name"], request.path_params["diagram"])


def set_agent_capabilities(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """The agent's own setting, `{"<name>": true|false|null}` (null: inherit); returns what its
    next turn gets and whether a turn is running now (it keeps what it started with)."""
    agent_id = request.path_params["agent_id"]
    found = orch.set_agent_capabilities(agent_id, body)
    running = any(run.status is RunStatus.RUNNING for run in orch.active_runs(agent_id))
    return {"capabilities": found, "running": running}


def save_settings(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    return orch.update_settings(body.get("data") or {}, optional(body, "project"))


def set_switch(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Turn one global switch (`key`) on or off (`on`)."""
    return orch.set_switch(body.get("key"), body.get("on"))


def stop_agent(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    return {"stopped_runs": orch.stop(request.path_params["agent_id"])}


def take_over_agent(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Pause the agent for the desktop's terminal; returns the command to run and where."""
    taken = orch.take_over(request.path_params["agent_id"], by="desktop")
    return {"argv": taken.argv, "cwd": taken.cwd}


def hand_back_agent(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    return {"handed_back": orch.hand_back(request.path_params["agent_id"])}


def compact_agent(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Queue a compaction of the agent's conversation, with optional `instructions`."""
    agent_id = request.path_params["agent_id"]
    return queued(agent_id, orch.compact(agent_id, optional(body, "instructions")).id)


def get_run(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """One run with its full text (the queue lists a preview), for editing it."""
    run_id = request.path_params["run_id"]
    run = orch.get_run(run_id)
    if run is None:
        raise OrchestratorError(f"no run {run_id}")
    kind = orch.run_kind(run_id)
    return {
        "id": run.id,
        "agent_id": run.agent_id,
        "status": run.status.value,
        "kind": kind,
        "prompt": run.prompt,
    }


def withdraw_run(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    run = orch.withdraw(request.path_params["run_id"])
    return {"withdrawn": run.id, "agent_id": run.agent_id}


def edit_run(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    run = orch.replace_message(request.path_params["run_id"], required(body, "message"))
    return queued(run.agent_id, run.id)


def archived_agents(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    return {"agents": orch.overview(archived=True)}


def archive_agent(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Archive the agent; work that is not merged comes back as `confirm` (what it is)
    instead, until the request is repeated with `confirm: true`."""
    try:
        return orch.archive(request.path_params["agent_id"], bool(body.get("confirm")))
    except NeedsConfirmation as exc:
        return {"confirm": str(exc)}


def archive_safe(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    return orch.archive_safe(request.path_params["name"])


def restore_agent(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    return orch.restore(request.path_params["agent_id"])


def clean_up_task(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Clean up a task whose pull request was merged (`merged_head`: its head commit): its
    team, worktrees and branches go, its lead is archived with the chat; refused, changing
    nothing, while work would be lost."""
    return orch.clean_up_task(request.path_params["agent_id"], body.get("merged_head"))


def remove_agent(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    agent_id = request.path_params["agent_id"]
    orch.remove(agent_id, delete_branch=bool(body.get("delete_branch")))
    return {"removed": agent_id}


def list_decisions(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Open decisions; `?all=1` includes the closed ones."""
    return {"decisions": orch.list_decisions(closed=bool(request.query_params.get("all")))}


def answer_decision(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Answer a decision with `answer` (an option's text, its number or free text), or a
    question card with `answers`, one per question."""
    given = body["answers"] if "answers" in body else body.get("answer")
    proof = request.headers.get(owner.HEADER)  # the desktop app's, for a step or an approval
    version = body.get("version")  # of a quick action's card, or a change's
    if version is not None and not isinstance(version, str):
        raise OrchestratorError("'version' is a text")
    number = request.path_params["decision_id"]
    return orch.answer_decision(number, given, proof=proof, version=version)


def decision_plan(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """A plan decision's plan and its earlier versions."""
    return orch.decision_plan(request.path_params["decision_id"])


def save_decision_plan(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Save the owner's edits (`text`) to an open plan decision's plan."""
    return orch.save_decision_plan(request.path_params["decision_id"], body.get("text"))


def retitle_quick_action(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Give the pull requests or the commits of an open quick action's card another `title`."""
    title = body.get("title")
    if not isinstance(title, str):
        raise OrchestratorError("'title' is a text")
    proof = request.headers.get(owner.HEADER)
    return orch.retitle_quick_action(request.path_params["decision_id"], title, proof)


def project_connections(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """The connections (MCP servers) as the project's agents have them."""
    return {"connections": orch.project_connections(request.path_params["name"])}


def set_connection(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Set the `access` of the project's agents to a connection, and what it is for
    (`environment`): the owner's alone."""
    name, server = request.path_params["name"], request.path_params["server"]
    proof = request.headers.get(owner.HEADER)
    return orch.set_connection(name, server, body.get("access"), body.get("environment"), proof)


def look_at_tools(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Say which `tools` of a connection only look things up: the owner's alone."""
    name, server = request.path_params["name"], request.path_params["server"]
    proof = request.headers.get(owner.HEADER)
    return orch.look_at_tools(name, server, body.get("tools"), proof)


def redraft_issue(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Change the draft of an open issue's card: `title`, `body`, `labels`, and its `issues`."""
    if not isinstance(body, dict):
        raise OrchestratorError("the draft is a JSON object")
    proof = request.headers.get(owner.HEADER)
    return orch.redraft_issue(request.path_params["decision_id"], body, proof)


def issue_asks(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Why the owner is asked before the agent's `action` on an issue of `source`, or null: the
    desktop app checks with it an agent that reaches its trackers itself."""
    query = request.query_params
    agent_id = request.path_params["agent_id"]
    return {"asks": orch.issue_asks(agent_id, query.get("action", ""), query.get("source", ""))}


SQLITE_MAX_INT = 2**63 - 1  # a larger id makes sqlite3 raise OverflowError


def notice_id(value: Any, what: str) -> int:
    """`value` as a notice id (an int SQLite can hold); else OrchestratorError (400)."""
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= SQLITE_MAX_INT:
        raise OrchestratorError(f"'{what}' must be a notice id")
    return value


def poll_notices(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """A page that shows desktop notifications itself (desktop.py) polls here: `after` (a
    notice id) gives the unclaimed notices it may take, oldest first: those above it, and
    those escalated to a page or waiting (core/notices.page_notices); without it none (a page
    that just opened replays nothing). `cursor`: the highest notice id so far. The poll also
    marks the page present, so desktop.route counts it for a while: a POST, so that the
    same-origin check keeps other web pages from silencing the notifications."""
    after = body.get("after")
    after = None if after is None else notice_id(after, "after")
    orch.page_present()
    cursor = orch.notice_cursor()  # before the list: a notice added meanwhile is still listed
    return {"notices": [] if after is None else orch.page_notices(after), "cursor": cursor}


def claim_notice(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Take a notice to show it: `claimed` is true for the first caller only, and only for a
    notice desktop.route left to a page (or to a later way)."""
    notice = notice_id(request.path_params["notice_id"], "notice id")
    return {"claimed": orch.claim_notice(notice)}


def list_board(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """`?project=` (required) the project's items by state and position; `&state=` one state."""
    project = required(dict(request.query_params), "project")
    items = orch.board_items(project, request.query_params.get("state") or None)
    return {"items": [item.to_dict() for item in items]}


def add_board_item(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """One request: the item with its optional `agent`/`branch` links, or nothing."""
    item = orch.add_board_item(
        required(body, "project"),
        body.get("title"),
        body.get("description"),
        body.get("state"),
        body.get("agent"),
        body.get("branch"),
    )
    return item.to_dict()


BOARD_FIELDS = {
    "title": "title",
    "description": "description",
    "state": "state",
    "agent": "agent_id",
    "branch": "branch",
}


def update_board_item(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Changes the fields named in the body (`agent`/`branch` null or "" clear the link)."""
    changes = {field: body[key] for key, field in BOARD_FIELDS.items() if key in body}
    for field in ("agent_id", "branch"):
        if field in changes and changes[field] is None:
            changes[field] = ""
    return orch.update_board_item(request.path_params["item_id"], changes).to_dict()


def cost(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """The cost report of the recorded runs (`?by=project|day|agent|model|role`,
    `?since=YYYY-MM-DD`, `?until=YYYY-MM-DD`, `?project=`), with its spend per day and group,
    and every budget with what is spent in its current period. Read-only (GET), and only asked
    for when the page's cost view is opened: never part of /api/state."""
    query = request.query_params
    report = orch.cost_report(
        query.get("by") or "project",
        query.get("since") or None,
        query.get("project") or None,
        query.get("until") or None,
    )
    return {"report": report, "budgets": orch.budget_list()}


def get_ledger(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """The token ledger of the IDE (core/ledger.py). Read-only, and only asked for by the
    ledger panel: never part of /api/state."""
    return orch.ledger()


def get_usage(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """`?since=YYYY-MM-DD`: what the period was spent on, for the desktop app's Usage view
    (core/usage.py). Read-only."""
    return orch.usage(required(dict(request.query_params), "since"))


def set_budget(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Create or change the budget of `project` (absent: the global one): `amount_usd`,
    `period`, `warn_at` (percent) and `hard_stop`; one left out stays as it is."""
    amount, warn_at, hard_stop = body.get("amount_usd"), body.get("warn_at"), body.get("hard_stop")
    if amount is not None and (isinstance(amount, bool) or not isinstance(amount, int | float)):
        raise OrchestratorError("'amount_usd' must be a number")
    if warn_at is not None and (isinstance(warn_at, bool) or not isinstance(warn_at, int)):
        raise OrchestratorError("'warn_at' must be a whole number")
    if hard_stop is not None and not isinstance(hard_stop, bool):
        raise OrchestratorError("'hard_stop' must be true or false")
    return orch.set_budget(
        amount, optional(body, "project"), optional(body, "period"), warn_at, hard_stop
    )


def remove_budget(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Remove the budget of `project` (absent: the global one)."""
    orch.remove_budget(optional(body, "project"))
    return {"removed": True}


def own_site(endpoint: Any) -> Any:
    """Refuse a read that another site's page makes (code_api.foreign), for the reads of the
    owner's files."""

    async def guarded(request: Request) -> Any:
        if code_api.foreign(request):
            return JSONResponse({"error": "cross-origin request refused"}, status_code=403)
        return await endpoint(request)

    return guarded


def list_skills(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """`?project=`: the project's skill registry with each skill's usage (core/skill_list.py)."""
    return orch.skill_list(required(dict(request.query_params), "project"))


def list_inventory(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """`?project=`: every skill, instruction file, hook, MCP server, tool and role that shapes
    its agents (core/inventory.py), for the IDE's Skills and tools."""
    return orch.inventory(required(dict(request.query_params), "project"))


def instruction_text(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """`?project=&path=`: the text of an instruction file of the inventory, by its row's `path`."""
    asked = dict(request.query_params)
    return orch.instruction_text(required(asked, "project"), required(asked, "path"))


def skill_text(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """`?project=&path=`: a skill of the inventory, by its row's `path`, to show and to edit."""
    asked = dict(request.query_params)
    return orch.skill_text(required(asked, "project"), required(asked, "path"))


def save_skill(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """`project`, `path` (none: a new skill), `name`, `description`, `text`, and the `version`
    the skill was read with: {path}."""
    return orch.skill_save(
        required(body, "project"),
        body.get("path") or None,
        *(body.get(key) for key in ("name", "description", "text")),
        version=body.get("version"),
    )


def copy_skill(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Copy the skill at `path`, a plugin's or yours, into `project`: {path}."""
    return orch.skill_copy(required(body, "project"), required(body, "path"))


def set_weekly_limit(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Set the weekly limit in USD (`limit_usd`; null or absent: remove it)."""
    return {"limit_usd": orch.set_weekly_limit(body.get("limit_usd"))}


def get_overnight(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Overnight mode: on, started_at, until, and the morning summary not put away."""
    return orch.overnight()


def set_overnight(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """`on`: true with `until` (HH:MM, local time, or a date and time) turns overnight mode
    on or moves its end; false turns it off now."""
    if body.get("on") is False:
        return orch.stop_overnight()
    if body.get("on") is not True:
        raise OrchestratorError("overnight mode takes on: true with until, or on: false")
    until = body.get("until")
    if not isinstance(until, str) or not until.strip():
        raise OrchestratorError("overnight mode needs until: a time such as 07:00")
    return orch.start_overnight(until)


def overnight_seen(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Put the morning summary `id` away."""
    window = body.get("id")
    if not isinstance(window, int) or isinstance(window, bool):
        raise OrchestratorError("give the summary's id")
    return orch.overnight_seen(window)


def move_board_item(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    return orch.move_board_item(request.path_params["item_id"], body.get("direction")).to_dict()


def dispatch_board(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """The project's ready items to its lead as one message; `ids`: only those (the ones the
    owner confirmed) that are still ready. None of them ready: nothing is sent."""
    return orch.dispatch_board(required(body, "project"), body.get("ids"))


def agent_environment(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """The variables a terminal of the agent's chat gets: PORT, ORCH_PORTS and ORCH_CHAT."""
    return {"env": orch.chat_environment(request.path_params["agent_id"])}


def port_holder(orch: Orchestrator, request: Request, body: dict) -> dict[str, Any]:
    """Who holds the port: `holder`, null when it is free."""
    port = request.path_params["port"]
    if not 0 < port < 65536:
        raise OrchestratorError("a port is a number from 1 to 65535")
    return {"port": port, "holder": orch.port_holder(port)}


SERVERS_EVERY = 3.0  # seconds between two looks at what listens
OVERNIGHT_EVERY = 15.0  # seconds between two of overnight mode's ticks
PULLS_EVERY = 10.0  # seconds between two looks at which pull requests are due one


async def watch_servers() -> None:
    """Keep the chats' running servers up to date while the dashboard's server runs."""
    seen = None
    while True:
        await anyio.sleep(SERVERS_EVERY)
        try:
            look = functools.partial(Orchestrator().detect_servers, seen)
            seen = await anyio.to_thread.run_sync(look, abandon_on_cancel=True)
        except Exception as exc:  # a locked database, say: the next look tries again
            print(f"looking for the chats' servers failed: {exc!r}", file=sys.stderr)


async def overnight_ticks() -> None:
    """Overnight mode's tick while the dashboard's server runs, so that it answers and turns
    itself off with no page open."""
    while True:
        await anyio.sleep(OVERNIGHT_EVERY)
        try:
            tick = Orchestrator().overnight_tick
            await anyio.to_thread.run_sync(tick, abandon_on_cancel=True)
        except Exception as exc:  # the tick never raises; opening the store may
            print(f"overnight mode's tick failed: {exc!r}", file=sys.stderr)


async def watch_pulls() -> None:
    """Keep up with the checks of the chats' pull requests while the server runs, with no page
    open too."""
    watch = None
    while True:
        await anyio.sleep(PULLS_EVERY)
        try:
            look = functools.partial(Orchestrator().watch_pulls, watch)
            watch = await anyio.to_thread.run_sync(look, abandon_on_cancel=True)
        except Exception as exc:  # a locked database, say: the next look tries again
            print(f"looking at the pull requests' checks failed: {exc!r}", file=sys.stderr)


@contextlib.asynccontextmanager
async def lifespan(app: Starlette) -> AsyncIterator[None]:
    """Start checking the providers at once, in the background: the first page load then
    finds them checked, and the server's start does not wait for any CLI. Meanwhile, look for the chats' servers."""
    Orchestrator().provider_list(wait=False)
    async with anyio.create_task_group() as tasks:
        tasks.start_soon(watch_servers)
        tasks.start_soon(overnight_ticks)
        tasks.start_soon(watch_pulls)
        yield
        tasks.cancel_scope.cancel()


app = Starlette(
    lifespan=lifespan,
    routes=[
        Route("/", index),
        Route("/manifest.webmanifest", manifest),
        Route("/api/ping", ping),
        Route("/api/state", api(state)),
        Route("/api/live", live_state),
        Route("/api/providers", api(list_providers)),
        Route("/api/models", api(list_models)),
        Route("/api/browse", api(browse)),
        Mount("/static", NoCacheStatic(directory=Path(__file__).parent / "static")),
        Route("/api/agents/{agent_id}/events", api(events)),
        Route("/api/agents/{agent_id}/inbox", api(inbox)),
        Route("/api/teams/{lead_id}/messages", api(team_messages)),
        Route("/api/archive", api(archived_agents)),
        Route("/api/projects", api(add_project), methods=["POST"]),
        Route("/api/projects/{name}/remove", api(remove_project), methods=["POST"]),
        Route("/api/projects/{name}/init-git", api(initialize_git), methods=["POST"]),
        Route("/api/projects/{name}/lead", api(message_lead), methods=["POST"]),
        Route("/api/projects/{name}/provider", api(set_project_provider), methods=["POST"]),
        Route("/api/projects/{name}/archive", api(archive_safe), methods=["POST"]),
        Route("/api/orchestrator", api(message_orchestrator), methods=["POST"]),
        Route("/api/settings", api(save_settings), methods=["POST"]),
        Route("/api/settings/switch", api(set_switch), methods=["POST"]),
        Route("/api/capabilities", api(list_capabilities)),
        Route("/api/capabilities", api(set_capability), methods=["POST"]),
        Route("/api/diagrams", api(read_diagrams)),
        Route("/api/diagrams", api(switch_diagrams), methods=["POST"]),
        Route("/api/agents/{agent_id}/diagrams", own_site(api(chat_diagrams))),
        Route("/api/agents/{agent_id}/diagrams/{diagram}", own_site(api(chat_diagram_page))),
        Route("/api/projects/{name}/map", own_site(api(project_map))),
        Route("/api/projects/{name}/map", api(ask_map), methods=["POST"]),
        Route("/api/projects/{name}/map/{diagram}", own_site(api(project_map_page))),
        Route("/api/agents", api(spawn_agent), methods=["POST"]),
        Route("/api/agents/{agent_id}/messages", api(message_agent), methods=["POST"]),
        Route("/api/agents/{agent_id}/inbox", api(queue_agent_message), methods=["POST"]),
        Route("/api/agents/{agent_id}/model", api(set_agent_model), methods=["POST"]),
        Route("/api/agents/{agent_id}/capabilities", api(set_agent_capabilities), methods=["POST"]),
        Route("/api/agents/{agent_id}/stop", api(stop_agent), methods=["POST"]),
        Route("/api/agents/{agent_id}/takeover", api(take_over_agent), methods=["POST"]),
        Route("/api/agents/{agent_id}/handback", api(hand_back_agent), methods=["POST"]),
        Route(
            "/api/agents/{agent_id}/environment", own_site(api(agent_environment)), methods=["POST"]
        ),
        Route("/api/ports/{port:int}", own_site(api(port_holder))),
        Route("/api/agents/{agent_id}/compact", api(compact_agent), methods=["POST"]),
        Route("/api/agents/{agent_id}/archive", api(archive_agent), methods=["POST"]),
        Route("/api/agents/{agent_id}/restore", api(restore_agent), methods=["POST"]),
        Route("/api/agents/{agent_id}/remove", api(remove_agent), methods=["POST"]),
        Route("/api/agents/{agent_id}/cleanup", api(clean_up_task), methods=["POST"]),
        Route("/api/runs/{run_id:int}", api(get_run)),
        Route("/api/runs/{run_id:int}/withdraw", api(withdraw_run), methods=["POST"]),
        Route("/api/runs/{run_id:int}/edit", api(edit_run), methods=["POST"]),
        Route("/api/decisions", api(list_decisions)),
        Route("/api/decisions/{decision_id:int}/answer", api(answer_decision), methods=["POST"]),
        Route(
            "/api/decisions/{decision_id:int}/title", api(retitle_quick_action), methods=["POST"]
        ),
        Route("/api/decisions/{decision_id:int}/draft", api(redraft_issue), methods=["POST"]),
        Route("/api/agents/{agent_id}/issue-asks", api(issue_asks)),
        Route("/api/decisions/{decision_id:int}/plan", api(decision_plan)),
        Route("/api/projects/{name}/connections", api(project_connections)),
        Route("/api/projects/{name}/connections/{server}", api(set_connection), methods=["POST"]),
        Route(
            "/api/projects/{name}/connections/{server}/tools", api(look_at_tools), methods=["POST"]
        ),
        Route("/api/decisions/{decision_id:int}/plan", api(save_decision_plan), methods=["POST"]),
        Route("/api/notices/poll", api(poll_notices), methods=["POST"]),
        Route("/api/notices/{notice_id:int}/claim", api(claim_notice), methods=["POST"]),
        Route("/api/board", api(list_board)),
        Route("/api/cost", api(cost)),
        Route("/api/ledger", api(get_ledger)),
        Route("/api/ledger/limit", api(set_weekly_limit), methods=["POST"]),
        Route("/api/usage", own_site(api(get_usage))),
        Route("/api/budgets", api(set_budget), methods=["POST"]),
        Route("/api/budgets/remove", api(remove_budget), methods=["POST"]),
        Route("/api/overnight", api(get_overnight)),
        Route("/api/overnight", api(set_overnight), methods=["POST"]),
        Route("/api/overnight/seen", api(overnight_seen), methods=["POST"]),
        Route("/api/skills", own_site(api(list_skills))),
        Route("/api/inventory", own_site(api(list_inventory))),
        Route("/api/inventory/instruction", own_site(api(instruction_text))),
        Route("/api/inventory/skill", own_site(api(skill_text))),
        Route("/api/inventory/skill/save", api(save_skill), methods=["POST"]),
        Route("/api/inventory/skill/copy", api(copy_skill), methods=["POST"]),
        Route("/api/board/add", api(add_board_item), methods=["POST"]),
        Route("/api/board/dispatch", api(dispatch_board), methods=["POST"]),
        Route("/api/board/{item_id:int}", api(update_board_item), methods=["POST"]),
        Route("/api/board/{item_id:int}/move", api(move_board_item), methods=["POST"]),
        *automation_api.ROUTES,
        *board_api.ROUTES,
        *chat_api.ROUTES,
        *code_api.ROUTES,
        *keys_api.routes(own_site),
        *memory_api.ROUTES,
        *run_api.routes(own_site),
        *workflow_api.ROUTES,
    ],
    middleware=[Middleware(LocalOnly)],
)
