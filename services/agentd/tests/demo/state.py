"""The demo's service state: OpenTicker's chats written into a fresh orch.db, row by row, as the
service itself would have written them, so that the app shows the design's content without any
agent running.

What keeps the service from touching it (see each function):
- a working agent's turn is `running` with no process: nothing reconciles it (`pid` NULL) or
  starts it again, and its chat's workflow run counts as busy (core/steps.py `_busy`);
- every ended turn is `checked` (run_meta), so no turn's end is handled again, which would
  notify a parent with a turn of its own;
- no turn waits to start, and no workflow run of a chat at rest is `running`;
- finished workers are never archived (`archive_after_hours`), whatever the real clock says.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from agentd import done_rounds, workflows
from agentd.core import done_means
from agentd.models import Agent, Project
from agentd.store import Store

from . import repo


def ts(when: datetime) -> str:
    return when.isoformat(timespec="seconds")


@dataclass
class Seed:
    """A demo database being written: `at(minutes)` is the demo's moment less those minutes."""

    store: Store
    project: Project
    now: datetime
    _calls: int = 0
    runs: dict[str, list[int]] = field(default_factory=dict)

    def at(self, minutes: float) -> str:
        return ts(self.now - timedelta(minutes=minutes))

    def agent(
        self,
        id_: str,
        name: str,
        role: str,
        provider: str,
        model: str,
        cwd: Path,
        created: float,
        *,
        parent: str | None = None,
        branch: str | None = None,
        title: str | None = None,
        workflow: str | None = None,
        owned: list[str] | None = None,
        purpose: str | None = None,
    ) -> str:
        self.store.add_agent(
            Agent(
                id=id_,
                project=self.project.name,
                name=name,
                role=role,
                provider=provider,
                cwd=str(cwd),
                parent_id=parent,
                model=model,
                branch=branch,
                base_ref="main" if branch else None,
                created_at=self.at(created),
                owned_paths=json.dumps(owned) if owned else None,
                workflow=workflow,
                title=title,
                purpose=purpose,
            )
        )
        # Stamped with the real clock on insert; the demo's is its own.
        with self.store.transaction() as conn:
            conn.execute("UPDATE agents SET created_at = ? WHERE id = ?", (self.at(created), id_))
        return id_

    def run(
        self,
        agent: str,
        prompt: str,
        started: float,
        ended: float | None,
        *,
        result: str | None = None,
        cost: float | None = None,
        model: str | None = None,
        tokens: int = 0,
        sender: str | None = None,
    ) -> int:
        """A turn: running when `ended` is None, done otherwise, with its usage."""
        with self.store.transaction() as conn:
            run_id = Store.insert_run(conn, agent, prompt, sender=sender)
            status = "running" if ended is None else "done"
            conn.execute(
                "UPDATE runs SET status = ?, created_at = ?, started_at = ?, ended_at = ?,"
                " result = ?, cost_usd = ?, pid = NULL WHERE id = ?",
                (
                    status,
                    self.at(started),
                    self.at(started),
                    None if ended is None else self.at(ended),
                    result,
                    cost,
                    run_id,
                ),
            )
            conn.execute("UPDATE run_meta SET checked = 1 WHERE run_id = ?", (run_id,))
            if tokens or cost is not None:
                conn.execute(
                    "INSERT INTO run_usage (run_id, agent_id, input_tokens, output_tokens,"
                    " cache_read_tokens, cache_creation_tokens, cost_usd, model, created_at)"
                    " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        run_id,
                        agent,
                        tokens,
                        tokens // 8,
                        tokens * 6,
                        tokens // 2,
                        cost,
                        model,
                        self.at(started if ended is None else ended),
                    ),
                )
        self.runs.setdefault(agent, []).append(run_id)
        return run_id

    def record(
        self,
        chat: str,
        agent: str,
        run: int,
        minutes: float,
        kind: str,
        author: str,
        text: str,
        **more: Any,
    ) -> int:
        """One line of a chat's record (record.py), as the runner writes it."""
        columns = {
            "project": self.project.name,
            "chat_id": chat,
            "agent_id": agent,
            "run_id": run,
            "ts": self.at(minutes),
            "provider": more.pop("provider", "claude"),
            "kind": kind,
            "author": author,
            "text": text,
            **more,
        }
        names = ", ".join(columns)
        marks = ", ".join("?" for _ in columns)
        with self.store.transaction() as conn:
            cursor = conn.execute(
                f"INSERT INTO chat_record ({names}) VALUES ({marks})", tuple(columns.values())
            )
            row = cursor.lastrowid
            assert row is not None
        return row

    def call_id(self) -> str:
        self._calls += 1
        return f"toolu_demo{self._calls:03d}"

    def edit(
        self,
        chat: str,
        agent: str,
        run: int,
        minutes: float,
        tree: Path,
        path: str,
        provider: str = "claude",
        done: bool = True,
        since: str = "origin/main",
        within: str = "",
    ) -> None:
        """An edit card: the file's change in the agent's worktree, from `since`. `within`: the
        repository's directory in a workspace of several, before the path."""
        if done:
            diff = repo.git(tree, "diff", "--no-color", since, "--", path)
            if diff:
                body = diff[diff.index("@@") :] + "\n"
            else:  # a file new to the worktree, not added yet
                new = (tree / path).read_text().splitlines()
                body = f"@@ -0,0 +1,{len(new)} @@\n" + "".join(f"+{line}\n" for line in new)
            added = sum(1 for line in body.splitlines() if line.startswith("+"))
            removed = sum(1 for line in body.splitlines() if line.startswith("-"))
            change = {
                "path": within + path,
                "change": "update",
                "old_path": None,
                "added": added,
                "removed": removed,
                "diff": body,
                "truncated": False,
            }
        else:
            change = {
                "path": within + path,
                "change": "update",
                "old_path": None,
                "added": None,
                "removed": None,
                "diff": None,
                "truncated": False,
            }
        self.record(
            chat,
            agent,
            run,
            minutes,
            "edit",
            agent,
            json.dumps({"file_path": path}),
            provider=provider,
            tool="Edit" if provider == "claude" else "edit",
            call_id=self.call_id(),
            ok=1 if done else None,
            duration_ms=900 if done else None,
            edits=json.dumps([change]),
        )

    def commands(
        self, chat: str, agent: str, run: int, minutes: float, commands: list[tuple[str, str, str]]
    ) -> None:
        """A batch of commands, folded into one line: (kind, command, output) each."""
        batch = None
        for kind, command, output in commands:
            row = self.record(
                chat,
                agent,
                run,
                minutes,
                kind,
                agent,
                command,
                tool="Bash",
                call_id=self.call_id(),
                ok=1,
                exit_code=0,
                duration_ms=1800,
                output=output,
            )
            if batch is None:
                batch = row
            with self.store.transaction() as conn:
                conn.execute("UPDATE chat_record SET batch = ? WHERE id = ?", (batch, row))

    def message(
        self,
        chat: str,
        sender: str,
        recipient: str,
        run: int,
        minutes: float,
        body: str,
        contract: bool = False,
    ) -> None:
        """A message between agents: in the team's messages, delivered, and its line in the chat."""
        with self.store.transaction() as conn:
            cursor = conn.execute(
                "INSERT INTO messages (project, team_lead_id, sender_id, recipient_id, body, mode,"
                " contract_flag, created_at, delivered_run_id, delivered_at)"
                " VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?)",
                (
                    self.project.name,
                    chat,
                    sender,
                    recipient,
                    body,
                    int(contract),
                    self.at(minutes),
                    run,
                    self.at(minutes),
                ),
            )
            message_id = cursor.lastrowid
        self.record(
            chat,
            sender,
            run,
            minutes,
            "team",
            sender,
            body,
            recipient=recipient,
            message_id=message_id,
        )

    def checklist(self, agent: str, minutes: float, steps: list[tuple[str, str]]) -> None:
        rows = [
            {"key": str(i), "text": text, "state": state}
            for i, (text, state) in enumerate(steps, 1)
        ]
        with self.store.transaction() as conn:
            conn.execute(
                "INSERT INTO checklists (agent_id, run_id, session_id, updated_at, steps) VALUES (?, ?, NULL, ?, ?)",
                (agent, self.runs[agent][-1], self.at(minutes), json.dumps(rows)),
            )

    def repos(self, agent: str, branch: str, **repos: dict[str, Any]) -> None:
        """The repositories of the agent's workspace (repo_trees.py): `start`, `base` and what the
        service recorded of each."""
        for name, given in repos.items():
            row = {"base_ref": "main", "start": "0" * 40, "changed": 1, **given}
            row |= {"agent_id": agent, "name": name, "branch": branch}
            marks = ", ".join("?" for _ in row)
            with self.store.transaction() as conn:
                conn.execute(
                    f"INSERT INTO agent_repos ({', '.join(row)}) VALUES ({marks})",
                    tuple(row.values()),
                )

    def answered(self, run: int, answer: dict[str, Any]) -> None:
        """The turn ended with this structured answer, which it was asked for."""
        text = json.dumps(answer)
        with self.store.transaction() as conn:
            conn.execute(
                "UPDATE runs SET output_schema = ?, structured = ?, result = ? WHERE id = ?",
                ('{"type": "object"}', text, text, run),
            )

    def asks(self, agent: str, run: int, minutes: float, question: str, options: list[str]) -> None:
        """The agent asks the owner something, still open."""
        with self.store.transaction() as conn:
            conn.execute(
                "INSERT INTO decisions (agent_id, project, question, options, recommendation,"
                " state, created_at, run_id) VALUES (?, ?, ?, ?, ?, 'open', ?, ?)",
                (
                    agent,
                    self.project.name,
                    question,
                    json.dumps(options),
                    options[0],
                    self.at(minutes),
                    run,
                ),
            )

    def ready(self, chat: str, run: int, minutes: float) -> None:
        """Ready to test: after the lead's turn `run`, the work only waits for the owner's OK."""
        with self.store.transaction() as conn:
            decision = conn.execute(
                "INSERT INTO decisions (agent_id, project, question, options, state, created_at,"
                " kind) VALUES (?, ?, 'Is this done?', ?, 'open', ?, ?)",
                (
                    chat,
                    self.project.name,
                    json.dumps([done_means.OK]),
                    self.at(minutes),
                    done_means.KIND,
                ),
            ).lastrowid
            check = {"name": done_means.OWNER, "state": done_rounds.WAITING, "note": None}
            conn.execute(
                "INSERT INTO done_rounds (chat_id, run_id, by, attempt, tries, work, wants, checks,"
                " status, outcome, decision, started_at, ended_at)"
                " VALUES (?, ?, ?, 1, 1, '{}', ?, ?, ?, ?, ?, ?, ?)",
                (
                    chat,
                    run,
                    done_rounds.TURN,
                    json.dumps([done_means.OWNER]),
                    json.dumps([check]),
                    done_rounds.ASKED,
                    done_rounds.NEEDS_OK,
                    decision,
                    self.at(minutes),
                    self.at(minutes),
                ),
            )

    def passed(self, chat: str, run: int, minutes: float, commands: list[str]) -> None:
        """The checks after the lead's turn `run`: the project's commands, all of them passed."""
        checks = [
            {"name": "command", "text": text, "state": "passed", "note": None} for text in commands
        ]
        with self.store.transaction() as conn:
            conn.execute(
                "INSERT INTO done_rounds (chat_id, run_id, by, attempt, tries, work, wants, checks,"
                " status, outcome, started_at, ended_at) VALUES (?, ?, ?, 1, 1, '{}', '[]', ?, ?, ?, ?, ?)",
                (
                    chat,
                    run,
                    done_rounds.TURN,
                    json.dumps(checks),
                    done_rounds.ENDED,
                    done_rounds.PASSED,
                    self.at(minutes),
                    self.at(minutes),
                ),
            )

    def done(self, chat: str, minutes: float) -> None:
        """Marked done by the owner; after the chat's turns, which wake a chat."""
        with self.store.transaction() as conn:
            conn.execute(
                "INSERT INTO chat_states (chat_id, mark, marked_at, how) VALUES (?, 'done', ?, 'manual')",
                (chat, self.at(minutes)),
            )

    def workflow_run(
        self,
        chat: str,
        name: str,
        task: str,
        minutes: float,
        steps: list[tuple[str, str, float]],
        running: bool,
        verdict: tuple[str, str, str] | None = None,
    ) -> None:
        """The chat's workflow run: each step that started, (id, status, minutes ago). `verdict`:
        a step, the result its agent gave, and why the end then waits for you."""
        definition = workflows.find(name, self.project.path).data
        positions = {step["id"]: i for i, step in enumerate(definition["steps"])}
        with self.store.transaction() as conn:
            cursor = conn.execute(
                "INSERT INTO workflow_runs (chat_id, workflow, definition, task, provider, model, effort, status, created_at)"
                " VALUES (?, ?, ?, ?, 'claude', 'opus', 'high', ?, ?)",
                (
                    chat,
                    name,
                    json.dumps(definition),
                    task,
                    "running" if running else "done",
                    self.at(minutes),
                ),
            )
            run_id = cursor.lastrowid
            since = min(self.runs[chat])
            for step, status, ago in steps:
                conn.execute(
                    "INSERT INTO step_runs (workflow_run, step, position, status, started_at, ended_at,"
                    " since_run, outcome) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        run_id,
                        step,
                        positions[step],
                        status,
                        self.at(ago),
                        None if status == "running" else self.at(ago - 1),
                        since,
                        "approved" if "gate" in definition["steps"][positions[step]] else None,
                    ),
                )
            if verdict:
                step, result, why = verdict
                conn.execute(
                    "UPDATE step_runs SET result = ? WHERE workflow_run = ? AND step = ?",
                    (result, run_id, step),
                )
                conn.execute(
                    "INSERT INTO step_runs (workflow_run, step, position, status, why, started_at, since_run)"
                    " VALUES (?, 'end', ?, 'waiting', ?, ?, ?)",
                    (run_id, len(definition["steps"]), why, self.at(1), since),
                )


def database(home: Path) -> Store:
    home.mkdir(parents=True, exist_ok=True)
    return Store(home / "orch.db")
