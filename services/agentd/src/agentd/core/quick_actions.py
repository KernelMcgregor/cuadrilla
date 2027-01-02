"""Quick actions (#785, ADR 0035, ADR 0039): the Git and pull request work a chat's lead asks for on
the owner's own checkouts, in one repository of the project or in each, with no worker and no
worktree. The lead names the action; cuadrilla checks it and runs it.

`act` is the lead's tool. It works out what the action would do in every repository first (quick_plans.py),
without touching a branch or a file: one that has nothing to do is left out, with why, and anything
that refuses it in one refuses it in all. Then it runs, where the chat's automation profile allows it
(`_asks`), or a card asks the owner: a decision of kind KIND, whose `candidate` is what the app draws.

Only the owner confirms (`prepare`, with their secret, owner.py), and overnight mode never does. It is
worked out again then, and what isn't what the card said any more shows anew instead of running.

A protected branch takes no merge, push, rebase or cherry-pick, with a card or without. Nothing is
forced on a remote, and a chat's own branch is left to its chat.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any

from .. import automation, config, decisions, hosts, permissions, plans, rules, task_workflow
from ..errors import OrchestratorError
from ..models import Agent, Project
from ..redact import redact
from ..store import Store
from ..textfmt import fit_line
from . import git_steps, open_pr, quick_plans, steps
from .chats import Facade
from .new_pull import Repo, name_of
from .quick_plans import (
    ACTIONS,
    CHERRY_PICK,
    CLOSE_PULL,
    COMMIT,
    CREATE,
    FAILURES,
    FILES,
    FILES_NAMED,
    MERGE,
    MERGE_PULL,
    MESSAGE_CHARS,
    OPEN_PULL,
    PICKS,
    PUSH,
    REBASE,
    SWITCH,
    Plan,
    Request,
    many,
    quoted,
)

KIND = decisions.QUICK_ACTION
CANCEL = "Cancel"
CHANGED = "something changed since this was asked: the card shows it as it is now, look again"

# What the profile asks before, as the card says it.
BEFORE = {
    CREATE: "changing branches",
    SWITCH: "changing branches",
    COMMIT: "commits",
    MERGE: "merges",
    REBASE: "moving commits",
    CHERRY_PICK: "moving commits",
    PUSH: "pushes",
    OPEN_PULL: "pull requests",
    MERGE_PULL: "merges",
    CLOSE_PULL: "pull requests",
}


# -- the lead's tool --------------------------------------------------------------------------


def act(orch: Facade, agent_id: str, action: str, **asked: Any) -> dict[str, Any]:
    """Do the action for the lead `agent_id`, or ask the owner: {done, skipped} or {decision_id,
    asks, skipped}. Raises OrchestratorError, with nothing done, for one that can't be."""
    agent = orch.agent(agent_id)
    _may(orch.store, agent)
    project = orch.project(agent.project or "")
    plan = quick_plans.plan_of(orch, project, _request(action, asked))
    left = {name_of(repo): why for repo, why in plan.skipped}
    asks = _asks(orch.store, project, _chat(orch.store, agent), plan)
    if asks is None:
        done, failed = _run(orch.store, agent, plan)
        if failed:
            raise OrchestratorError(" ".join(filter(None, (done, failed))))
        return {"done": done, "skipped": left}
    decision = _ask(orch.store, agent, plan, asks)
    return {"decision_id": decision.id, "asks": asks, "skipped": left}


def _may(store: Store, agent: Agent) -> None:
    if agent.project is None or not task_workflow.is_lead(store, agent):
        raise OrchestratorError("only the lead of a project's chat does this")
    if agent.plan_state == plans.PLANNING:
        raise OrchestratorError("you are planning: nothing changes until your plan is approved")
    if steps.reads_only(store, agent):
        raise OrchestratorError("this step only reads: it changes no branch and no pull request")


def _chat(store: Store, agent: Agent) -> str:
    lead = task_workflow.chat_lead(store, agent.id)
    return lead.id if lead else agent.id


def _request(action: str, asked: dict[str, Any]) -> Request:
    if action not in ACTIONS:
        raise OrchestratorError(f"action must be one of: {', '.join(ACTIONS)}")
    given = {key: value for key, value in asked.items() if value is not None}
    for key in ("repos", "commits", "files"):
        given[key] = tuple(dict.fromkeys(given.get(key) or ()))
    request = Request(action, **given)
    needs = {
        CREATE: ("branch",),
        SWITCH: ("branch",),
        COMMIT: ("files", "title"),
        MERGE: ("branch", "base"),
        REBASE: ("branch", "base"),
        CHERRY_PICK: ("commits",),
        OPEN_PULL: ("branch", "base", "title"),
    }
    if lacks := [name for name in needs.get(action, ()) if not getattr(request, name)]:
        raise OrchestratorError(f"{action} needs: {', '.join(lacks)}")
    if action in (MERGE_PULL, CLOSE_PULL) and bool(request.number) == bool(request.branch):
        raise OrchestratorError(f"{action} needs `number`, or `branch` for its open pull request")
    if request.method not in hosts.MERGE_METHODS:
        raise OrchestratorError(f"method must be one of: {', '.join(hosts.MERGE_METHODS)}")
    if len(request.files) > FILES or len(request.commits) > PICKS:
        raise OrchestratorError(f"at most {FILES} files and {PICKS} commits at once")
    if len(request.title) + len(request.body) > MESSAGE_CHARS:
        raise OrchestratorError(f"title and body have at most {MESSAGE_CHARS} characters")
    if "\0" in request.title + request.body:
        raise OrchestratorError("title and body are texts")
    if action == OPEN_PULL:
        given["title"] = open_pr.checked_title(request.title)
        return Request(action, **given)
    return request


# -- the profile and the card -------------------------------------------------------------------


def _asks(store: Store, project: Project, chat_id: str, plan: Plan) -> str | None:
    """Why the owner is asked first; None: the chat's profile allows it (ADR 0039)."""
    profile = automation.resolve(store, project.name, chat_id)
    action = plan.request.action
    if action in (MERGE, MERGE_PULL):
        listed = profile.merge_branches["value"]
        allowed = profile.value(automation.MERGE) == "listed" and all(
            each.target in listed and _merges(each.repo) for each in plan.parts
        )
    elif action in (OPEN_PULL, CLOSE_PULL):
        allowed = profile.value(automation.PULL_REQUEST) == "ready"
    elif action == PUSH:
        allowed = profile.value(automation.PUSH) == "commit"
    else:
        allowed = profile.value(automation.PERMISSIONS) == permissions.ALL_BUT_DENIED
        if action not in (CREATE, SWITCH):
            allowed = allowed and profile.value(automation.COMMIT) == "step"
    return None if allowed else f"Your profile asks before {BEFORE[action]}."


def _merges(repo: Repo) -> bool:
    """Whether the repository lets work be merged without the owner."""
    try:
        return rules.settings(str(repo.path))[0].allow_merge
    except rules.RuleError:
        return False


def _heading(plan: Plan) -> tuple[str, str]:
    """What the card asks for, and the button that does it."""
    request, several = plan.request, len(plan.parts) > 1
    first = plan.parts[0]
    where = f" in {len(plan.parts)} repositories" if several else ""
    pulls = f"{len(plan.parts)} pull requests" if several else "a pull request"
    if request.action in (MERGE_PULL, CLOSE_PULL) and not several:
        pulls = f"pull request {first.names[0].partition(' ')[0]}"
    them = "them" if several else "it"
    files = many(sum(each.files or 0 for each in plan.parts), "file")
    picks = many(max(each.commits or 0 for each in plan.parts), "commit")
    return {
        CREATE: (f"Create the branch {first.target}{where}", "Create it"),
        SWITCH: (f"Switch to {first.target}{where}", "Switch"),
        COMMIT: (f"Commit {files}{where}", "Commit"),
        MERGE: (f"Merge {first.source} into {first.target}{where}", "Merge"),
        REBASE: (f"Rebase {first.source} onto {first.target}{where}", "Rebase"),
        CHERRY_PICK: (f"Cherry-pick {picks} onto {first.target}{where}", "Cherry-pick"),
        PUSH: (f"Push {first.source}{where}", "Push"),
        OPEN_PULL: (f"Open {pulls}", f"Open {them}"),
        MERGE_PULL: (f"Merge {pulls}", f"Merge {them}"),
        CLOSE_PULL: (f"Close {pulls}", f"Close {them}"),
    }[request.action]


def card_of(plan: Plan, asks: str) -> dict[str, Any]:
    """What the app draws (`Decision.candidate`), and what is done once the owner confirms."""
    heading, confirm = _heading(plan)
    request = plan.request
    skipped = [
        {**{key: None for key in plan.parts[0].view()}, "name": name_of(repo), "skipped": why}
        for repo, why in plan.skipped
    ]
    titled = request.action in (OPEN_PULL, COMMIT)
    card = {
        "action": request.action,
        "heading": heading,
        "confirm": confirm,
        "asks": asks,
        "title": redact(request.title) if titled else None,
        "body": redact(request.body) if titled else None,
        "repos": [*(each.view() for each in plan.parts), *skipped],
        "commands": plan.commands(),
        "request": request.kept(),
        "seen": plan.seen(),
    }
    return {**card, "version": version_of(card)}


def version_of(card: dict[str, Any]) -> str:
    """What the owner's answer names, so that it confirms the card they saw and no newer one."""
    parts = json.dumps([card["request"], card["seen"], card["repos"]], sort_keys=True)
    return hashlib.sha256(parts.encode()).hexdigest()[:16]


def question_of(card: dict[str, Any]) -> str:
    """The card as a text, for the Inbox, the dashboard and the command line."""
    lines = [f"{card['heading']}?"]
    if card["title"]:
        lines.append(f"- Title: {card['title']}")
    for each in card["repos"]:
        name = f"`{each['name']}`: " if each["name"] else ""
        if each["skipped"]:
            lines.append(f"- {name}skipped, {each['skipped']}")
            continue
        ends = " → ".join(f"`{end}`" for end in (each["source"], each["target"]) if end)
        counts = [
            many(each[key], key[:-1]) for key in ("commits", "files") if each[key] is not None
        ]
        lines.append(f"- {name}{', '.join([ends, *counts, *each['names'][:FILES_NAMED]])}")
        lines += [f"  - {note}" for note in each["notes"]]
        if each["checkout"]:
            lines.append(f"  - changes the files in `{each['checkout']}`")
    return "\n".join([*lines, *(f"- `{command}`" for command in card["commands"])])


def _ask(store: Store, agent: Agent, plan: Plan, asks: str) -> decisions.Decision:
    """The open card for it: the agent's own for the same request, as it is, else a new one."""
    card = card_of(plan, asks)
    card["asked"] = card["request"]  # an owner's other title makes it no other request
    for each in decisions.asked_by(store, agent.id):
        same = (each.candidate or {}).get("asked") == card["asked"]
        if each.kind == KIND and each.state == decisions.OPEN and same:
            return each
    question = decisions.item(question_of(card), [card["confirm"], CANCEL], None)
    return decisions.record_card(store, agent, [question], KIND, candidate=card)


def _show(store: Store, decision_id: int, card: dict[str, Any]) -> bool:
    options = [card["confirm"], CANCEL]
    return decisions.redraw(store, decision_id, question_of(card), options, card)


# -- the owner's answer ---------------------------------------------------------------------------


def retitle(orch: Facade, decision_id: int, title: str, proof: str | None = None) -> dict[str, Any]:
    """The owner gives the pull requests, or the commits, of an open card another title; the card."""
    open_pr.owner_only(proof)
    decision = decisions.get(orch.store, decision_id)
    card = decision.candidate if decision and decision.kind == KIND else None
    if card is None or card["title"] is None:
        raise OrchestratorError(f"decision #{decision_id} has no title to change")
    title = open_pr.checked_title(title)
    request = {**card["request"], "title": title}
    commands = card["commands"]
    if card["action"] == COMMIT:
        old = f"git commit -m {quoted(card['request']['title'])}"
        new = f"git commit -m {quoted(title)}"
        commands = [redact(each.replace(redact(old), new)) for each in commands]
    card = {**card, "title": redact(title), "request": request, "commands": commands}
    card["version"] = version_of(card)
    if not _show(orch.store, decision_id, card):
        raise OrchestratorError(decisions.refusal(decision, decision_id))
    return card


def prepare(
    orch: Facade, decision: decisions.Decision, agent: Agent, given: Any, version: str | None = None
) -> tuple[str, decisions.Delivery]:
    """The owner's answer (decisions.answer's `prepare`): the card's button, by its number or its
    words, does it; `version`: of the card they saw, when the app says it. Any other text cancels,
    and tells the lead what to do instead. Raises OrchestratorError, and the card stays, when it
    can't be done as the card says."""
    chosen = decisions.choose(decision.options, given)
    card = decision.candidate or {}
    about = f"Decision #{decision.id} — {card['heading']}\n"
    if chosen != decision.options[0]:
        said = "The owner cancelled it: nothing was done. Do not try it another way."
        if chosen != CANCEL:
            said += f"\nThe owner says: {chosen}"
        return chosen, decisions.Delivery(about + said)
    if version is not None and version != card["version"]:
        raise OrchestratorError(CHANGED)
    project = orch.project(agent.project or "")
    plan = quick_plans.plan_of(orch, project, Request.of(card["request"]))
    if plan.seen() != card["seen"]:
        now = {**card_of(plan, card["asks"]), "asked": card["asked"]}
        _show(orch.store, decision.id, now)
        raise OrchestratorError(CHANGED)
    delivery = decisions.Delivery("")

    def run() -> None:
        done, failed = _run(orch.store, agent, plan)
        said = " ".join(filter(None, (done, failed)))
        delivery.message = (
            f"{about}The owner confirmed it, and {config.PROJECT_NAME} ran it, not you. {said}\nThe chat shows"
            " this already: go on with what is left of what they asked, or end in one short line."
        )

    delivery.apply = run
    return chosen, delivery


def _run(store: Store, agent: Agent, plan: Plan) -> tuple[str, str]:
    """Do it, one repository after the other, and tell the chat: what was done, and why it stopped
    ("": it didn't). Git can't change several at once, so what was done before that stays."""
    done: list[str] = []
    failed = ""
    for at, part in enumerate(plan.parts):
        try:
            done.append(part.run())
        except (*FAILURES, OrchestratorError) as exc:
            why = redact(fit_line(str(exc), 600)).rstrip(".")
            failed = f"It failed{part.repo.where}: {why}."
            if rest := [f"`{name_of(each.repo)}`" for each in plan.parts[at + 1 :]]:
                failed += f" Not tried in {', '.join(rest)}."
            break
    text = "; ".join(done)
    text = f"{text[0].upper()}{text[1:]}." if text else ""
    lead = store.get_agent(_chat(store, agent)) or agent
    if text:
        git_steps.tell(store, lead, text)
    if failed:
        heading = _heading(plan)[0]
        git_steps.tell(store, lead, f"{heading}: {failed}", failed=True)
    return text, failed
