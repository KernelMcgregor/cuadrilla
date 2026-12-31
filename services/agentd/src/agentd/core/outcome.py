"""What happened in a chat, at a glance (#731): how its work ended in a few sentences, the
repositories it changed with their pull requests, the checks that ran and the one next step.

Everything is read from what is there: the sentences are the lead's own last words, never a
model's summary of them. It asks the host for the pull requests (core/open_pr.py), so it takes as
long as that; the live state doesn't carry it.
"""

from __future__ import annotations

import re
from typing import Any

from .. import copies, done_rounds, record, run_commands
from ..models import Agent
from ..store import Store
from ..textfmt import fit_line
from . import chats, diagram_views, done_means, open_pr, ready
from .chats import Facade

# `next`: try the change, land it (a pull request, a merge or a push: core/land.py), or mark the
# chat done.
TEST, LAND, MARK_DONE = "test", "land", "mark_done"
SENTENCES, SAID_CHARS = 3, 400
REPO_KEYS = (
    "name", "branch", "base", "files", "added", "removed", "commits", "uncommitted",
    "pull_request", "landed", "blocked",
)  # fmt: skip

_END = re.compile(r"(?<=[.!?])(?<!e\.g\.)(?<!i\.e\.)\s+(?=\W*[A-Z0-9])")
_NOT_TEXT = ("#", "|", "---", "***", "<!--")  # a heading, a table, a rule, a comment
_ITEM = re.compile(r"(?:[-*+]|\d+[.)])\s+|>\s*")


def chat_outcome(orch: Facade, project_name: str, chat_id: str) -> dict[str, Any]:
    """{state, ended, said, repos, checks, tests, diagram, next}. `state`: as in chat_list; `ended`: how the
    lead's last turn did (done, failed, stopped…). `said`: Markdown, "" when it said nothing; of a
    turn that failed, why. `repos`: those the chat changed, as in pull_request_drafts, without
    their `branches`. `checks`: what *done* means (done_means.view), null when none ran; `tests`:
    {command, ok}, the agents' last test run since their last edit, null when there is none.
    `diagram`: how many parts what the chat changed has {added, modified, removed}, null when it isn't
    drawn.
    `next`: test (also of a change nobody has tried, where the project has run commands), land
    or mark_done; null while the chat works or asks, once it is done with nothing left, and
    when what is left is none of these, such as files to commit."""
    chat = chats._view(orch, project_name, chat_id)
    lead = chats.chat_lead(orch, project_name, chat_id)
    drafts = open_pr.pull_request_drafts(orch, project_name, chat_id)["repos"]
    repos = [{key: draft[key] for key in REPO_KEYS} for draft in drafts if _changed(draft)]
    last = record.last_said(orch.store, lead.id)
    return {
        "state": chat["state"],
        "ended": chat["lead"]["status"],
        "said": _said(last) if last else "",
        "repos": repos,
        "checks": done_means.view(orch.store, lead.id),
        "tests": _tests(orch.store, lead, [repo["name"] for repo in repos if repo["name"]]),
        "diagram": diagram_views.chat_delta(lead.id),
        "next": _next(orch, chat, lead, repos),
    }


def _changed(repo: dict[str, Any]) -> bool:
    return bool(repo["commits"] or repo["uncommitted"] or repo["pull_request"] or repo["landed"])


def _tests(store: Store, lead: Agent, repos: list[str]) -> dict[str, Any] | None:
    run = record.last_test(store, lead.id, repos)
    return {"command": run.text, "ok": run.ok} if run else None


def _said(entry: record.Entry) -> str:
    """The first sentences of what the lead said last: its structured answer's `summary`, else
    its text."""
    data = entry.answer["data"] if entry.answer else None
    summary = data.get("summary") if isinstance(data, dict) else None
    if isinstance(summary, str) and summary.strip():
        return first_sentences(summary)
    return first_sentences(entry.answer["said"] if entry.answer else entry.text)


def first_sentences(text: str) -> str:
    """The first sentences of a Markdown text's first paragraph, or of its first list item, on
    one line; headings, tables and code blocks are passed over."""
    lines: list[str] = []
    fence = ""
    for line in map(str.strip, text.splitlines()):
        if fence or line.startswith(("```", "~~~")):
            fence = "" if fence and line.startswith(fence) else fence or line[:3]
            if lines:
                break
            continue
        item = _ITEM.match(line)
        if lines and (not line or item):
            break
        if line and not line.startswith(_NOT_TEXT):
            lines.append(line[item.end() :] if item else line)
    return fit_line(" ".join(_END.split(" ".join(lines))[:SENTENCES]), SAID_CHARS)


def _next(orch: Facade, chat: dict[str, Any], lead: Agent, repos: list[dict[str, Any]]) -> Any:
    if any(each["chat"] == lead.id for each in ready.ready_to_test(orch)):
        return TEST
    if chat["state"] not in (chats.IN_REVIEW, chats.DONE):
        return None
    if chat["lead"]["status"] in ("failed", "stopped"):
        return None  # to go on or not is the owner's to write
    states = [(repo["pull_request"] or {}).get("state") for repo in repos]
    if (
        chat["state"] == chats.IN_REVIEW
        and repos
        and all(state is None or _is_draft(repo) for repo, state in zip(repos, states, strict=True))
        and _untried(orch.store, lead)
    ):
        return TEST
    if any(
        state == "open" or (repo["commits"] and state != "merged")
        for repo, state in zip(repos, states, strict=True)
    ):
        return LAND
    if (
        any(repo["uncommitted"] for repo in repos)
        or _unapplied(lead)
        or chat["state"] == chats.DONE
    ):
        return None
    return MARK_DONE


def _is_draft(repo: dict[str, Any]) -> bool:
    """Whether its pull request is an open draft: the profile opens those by itself."""
    pull = repo["pull_request"]
    return pull["state"] == "open" and pull["draft"]


def _untried(store: Store, lead: Agent) -> bool:
    """Whether the project has something to run, by the commands its owner confirmed, and they
    have not said of the chat's work that it is good."""
    if not run_commands.confirmed(store, lead.project or ""):
        return False
    rounds = [each for each in done_rounds.of_chat(store, lead.id) if each.by == done_rounds.TURN]
    if not rounds:
        return True
    last = rounds[-1]
    said = any(c["name"] == "owner" and c["state"] == done_rounds.PASSED for c in last.checks)
    return not (last.tried_at or said or last.outcome == done_rounds.LET)


def _unapplied(lead: Agent) -> bool:
    """Whether the chat's copy, in a folder without Git, has changes the folder has not."""
    if not lead.owns_copy or lead.project is None:
        return False
    try:
        return copies.changed(copies.of(lead.project, lead.id, lead.cwd)) > 0
    except copies.CopyError, OSError:
        return True  # not known: nothing to call finished
