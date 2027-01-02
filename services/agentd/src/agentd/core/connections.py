"""Connections (connections.py, ADR 0043) for the interfaces: connecting a service for a project,
its status, signing in, and disconnecting it.

They are the owner's alone, as adding an MCP server is (core/mcp.py): over the API a service that
holds the owner's secret takes them only with it (owner.py), and the commands are refused in an
agent's turn. Claude Code signs in and keeps the token (providers/claude_mcp.py).

A sign-in runs in a thread of this process until the owner has signed in, cancels it or
SIGN_IN_SECONDS have passed. A status is read when somebody asks for it, never by itself, and is
also what a turn reports as it starts (`turn_began`).

A sign-in that runs out asks in the Inbox, with a decision of kind KIND. The agent's turn isn't
stopped: it goes on with what doesn't need the service. Once the service answers again, however that
came about, the agent gets a message and goes on with the rest: at once after a sign-in or a check here,
and by `signed_in_tick` after one that a turn saw.
"""

from __future__ import annotations

import contextlib
import os
import sys
import threading
from collections import defaultdict
from collections.abc import Callable, Mapping
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from typing import Any, Protocol

from .. import config, connections, decisions, devserver, mcp_keys, owner, preview, record
from .. import mcp as mcp_servers
from ..connections import KIND, Connection
from ..errors import NeedsClaudeCode, OrchestratorError
from ..models import Agent, Project, Run
from ..providers import claude_mcp
from ..store import Store
from . import connection_access
from .dispatch import LEAD_ROLE

SIGN_IN_SECONDS = 300.0
FRESH = timedelta(minutes=10)  # a status younger than this isn't read again as the page opens
SIGN_IN, WITHOUT = "Sign in", "Go on without it"  # the answers to an Inbox item
SIGNED_IN = "Signed in"  # its answer once the service is there again

TEXTS = ("service", "url", "command", "title", "environment", "reaches")


class Facade(Protocol):
    """What these functions use of the facade (they are its methods)."""

    store: Store

    def project(self, name: str) -> Project: ...

    def capability_list(self, project: str | None = None) -> list[dict[str, Any]]: ...

    def set_capability(
        self, name: str, state: bool | None, project: str | None = None, role: str | None = None
    ) -> Any: ...

    def mcp_add(self, name: str, **definition: Any) -> dict[str, Any]: ...

    def mcp_remove(self, name: str) -> dict[str, Any]: ...

    def mcp_show(self, name: str, project: str | None = None) -> dict[str, Any]: ...

    def send(self, agent_id: str, message: str) -> Run: ...


def _owner_only(proof: str | None) -> None:
    if os.environ.get(devserver.TURN_ENV) or not owner.confirmed(proof):
        raise OrchestratorError(
            f"only the owner connects services and signs in to them, in the app or with"
            f" `{config.CLI_NAME} mcp` in their own shell"
        )


def environment() -> dict[str, str]:
    """What Claude Code gets here: a turn's environment, without what is the service's own."""
    hidden = {preview.SECRET_ENV, owner.ENV, devserver.TURN_ENV}
    return {key: value for key, value in os.environ.items() if key not in hidden}


# -- what the app shows ----------------------------------------------------------------


def project_connections(
    orch: Facade, project_name: str, proof: str | None = None
) -> dict[str, Any]:
    """{project, connections, services}. `connections`: those of the project, and every server added
    on the command line: [{name, service, title, line, environment, project, transport, target,
    reaches, state, why, checked_at, signs_in, keys, sign_in_command, in_claude_code, access,
    always_asks, tools}], the last three as connection_access.shown says. `state`: connected,
    needs_sign_in, failed (`why`), off (its leads don't have it), unchecked, or signing_in;
    `environment`: one that nobody set counts as production; `signs_in`: browser, key (one
    of `keys` is set) or program (`sign_in_command`, where known); `in_claude_code`: signing in adds it there first otherwise.
    `services`: those ready to pick, each with the environments it is connected for (`connected`)."""
    _owner_only(proof)
    project = orch.project(project_name)
    kept, shown = connections.every(orch.store), []
    for entry in orch.capability_list(project.name):
        if entry["kind"] != mcp_servers.KIND:
            continue
        found = kept.get(entry["server"]) or Connection(entry["server"])
        if found.project in (None, project.name) or _on(entry):
            access = connection_access.shown(orch.store, found.name, project.name)
            shown.append({**_view(found, entry), **access})
    services = [
        {
            "id": each.id,
            "title": each.title,
            "line": each.line,
            "target": mcp_servers.url_origin(each.url) if each.url else each.command,
            "signs_in": each.signs_in,
            "sign_in_command": each.sign_in_command,
            "unavailable": each.unavailable,
            "connected": sorted(
                c["environment"]
                for c in shown
                if c["service"] == each.id and _theirs(c, project.name)
            ),
        }
        for each in connections.services().values()
    ]
    return {"project": project.name, "connections": shown, "services": services}


def _on(entry: Mapping[str, Any]) -> bool:
    """Whether the project's leads have the server: the last level that says something."""
    levels = (
        entry.get("project_roles", {}).get(LEAD_ROLE),
        entry["roles"].get(LEAD_ROLE),
        entry.get("project"),
        entry["global"],
    )
    return next((level for level in levels if level is not None), entry["default"])


def _theirs(shown: Mapping[str, Any], project: str) -> bool:
    """Whether a connection, as shown in the project, is one it has: its own, or one that its leads
    get. One left by a removed project isn't."""
    return shown["project"] == project or shown["state"] != connections.OFF


def _view(found: Connection, entry: Mapping[str, Any]) -> dict[str, Any]:
    service = connections.services().get(found.service or "")
    state, why = connections.state(entry["last_status"])
    if _signing(found.name):
        state, why = connections.SIGNING_IN, None
    elif not _on(entry):
        state, why = connections.OFF, None
    way = connections.BROWSER if entry["transport"] == mcp_servers.HTTP else connections.PROGRAM
    with_key = any(each["set"] for each in entry["keys"])
    return {
        "name": found.name,
        "service": found.service,
        "title": found.title or found.name,
        "line": service.line if service else entry["own_reaches"],
        "environment": found.environment or connections.PRODUCTION,
        "project": found.project,
        "transport": entry["transport"],
        "target": entry["definition"].get("url") or entry["definition"].get("command"),
        "reaches": entry["reaches"],
        "state": state,
        "why": why,
        "checked_at": found.checked_at,
        "signs_in": connections.KEY if with_key else way,
        "keys": entry["keys"],
        "sign_in_command": service.sign_in_command if service else None,
        "in_claude_code": found.in_claude,
    }


# -- connecting ------------------------------------------------------------------------


def connect(
    orch: Facade, project_name: str, asked: Mapping[str, Any], proof: str | None = None
) -> dict[str, Any]:
    """Connect a service for the project's leads. `asked`: `service` (an id of services.json), or a
    server of one's own (`url` with `headers`, or `command` with `args` and `env`, as
    core/mcp.add takes them) with a `title`; `environment`: test or production; `every_project`:
    for the leads of every project. Nothing is signed in or started yet. Returns the connection as
    project_connections shows it."""
    _owner_only(proof)
    project = orch.project(project_name)
    if wrong := [key for key in TEXTS if not isinstance(asked.get(key), str | None)]:
        raise OrchestratorError(f"{', '.join(wrong)} must be a text")
    where = asked.get("environment")
    if where not in connections.ENVIRONMENTS:
        raise OrchestratorError("say whether this is 'test' or 'production' (environment)")
    everywhere = asked.get("every_project", False)
    if not isinstance(everywhere, bool):
        raise OrchestratorError("every_project must be true or false")
    given = {
        key: asked[key] for key in ("url", "command", "args", "env", "headers") if asked.get(key)
    }
    service = None
    if picked := asked.get("service"):
        service = connections.services().get(picked)
        if service is None:
            raise OrchestratorError(f"there is no service {picked!r} to pick")
        if given:
            raise OrchestratorError("give a service, or a server of your own, not both")
        if service.unavailable:
            raise OrchestratorError(service.unavailable)
        given = {"url": service.url} if service.url else {}
        given |= {"command": service.command, "args": service.args} if service.command else {}
    try:
        title = service.title if service else None
        if asked.get("title") is not None or title is None:
            title = connections.title_of(asked.get("title"), given.get("url"), given.get("command"))
    except ValueError as exc:
        raise OrchestratorError(str(exc)) from None
    shown = project_connections(orch, project.name, proof)["connections"]
    theirs = {each["name"] for each in shown if _theirs(each, project.name)}
    if twice := _same(orch, theirs, service, given, where):
        raise OrchestratorError(f"{twice.label} is connected already")
    taken = {row["name"] for row in orch.store.mcp_servers()}
    name = connections.server_name(title, where, taken)
    orch.mcp_add(name, **given, reaches=asked.get("reaches"))
    scope = None if everywhere else project.name
    try:
        connections.add(
            orch.store,
            Connection(name, service.id if service else None, title, where, scope),
        )
        orch.set_capability(mcp_servers.capability_name(name), True, scope, LEAD_ROLE)
    except BaseException:  # not connected halfway
        orch.mcp_remove(name)
        raise
    return connection(orch, project.name, name, proof)


def connection(
    orch: Facade, project_name: str, name: str, proof: str | None = None
) -> dict[str, Any]:
    """One connection, as project_connections shows it."""
    found = project_connections(orch, project_name, proof)["connections"]
    for each in found:
        if each["name"] == name:
            return each
    raise OrchestratorError(f"{project_name} has no connection {name!r}")


def _same(
    orch: Facade,
    names: set[str],
    service: connections.Service | None,
    given: Mapping[str, Any],
    where: str,
) -> Connection | None:
    """The one of `names` to the same service, for the same environment."""
    try:
        wanted = mcp_servers.server("wanted", **given).definition
    except ValueError as exc:
        raise OrchestratorError(str(exc)) from None
    for name, found in connections.every(orch.store).items():
        server = mcp_servers.find(orch.store, name)
        if server and found.environment == where and name in names:
            picked = service is not None and service.id == found.service
            if picked or server.definition == wanted:
                return found
    return None


def disconnect(
    orch: Facade, project_name: str, name: str, proof: str | None = None
) -> dict[str, Any]:
    """Remove the connection: its server with every level that names it, its sign-in, and what
    cuadrilla added for it to the owner's Claude Code configuration. Returns {removed, note}, `note`
    saying what could not be taken out there."""
    connection(orch, project_name, name, proof)
    return {"removed": name, "note": orch.mcp_remove(name)["note"]}


def leave(store: Store, name: str) -> str | None:
    """What goes with the server `name` as it is removed (core/mcp.remove): a sign-in under way, the
    one Claude Code keeps and what waits in the Inbox. What is left to do, if anything."""
    if running := _signing(name):
        running.cancelled.set()
        running.ended.wait(timeout=15)
    note = None
    if connections.of(store, name).in_claude:
        try:
            claude_mcp.remove(name, environment())
        except claude_mcp.ClaudeMcpError as exc:
            note = (
                f"{exc} It may still be in your own Claude Code configuration:"
                f" `claude mcp logout {name}`, then `claude mcp remove --scope user {name}`"
            )
    for each in _waiting(store, name):
        with contextlib.suppress(ValueError):  # answered meanwhile
            decisions.withdraw(store, each.id, "", everywhere=True)
    return note


# -- status ----------------------------------------------------------------------------

# A status is read and kept in one go, so that one begun earlier never hides a later one.
_reading: defaultdict[tuple[str, str], threading.Lock] = defaultdict(threading.Lock)


def check_connections(
    orch: Facade,
    project_name: str,
    name: str | None = None,
    now: bool = False,
    proof: str | None = None,
) -> dict[str, Any]:
    """Read the status of the project's connections, or of the one named: those that weren't read in
    the last ten minutes, or all with `now`. One that is off or signing in isn't read. Takes as long
    as the slowest answers, a minute at most. Returns project_connections."""
    shown = project_connections(orch, project_name, proof)["connections"]
    if name is not None:
        shown = [connection(orch, project_name, name, proof)]
    due = [
        each["name"]
        for each in shown
        if each["state"] not in (connections.OFF, connections.SIGNING_IN)
        and (now or not _fresh(each["checked_at"]))
    ]
    _check_all(orch, due)
    return project_connections(orch, project_name, proof)


def _fresh(checked_at: str | None) -> bool:
    if not checked_at:
        return False
    moment = datetime.fromisoformat(checked_at)
    moment = moment if moment.tzinfo else moment.replace(tzinfo=UTC)
    return datetime.now(UTC) - moment < FRESH


def _check_all(orch: Facade, names: list[str]) -> None:
    if names:
        with ThreadPoolExecutor(max_workers=min(len(names), 8)) as pool:
            list(pool.map(lambda each: _check(orch, each), names))


def _check(orch: Facade, name: str) -> str:
    """Read one server's status and keep it; those that wait for it go on once it is there."""
    with _reading[_key(name)]:
        server = mcp_servers.find(orch.store, name)
        if server is None:
            return connections.FAILED
        keys = mcp_keys.take(orch.store, {name: server.entry()})  # as a turn gets them
        if name in keys.problems:
            status, why = connections.SKIPPED, keys.problems[name]
        else:
            entry = mcp_keys.filled(server.entry(), keys.values.get(name, {}))
            status, why = claude_mcp.status(name, entry, environment(), keys.secrets())
        if mcp_servers.find(orch.store, name) is None:  # disconnected meanwhile
            return status
        connections.note(orch.store, name, status, why)
    if status == connections.CONNECTED:
        _go_on(orch, name)
    return status


# -- signing in ------------------------------------------------------------------------


class _SignIn:
    def __init__(self) -> None:
        self.cancelled, self.ended = threading.Event(), threading.Event()


_running: dict[tuple[str, str], _SignIn] = {}
_starting = threading.Lock()


def _key(name: str) -> tuple[str, str]:
    return str(config.home()), name


def _signing(name: str) -> _SignIn | None:
    return _running.get(_key(name))


def sign_in(
    orch: Facade,
    project_name: str,
    name: str,
    claude_code: bool = False,
    proof: str | None = None,
) -> dict[str, Any]:
    """Start the sign-in, which opens the owner's browser; also to sign in again. `claude_code`: the
    owner agrees that the service is added to their own Claude Code configuration, where their other
    sessions see it too; needed while it isn't there (NeedsClaudeCode). Returns the connection,
    signing_in; how it went is its state once that is over."""
    connection(orch, project_name, name, proof)
    _start(orch, name, claude_code)
    return connection(orch, project_name, name, proof)


def cancel_sign_in(
    orch: Facade, project_name: str, name: str, proof: str | None = None
) -> dict[str, Any]:
    """Stop a sign-in under way. Returns the connection."""
    connection(orch, project_name, name, proof)
    if running := _signing(name):
        running.cancelled.set()
        running.ended.wait(timeout=15)
    return connection(orch, project_name, name, proof)


def _start(orch: Facade, name: str, claude_code: bool) -> _SignIn:
    server = mcp_servers.find(orch.store, name)
    if server is None:
        raise OrchestratorError(f"unknown MCP server {name!r}")
    found = connections.of(orch.store, name)
    if server.transport != mcp_servers.HTTP:
        service = connections.services().get(found.service or "")
        how = (
            f"run `{service.sign_in_command}` in a terminal"
            if service and service.sign_in_command
            else "sign in with it in a terminal"
        )
        raise OrchestratorError(
            f"{found.label} is a program on this machine with a sign-in of its own: {how},"
            " then check again"
        )
    if with_key := mcp_keys.stored(orch.store, name).get(name):
        # Nor could a turn find the sign-in: its headers, with the key in them, differ.
        raise OrchestratorError(
            f"{found.label} has a key ({', '.join(with_key)}) and no sign-in: give it a new one,"
            f" in the app or with `{config.CLI_NAME} mcp key {name}`, then check again"
        )
    key, running = _key(name), _SignIn()
    with _starting:
        if key in _running:
            raise OrchestratorError(f"the sign-in of {found.label} is under way")
        _running[key] = running
    try:
        env = environment()
        if not claude_mcp.has(name, env):  # the owner may have removed it there since
            if not claude_code:
                raise NeedsClaudeCode(
                    f"To sign in, {found.label} must also be in your own Claude Code configuration:"
                    " your own Claude Code sessions will see it too. Say that this is fine."
                )
            claude_mcp.add(name, server.entry(), env)
            connections.added_to_claude(orch.store, name)
            if (
                mcp_servers.find(orch.store, name) is None
            ):  # disconnected meanwhile (core/mcp.remove)
                connections.forget(orch.store, name)
                claude_mcp.remove(name, env)
                raise OrchestratorError(f"{found.label} was disconnected")
        threading.Thread(target=_sign_in, args=(orch, name, key, running), daemon=True).start()
    except BaseException as exc:
        del _running[key]
        running.ended.set()
        if isinstance(exc, claude_mcp.ClaudeMcpError):
            raise OrchestratorError(str(exc)) from None
        raise
    return running


def _sign_in(orch: Facade, name: str, key: tuple[str, str], running: _SignIn) -> None:
    by_hand = f"Try again, or run `claude mcp login {name}` in a terminal and check again."
    try:
        try:
            ended = claude_mcp.login(name, SIGN_IN_SECONDS, running.cancelled, environment())
            why = {
                claude_mcp.TIMED_OUT: f"Nobody signed in within {SIGN_IN_SECONDS / 60:g} minutes."
                f" {by_hand}",
                claude_mcp.NOT_DONE: f"The sign-in didn't work. {by_hand}",
            }.get(ended)
        except (claude_mcp.ClaudeMcpError, OSError) as exc:
            ended, why = claude_mcp.NOT_DONE, str(exc)
        if ended == claude_mcp.DONE:
            if _check(orch, name) == connections.NEEDS_AUTH:
                why = f"The browser's sign-in ended, but the service asks for it again. {by_hand}"
                connections.note(orch.store, name, connections.NEEDS_AUTH, why)
        elif mcp_servers.find(orch.store, name) is not None:
            with _reading[key]:
                # Signing in again to one that works leaves it as it was.
                if connections.of(orch.store, name).status != connections.CONNECTED:
                    connections.note(orch.store, name, connections.NEEDS_AUTH, why)
    except Exception as exc:  # a locked database, say: the next check says how it is
        print(f"the sign-in of {name} failed: {exc!r}", file=sys.stderr)
    finally:
        _running.pop(key, None)
        running.ended.set()


# -- the command line (`cuadrilla mcp`) --------------------------------------------------


def mcp_login(
    orch: Facade, name: str, claude_code: bool = False, granter: Agent | None = None
) -> dict[str, Any]:
    """Sign in to a server and wait for it. `granter`: the agent that asks (None: the owner); any
    agent is refused. Returns mcp_show(name)."""
    _not_an_agent(granter, "sign in to")
    name = mcp_servers.server_name(name)
    orch.mcp_show(name)
    running = _start(orch, name, claude_code)
    try:
        running.ended.wait()
    except KeyboardInterrupt:
        running.cancelled.set()
        running.ended.wait(timeout=15)
        raise
    return orch.mcp_show(name)


def mcp_check(orch: Facade, granter: Agent | None = None) -> None:
    """Read the status of every server now. `granter`: as for mcp_login."""
    _not_an_agent(granter, "check")
    _check_all(orch, [server.name for server in mcp_servers.servers(orch.store)])


def _not_an_agent(granter: Agent | None, action: str) -> None:
    if granter is not None or os.environ.get(devserver.TURN_ENV):
        who = granter.id if granter else "an agent's turn"
        raise OrchestratorError(
            f"{who} cannot {action} MCP servers: that is the owner's alone, in their own shell"
        )


# -- in a turn, and the Inbox ------------------------------------------------------------


def turn_began(store: Store, run: Run, agent: Agent, reported: Mapping[str, str]) -> None:
    """Keep the statuses a turn reported as it started. A connection that has worked and needs its
    sign-in asks for it, whoever saw that first; one that was never signed in doesn't."""
    for name, reported_status in reported.items():
        if store.get_mcp_server(name) is None or reported_status == connections.PENDING:
            continue
        status, _, why = reported_status.partition(": ")
        connections.note(store, name, status, why or None)
        if status == connections.NEEDS_AUTH and connections.of(store, name).worked_at:
            ran_out(store, run, agent, name)


def ran_out(store: Store, run: Run, agent: Agent, name: str) -> None:
    """The agent can't use the server `name` until the owner signs in again: say so in its turn and
    ask in the Inbox, once for each agent. One told to go on without it isn't asked again until the
    service has worked since."""
    if store.get_mcp_server(name) is None:
        return
    connections.note(store, name, connections.NEEDS_AUTH)
    worked = connections.of(store, name).worked_at or ""
    for each in decisions.asked_by(store, agent.id):
        without = each.answer == WITHOUT and each.created_at >= worked
        if server_of(each) == name and (each.state == decisions.OPEN or without):
            return
    text = f"{connections.of(store, name).label} needs you to sign in again."
    decisions.record_card(
        store,
        agent,
        [decisions.item(text, [SIGN_IN, WITHOUT], None)],
        KIND,
        candidate={"server": name},
    )
    store.add_event(run.id, agent.id, "info", text)
    record.note(store, run, text)


def _waiting(store: Store, name: str) -> list[decisions.Decision]:
    return [each for each in decisions.listing(store) if server_of(each) == name]


def server_of(decision: decisions.Decision) -> str | None:
    """The server whose sign-in the decision asks for; None for any other decision."""
    return (decision.candidate or {}).get("server") if decision.kind == KIND else None


def starts_sign_in(
    orch: Facade, decision: decisions.Decision, given: Any, proof: str | None
) -> bool:
    """Whether the answer is to sign in, which starts now: the decision stays open until the service
    is there again. Only the owner answers it."""
    _owner_only(proof)
    name = server_of(decision)
    if name is None or decision.state != decisions.OPEN:
        return False
    try:
        if decisions.choose(decision.options, given) != SIGN_IN:
            return False
    except ValueError as exc:
        raise OrchestratorError(str(exc)) from None
    try:
        _start(orch, name, claude_code=False)
    except NeedsClaudeCode as exc:  # the Inbox can't ask that
        raise OrchestratorError(
            f"{exc} In your own shell: `{config.CLI_NAME} mcp login {name} --also-claude-code`"
        ) from None
    return True


def prepare(decision: decisions.Decision, _: Agent, given: Any) -> tuple[str, decisions.Delivery]:
    """Any other answer of the owner's (decisions.answer's `prepare`). Raises ValueError."""
    chosen = decisions.choose(decision.options, given)
    said = f"The owner says: {chosen}"
    if chosen == WITHOUT:
        said = "Go on without this service, and do not try to reach it another way."
    return chosen, decisions.Delivery(f"Decision #{decision.id} — {decision.question}\n{said}")


def signed_in_tick(orch: Facade) -> None:
    """Let the agents go on that wait for a service a turn has since found connected: a turn's own
    process only keeps the status. Reads nothing from a service. Never raises."""
    try:
        kept = connections.every(orch.store)
        waiting = {server_of(each) for each in decisions.listing(orch.store)}
    except Exception as exc:  # a locked database, say: the next tick tries again
        print(f"the sign-ins that wait were not looked at: {exc!r}", file=sys.stderr)
        return
    for name, found in kept.items():
        if name in waiting and found.status == connections.CONNECTED:
            _go_on(orch, name)


def _go_on(orch: Facade, name: str) -> None:
    """Tell each agent that waits for the sign-in that it is done. Never raises."""

    def signed_in(decision: decisions.Decision, _: Agent, given: Any) -> Any:
        said = "The owner has signed in, and the service works again. Go on with what needed it."
        text = f"Decision #{decision.id} — {decision.question}\n{said}"
        return given, decisions.Delivery(text)

    send: Callable[[str, str], int] = lambda agent_id, text: orch.send(agent_id, text).id  # noqa: E731
    for each in _waiting(orch.store, name):
        try:
            decisions.answer(orch.store, each.id, SIGNED_IN, send, signed_in)
        except Exception as exc:  # one agent that can't be told keeps its item; the others go on
            print(f"decision #{each.id} stays open: {exc!r}", file=sys.stderr)
