"""The IDE's chats of a folder, as JSON (core/chats.py): list, search, start, rename, mark done
or working, snooze, archive, delete, and read a chat's record, its agents' checklists and its
workflow run; and a workflow's runs in the folder (core/run_view.py). In a folder without Git
(core/folders.py) also a chat's snapshots, undoing a file and applying its changes; the changes
themselves are the code view's, of the chat's lead (code_api.py). And its pull requests, opened by
the owner (core/open_pr.py), and how else its work lands (core/land.py). And the pull requests of
the folder between any two branches (core/new_pull.py), and work moved between them (core/move.py). `ROUTES` is mounted by app.py, behind its
LocalOnly middleware like every route. Following up in a chat is a message to its lead
(`POST /api/agents/{id}/messages`).

The listing holds the paths of the owner's worktrees, so, like the code view's reads, these
refuse a request another site's page makes (code_api.foreign).
"""

from __future__ import annotations

from typing import Any

from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from .. import owner
from ..core.chats import RECORD_PAGE
from ..core.run_view import RUNS_PAGE
from ..service import NeedsConfirmation, Orchestrator, OrchestratorError
from .board_api import api
from .code_api import foreign

ROUTES: list[Route] = []


def route(path: str, post: bool = False) -> Any:
    """Add the handler below, handler(orch, request, body), to ROUTES at `path`."""

    def add(handler: Any) -> Any:
        endpoint = api(handler)

        async def guarded(request: Request) -> Response:
            if foreign(request):
                return JSONResponse({"error": "cross-origin request refused"}, status_code=403)
            return await endpoint(request)

        ROUTES.append(Route(path, guarded, methods=["POST"] if post else ["GET"]))
        return handler

    return add


def _text(body: dict[str, Any], key: str) -> str | None:
    """The body's `key`, trimmed; None when it is absent, null or blank."""
    value = body.get(key)
    if value is not None and not isinstance(value, str):
        raise OrchestratorError(f"'{key}' must be a text")
    return (value or "").strip() or None


def _draft(body: dict[str, Any]) -> bool:
    draft = body.get("draft", False)
    if not isinstance(draft, bool):
        raise OrchestratorError("'draft' is true or false")
    return draft


@route("/api/projects/{name}/chats")
def listing(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """The project's chats, the last active first; `?archived=1`: the archived ones,
    `?snoozed=1`: the snoozed ones, which the plain list leaves out like those."""
    archived, snoozed = (
        request.query_params.get(key) in ("1", "true") for key in ("archived", "snoozed")
    )
    return {"chats": orch.chat_list(request.path_params["name"], archived, snoozed)}


@route("/api/projects/{name}/chats/search")
def search(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`?q=<text>`: the chats that hold it, archived ones too: {results: [{chat, count,
    matches}]}."""
    query = request.query_params.get("q", "")
    return {"results": orch.search_chats(request.path_params["name"], query)}


def _number(request: Request, key: str, default: int | None) -> int | None:
    value = request.query_params.get(key)
    if not value:
        return default
    if not (value.isascii() and value.isdigit() and len(value) < 19):
        raise OrchestratorError(f"'{key}' must be a number")
    return int(value)


@route("/api/projects/{name}/chats/{chat_id}/record")
def record(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """The chat's record, the latest entries; `?before=<entry id>` those before it, `?limit=`
    how many: {entries, more}. `/api/live?chat=` pushes the latest ones and what changes."""
    path = request.path_params
    before, limit = _number(request, "before", None), _number(request, "limit", RECORD_PAGE)
    return orch.chat_record(path["name"], path["chat_id"], before, limit)


@route("/api/projects/{name}/chats/{chat_id}/checklists")
def checklists(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """{checklists}, one per agent. `/api/live?chat=` pushes the same when it changes."""
    path = request.path_params
    return {"checklists": orch.chat_checklists(path["name"], path["chat_id"])}


@route("/api/projects/{name}/chats/{chat_id}/team")
def team(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """{agents, other_commits, truncated, unreadable}: what each agent of the chat is for and what
    it did (core/team_view.py). Asks git."""
    path = request.path_params
    return orch.chat_team(path["name"], path["chat_id"])


@route("/api/projects/{name}/chats/{chat_id}/steps")
def steps(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """{run, checks}: the chat's latest workflow run with steps (core/run_view.py), and its latest
    checks of what *done* means (done_means.view); null: none."""
    path = request.path_params
    given = (path["name"], path["chat_id"])
    return {"run": orch.chat_run(*given), "checks": orch.chat_checks(*given)}


@route("/api/projects/{name}/chats/{chat_id}/outcome")
def outcome(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """What happened in the chat (core/outcome.py): {state, ended, said, repos, checks, tests,
    next}. Asks the host for its pull requests."""
    path = request.path_params
    return orch.chat_outcome(path["name"], path["chat_id"])


@route("/api/projects/{name}/chats/{chat_id}/setup")
def setup(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """How setting up the chat's worktrees went (chat_setup)."""
    return orch.chat_setup(request.path_params["name"], request.path_params["chat_id"])


@route("/api/projects/{name}/chats/{chat_id}/setup", post=True)
def answer_setup(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`answer`: `retry` or `skip` what failed. Returns chat_setup."""
    params = request.path_params
    return orch.answer_chat_setup(params["name"], params["chat_id"], body.get("answer"))


@route("/api/projects/{name}/chats/{chat_id}/setup/output")
def setup_output(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`?repo=<name>` (absent: the project's only one): {text, cut}, all that its setup printed."""
    repo = request.query_params.get("repo", "")
    params = request.path_params
    return orch.chat_setup_output(params["name"], params["chat_id"], repo)


@route("/api/projects/{name}/chats/{chat_id}/env-files")
def env_files(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """Which env files the chat's worktrees have (chat_env_files)."""
    return orch.chat_env_files(request.path_params["name"], request.path_params["chat_id"])


@route("/api/projects/{name}/chats/{chat_id}/env-files", post=True)
def set_env_files(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`repo` and `mode`: `mine` or `own`, now. The owner's (owner.py). Returns chat_env_files."""
    params, proof = request.path_params, request.headers.get(owner.HEADER)
    asked = (body.get("repo"), body.get("mode"))
    return orch.set_chat_env_files(params["name"], params["chat_id"], *asked, proof)


@route("/api/projects/{name}/chats/{chat_id}/steps/{step}/file")
def gate_file(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """{name, text}: the file the gate `step` of that run shows for its approval."""
    path = request.path_params
    return orch.gate_file(path["name"], path["chat_id"], path["step"])


@route("/api/projects/{name}/workflows/{workflow}/runs")
def workflow_runs(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """{runs}: the project's runs of the workflow, newest first; `?limit=` how many."""
    path = request.path_params
    limit = _number(request, "limit", RUNS_PAGE)
    return {"runs": orch.workflow_runs(path["name"], path["workflow"], limit)}


@route("/api/projects/{name}/chats", post=True)
def start(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`message`, and optionally `workflow`, `provider`, `model`, `effort`, `branch` (to start
    from), `repo` (which one it is in, in a folder of several), `profile` (an automation preset for
    this chat alone) and `trial` (true: the workflow editor's try of `workflow`): {chat, run_id,
    note}."""
    message = _text(body, "message")
    if message is None:
        raise OrchestratorError("'message' is required")
    trial = body.get("trial", False)
    if not isinstance(trial, bool):
        raise OrchestratorError("'trial' is true or false")
    keys = ("workflow", "provider", "model", "effort", "branch", "repo", "profile")
    options = {key: _text(body, key) for key in keys}
    return orch.start_chat(request.path_params["name"], message, trial=trial, **options)


@route("/api/projects/{name}/chats/{chat_id}/rename", post=True)
def rename(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`title`: {chat}."""
    path = request.path_params
    return {"chat": orch.rename_chat(path["name"], path["chat_id"], body.get("title"))}


@route("/api/projects/{name}/chats/{chat_id}/archive", post=True)
def archive(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """Work that is not merged comes back as `confirm` (what it is) instead, until the request
    is repeated with `confirm: true`."""
    path = request.path_params
    try:
        return orch.archive_chat(path["name"], path["chat_id"], body.get("confirm") is True)
    except NeedsConfirmation as exc:
        return {"confirm": str(exc)}


@route("/api/projects/{name}/chats/{chat_id}/done", post=True)
def done(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """{chat}. With agents at work the reply is `confirm` (who) instead, until the request is
    repeated with `running`: `stop` (them) or `wait` (done once they finish)."""
    path = request.path_params
    try:
        return {"chat": orch.mark_chat_done(path["name"], path["chat_id"], _text(body, "running"))}
    except NeedsConfirmation as exc:
        return {"confirm": str(exc)}


@route("/api/projects/{name}/chats/{chat_id}/looks-good", post=True)
def looks_good(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """The owner tried the chat's change, `round` of the live state's `ready`, and it is right:
    {chat_id}. Refused once the chat went on (core/ready.py)."""
    path = request.path_params
    round_id = body.get("round")
    if not isinstance(round_id, int) or isinstance(round_id, bool):
        raise OrchestratorError("'round' must be a number")
    return orch.looks_good(path["name"], path["chat_id"], round_id)


@route("/api/projects/{name}/chats/{chat_id}/working", post=True)
def working(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """Back to working: {chat}."""
    path = request.path_params
    return {"chat": orch.mark_chat_working(path["name"], path["chat_id"])}


@route("/api/projects/{name}/chats/{chat_id}/snooze", post=True)
def snooze(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """{chat}. `until`: a date, or a date and time; absent: a week; null: end the snooze."""
    path = request.path_params
    if "until" in body and body["until"] is None:
        return {"chat": orch.unsnooze_chat(path["name"], path["chat_id"])}
    return {"chat": orch.snooze_chat(path["name"], path["chat_id"], body.get("until"))}


@route("/api/projects/{name}/chats/{chat_id}/delete", post=True)
def delete(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """{deleted, agents}; without `confirm: true` the reply is `confirm` (what goes) and
    nothing changes."""
    path = request.path_params
    try:
        return orch.delete_chat(path["name"], path["chat_id"], body.get("confirm") is True)
    except NeedsConfirmation as exc:
        return {"confirm": str(exc)}


@route("/api/projects/{name}/chats/{chat_id}/pull-request")
def pull_request(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """{title, body, repos}: what the owner's Open PR starts from, for each repository the
    chat changed, with the pull request it has (core/open_pr.py). Asks the host."""
    path = request.path_params
    return orch.pull_request_drafts(path["name"], path["chat_id"])


@route("/api/projects/{name}/chats/{chat_id}/pull-request", post=True)
def open_pull_request(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`base`, `title`, optionally `body`, `draft` (true: as one), and `repo` in a folder of
    several: pushes, then opens it: {pull_request: {number, url, state, draft, opened}};
    `opened` false: it was open already."""
    path = request.path_params
    text = body.get("body") or ""
    if not isinstance(text, str):
        raise OrchestratorError("'body' must be a text")
    base, title = _text(body, "base") or "", _text(body, "title") or ""
    repo, draft = _text(body, "repo"), _draft(body)
    opened = orch.open_pull_request(path["name"], path["chat_id"], base, title, text, repo, draft)
    return {"pull_request": opened}


@route("/api/projects/{name}/new-pull-request")
def new_pull_options(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`?head=` and `&base=`, two branches (default: by the project's branch flow);
    `&fetch=1` fetches first: {head, base, branches, bases, unfetched, repos}, what a pull request
    would bring in each repository (core/new_pull.py). Asks the host."""
    query = request.query_params
    head, base = query.get("head") or None, query.get("base") or None
    fetch = query.get("fetch") in ("1", "true")
    return orch.new_pull_options(request.path_params["name"], head, base, fetch)


@route("/api/projects/{name}/new-pull-request", post=True)
def open_new_pull(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`head`, `base`, `title`, optionally `body`, `draft`, and `repo` in a folder of several:
    {pull_request: {number, url, state, draft, base, opened}}. The owner's (owner.py)."""
    text = body.get("body") or ""
    if not isinstance(text, str):
        raise OrchestratorError("'body' must be a text")
    head, base, title = (_text(body, key) or "" for key in ("head", "base", "title"))
    name, proof = request.path_params["name"], request.headers.get(owner.HEADER)
    repo, draft = _text(body, "repo"), _draft(body)
    opened = orch.open_new_pull(name, head, base, title, text, repo, draft, proof)
    return {"pull_request": opened}


@route("/api/projects/{name}/new-pull-request/draft", post=True)
def draft_new_pull(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`head`, `base`, and `repos`, the names of those to open in (default: all): {title, body},
    written from the commits by a quick model of the lead's program."""
    repos = body.get("repos")
    if repos is not None and not (
        isinstance(repos, list) and all(isinstance(r, str) for r in repos)
    ):
        raise OrchestratorError("'repos' is a list of names")
    head, base = _text(body, "head") or "", _text(body, "base") or ""
    return orch.draft_new_pull(request.path_params["name"], head, base, repos)


@route("/api/projects/{name}/branches")
def branches(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """{repos: [{name, branches: [{name, is, chat, title}]}]}: the branches here, to move work
    between (core/move.py)."""
    return orch.branches(request.path_params["name"])


@route("/api/projects/{name}/move/plan", post=True)
def move_plan(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`action` (merge, rebase or cherry-pick), `source`, `target`, and optionally `repos`, their
    names, and `commits`, to pick: what it would do in each repository (core/move.py). It changes
    nothing. Asks the host."""
    action, target = _text(body, "action") or "", _text(body, "target") or ""
    name, repos = request.path_params["name"], body.get("repos")
    if repos is not None and not isinstance(repos, list):
        raise OrchestratorError("'repos' is a list of names")
    commits = body.get("commits")
    return orch.move_plan(name, action, _text(body, "source"), target, repos, commits)


@route("/api/projects/{name}/move", post=True)
def move(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """The same with `repos`, [{name, tip, head}] as the plan gave them: does it: {moved: [{name,
    branch, commit, files, chat}]}. The owner's (owner.py)."""
    action, target = _text(body, "action") or "", _text(body, "target") or ""
    name, proof = request.path_params["name"], request.headers.get(owner.HEADER)
    source, commits = _text(body, "source"), body.get("commits")
    return orch.move(name, action, source, target, body.get("repos") or [], commits, proof)


@route("/api/projects/{name}/chats/{chat_id}/pull-request-ready", post=True)
def drafts_ready(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """Pushes, and takes the chat's draft pull requests out of draft: {marked: [{number, url,
    state, draft}]}. The owner's (owner.py)."""
    path, proof = request.path_params, request.headers.get(owner.HEADER)
    return orch.mark_drafts_ready(path["name"], path["chat_id"], proof)


@route("/api/projects/{name}/chats/{chat_id}/land")
def land_options(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """How the chat's work can land: land_options (core/land.py). Asks the remotes and the host."""
    path = request.path_params
    return orch.land_options(path["name"], path["chat_id"])


@route("/api/projects/{name}/chats/{chat_id}/land", post=True)
def land(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`way` (merge or push) and `repos`, [{name, base, tip, head}] as land_options gave them:
    {landed: [{name, base, commit, note}]}. The owner's (owner.py)."""
    path, proof = request.path_params, request.headers.get(owner.HEADER)
    way = _text(body, "way") or ""
    return orch.land(path["name"], path["chat_id"], way, body.get("repos"), proof)


@route("/api/projects/{name}/chats/{chat_id}/land-base", post=True)
def land_base(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`branch`: the base the chat's work goes into from now on, null for its own; then as
    land_options. The owner's (owner.py)."""
    path, proof = request.path_params, request.headers.get(owner.HEADER)
    return orch.set_land_base(path["name"], path["chat_id"], _text(body, "branch"), proof)


@route("/api/projects/{name}/chats/{chat_id}/merge", post=True)
def start_merge(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`repos`, [{name, base, tip, head}] as land_options gave them: merges the base into the chat's
    branch where the two conflict, and leaves it unfinished: {merging: [{name, base, files}]}
    (core/conflicts.py). The owner's (owner.py)."""
    path, proof = request.path_params, request.headers.get(owner.HEADER)
    return orch.start_merge(path["name"], path["chat_id"], body.get("repos") or [], proof)


@route("/api/projects/{name}/chats/{chat_id}/conflicts")
def resolution(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """{resolution}: the agent asked to resolve the merge's conflicts, {agent, run, files, working,
    failed}, or null."""
    path = request.path_params
    return {"resolution": orch.resolution(path["name"], path["chat_id"])}


@route("/api/projects/{name}/chats/{chat_id}/conflicts", post=True)
def resolve(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """Has an agent resolve the conflicts left: {resolution}. The owner's (owner.py)."""
    path, proof = request.path_params, request.headers.get(owner.HEADER)
    return {"resolution": orch.resolve_conflicts(path["name"], path["chat_id"], proof)}


@route("/api/projects/{name}/chats/{chat_id}/merge-over", post=True)
def merge_over(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """The owner finished or aborted the merge: {merging}, whether another repository's is left.
    The owner's (owner.py)."""
    path, proof = request.path_params, request.headers.get(owner.HEADER)
    return orch.merge_over(path["name"], path["chat_id"], proof)


@route("/api/projects/{name}/chats/{chat_id}/snapshots")
def snapshots(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """{snapshots: [{id, at, label, agent, run, files}]}, the newest first."""
    path = request.path_params
    return {"snapshots": orch.chat_snapshots(path["name"], path["chat_id"])}


@route("/api/projects/{name}/chats/{chat_id}/undo", post=True)
def undo(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`path`, a changed file, and optionally `to`, a snapshot's id: {path, snapshot}."""
    path = request.path_params
    return orch.undo_file(path["name"], path["chat_id"], body.get("path"), body.get("to"))


@route("/api/projects/{name}/chats/{chat_id}/apply", post=True)
def apply(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """Write the chat's changes to the folder, or only those of `paths`: {applied, too_large}.
    When that would overwrite what changed there since, the reply is `confirm` (which files)
    and nothing is written, until the request is repeated with `confirm: true`."""
    path, confirm = request.path_params, body.get("confirm") is True
    try:
        return orch.apply_chat(path["name"], path["chat_id"], body.get("paths"), confirm)
    except NeedsConfirmation as exc:
        return {"confirm": str(exc)}


@route("/api/projects/{name}/applied")
def applied(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """{files: [{path, chat_id}]}: the folder's files that a chat's apply wrote, or deleted, and
    that have not changed since."""
    return {"files": orch.applied_files(request.path_params["name"])}
