"""The orchestrator facade. The CLI, the MCP server and the dashboard all go through here.

Most methods are functions of the core modules bound here (see core/__init__.py)."""

from __future__ import annotations

import contextlib
import os
import sys
from pathlib import Path
from typing import Any

from . import (
    app_open,
    approvals,
    board,
    connections,
    decisions,
    desktop,
    devserver,
    git,
    messages,
    outside_changes,
    overnight,
    owner,
    plans,
    providers,
    step_runs,
    step_team,
    task_workflow,
    workflow_picks,
)
from . import workflows as workflow_files
from .core import (
    access,
    auto_pick,
    availability,
    boards,
    bus,
    chats,
    compaction,
    conflicts,
    connection_access,
    costs,
    delivery,
    diagram_views,
    dispatch,
    done_means,
    folders,
    grants,
    inbox,
    issue_actions,
    launcher,
    lifecycle,
    memories,
    new_pull,
    open_pr,
    outcome,
    pull_watch,
    quick_actions,
    reads,
    ready,
    repo_reads,
    role_editor,
    run_view,
    skill_editor,
    skill_list,
    steps,
    takeover,
    team_view,
    upgrade,
    views,
    workflow_editor,
    workflow_share,
)
from .core import archive as archiving
from .core import automation as automation_ops
from .core import branch_flow as flow_ops
from .core import code_view as code_views
from .core import commit_files as commit_ops
from .core import connections as connection_ops
from .core import devservers as dev_server_ops
from .core import diagrams as diagram_ops
from .core import env_files as env_file_ops
from .core import inventory as inventories
from .core import land as land_ops
from .core import ledger as ledgers
from .core import mcp as mcp_entries
from .core import move as move_ops
from .core import notices as notice_reads
from .core import overnight as overnight_ops
from .core import ports as port_ops
from .core import project_map as map_ops
from .core import run_commands as run_command_ops
from .core import setup as agent_setup
from .core import state as state_backups
from .core import usage as usages
from .core import worktree_setup as worktree_setup_ops
from .core.dispatch import ORCHESTRATOR_ID as ORCHESTRATOR_ID  # old import path
from .core.dispatch import slug as slug  # old import path
from .core.setup import cache_effect as cache_effect  # old import path
from .core.setup import cache_hint as cache_hint  # old import path
from .core.setup import next_message as next_message  # the move's words, for the CLI
from .core.views import context_view as context_view  # old import path
from .core.views import result_file as result_file  # old import path
from .core.views import run_usage as run_usage  # old import path
from .errors import ConfirmAgents as ConfirmAgents  # for the interfaces
from .errors import NeedsConfirmation as NeedsConfirmation  # old import path
from .errors import OrchestratorError
from .models import Agent, Project, Run
from .store import Store
from .timeline import agent_state as agent_state  # old import path
from .timeline import compaction_left as compaction_left  # old import path

# isort: split
# Kept for old import paths: the service no longer uses these itself.
from .core.dispatch import LEAD_ROLE as LEAD_ROLE
from .models import RunStatus as RunStatus
from .models import Usage as Usage
from .textfmt import kilo as kilo
from .timeline import AgentRuns as AgentRuns


class Orchestrator:
    def __init__(self, store: Store | None = None) -> None:
        self.store = store or Store()
        self.store.on_run_end = self.run_ended

    # -- projects ---------------------------------------------------------

    def add_project(
        self, path: str, name: str | None = None, default_provider: str | None = None
    ) -> Project:
        """Register a folder: the repository it is in, or, without Git, the folder itself
        (core/folders.py). `default_provider` must be usable here; None: the first
        usable one (with none usable, the first supported one; project_note says so)."""
        folder = Path(path).expanduser().resolve()
        if not folder.is_dir():
            raise OrchestratorError(f"{path} is not a folder")
        try:
            root = git.repository_of(folder)
            base_branch = git.current_branch(root) if root else ""
        except git.GitError as exc:
            raise OrchestratorError(str(exc)) from None
        root = root or folder
        name = slug(name or root.name)
        if self.store.get_project(name):
            raise OrchestratorError(f"project '{name}' already exists")
        try:
            chosen = availability.choose(default_provider).provider
        except availability.NoneUsable:  # registering needs no CLI; its agents do
            chosen = next(iter(providers.PROVIDERS))
        project = Project(name, str(root), base_branch, chosen)
        return self.store.add_project(project)

    def project_note(self, project: Project) -> str | None:
        """What a person should know about a project right after registering it."""
        notes = [availability.default_note(project.default_provider)]
        if self.project_refused(project):
            notes.append(folders.UNREADABLE.format(folder=project.path))
        elif not project.git and (repos := folders.repositories(project)):
            held = "a Git repository" if len(repos) == 1 else f"{len(repos)} Git repositories"
            notes.append(
                f"This folder holds {held}: {', '.join(str(repo['name']) for repo in repos)}. Each"
                " chat works in a worktree of each, on a branch of its own, and on a copy of the"
                " folder's other files."
            )
        elif not project.git:
            notes.append(
                "This folder has no Git: each chat works on a copy of it, and you apply its"
                " changes to the folder. No branches or pull requests."
            )
        elif not git.has_commits(project.path):
            notes.append(
                "This repository has no commits yet. The first agent that needs its own "
                "worktree creates an empty initial commit; worktree agents only see committed "
                "files, so commit existing work first, or let the project lead work in the "
                "main checkout."
            )
        return " ".join(note for note in notes if note) or None

    def set_default_provider(self, project: str, provider: str) -> Project:
        """Change the provider a project's new agents get; it must be usable here. Existing
        agents keep theirs (`set_provider` moves one)."""
        found = self.project(project)
        chosen = availability.choose(provider).provider
        self.store.set_default_provider(found.name, chosen)
        return self.project(found.name)

    def default_provider_note(self, project: Project) -> str | None:
        """After a change of the default: which agents keep another provider."""
        others = [
            agent.id
            for agent in self.store.list_agents(project.name)
            if agent.provider != project.default_provider
        ]
        if not others:
            return None
        return (
            f"{len(others)} existing agent(s) keep their provider ({', '.join(others)}); "
            f"new agents run on {project.default_provider}"
        )

    def project(self, name: str) -> Project:
        project = self.store.get_project(name)
        if project is None:
            known = ", ".join(p.name for p in self.store.list_projects()) or "none"
            raise OrchestratorError(f"unknown project '{name}' (registered: {known})")
        return project

    remove_project = archiving.remove_project  # with its archived agents and its board

    # -- agents -----------------------------------------------------------

    def agent(self, agent_id: str) -> Agent:
        agent = self.store.get_agent(agent_id)
        if agent is None:
            raise OrchestratorError(f"unknown agent '{agent_id}'")
        return agent

    # -- dispatch (core/dispatch.py) --------------------------------------

    create_agent = dispatch.create_agent
    send = dispatch.send
    spawn = dispatch.spawn
    lead = dispatch.lead
    orchestrator = dispatch.orchestrator
    withdraw = dispatch.withdraw
    replace_message = dispatch.replace_message
    role_schema = staticmethod(dispatch.role_schema)
    _cause = dispatch._cause
    _check_notify = staticmethod(dispatch._check_notify)
    _orchestrator_draft = staticmethod(dispatch._orchestrator_draft)
    _resolve_after = dispatch._resolve_after

    # -- compaction (core/compaction.py) ----------------------------------

    compact = compaction.compact

    def compact_prompt(self, agent: Agent, instructions: str | None) -> str:
        return compaction.compact_prompt(self.store, agent, instructions)

    def compact_refusal(self, agent: Agent) -> str | None:
        return compaction.compact_refusal(self.store, agent)

    def auto_compact(self, run_id: int) -> Run | None:
        return compaction.auto_compact(self.store, run_id, self._launch)

    def compaction_paused(
        self, agent: Agent, threshold: int | None = None
    ) -> tuple[int | None, int] | None:
        return compaction.compaction_paused(self.store, agent, threshold)

    def compaction_ended(self, run_id: int) -> None:
        compaction.compaction_ended(self.store, run_id)

    # -- runner processes (core/launcher.py) ------------------------------

    def _launch(self, run: Run) -> None:
        launcher.launch(self.store, run)

    stop = launcher.stop

    def stop_runs(self, agent_id: str) -> list[int]:
        """Stop every queued and running turn of an agent, and the checks of the work of a chat
        it leads; the ids of the turns (launcher.stop_runs)."""
        done_means.stop(self.store, self.agent(agent_id).id)
        return launcher.stop_runs(self, agent_id)

    _kill = staticmethod(launcher._kill)

    def run_ended(self, run_id: int, agent_id: str, recheck: bool = False) -> None:
        """Every path that ends a run calls this once it has ended (or was deleted): it
        queues the notifications that are due (see core/lifecycle.run_ended). Never raises:
        the caller is ending a run and must not fail because of this."""
        lifecycle.run_ended(self.store, run_id, agent_id, self._launch, recheck)

    # -- take-over (core/takeover.py) -------------------------------------

    take_over = takeover.take_over
    hand_back = takeover.hand_back

    # -- decisions (decisions.py) -----------------------------------------

    def request_decision(
        self, agent_id: str, question: Any, options: Any = None, recommendation: Any = None
    ) -> decisions.Decision | None:
        """Record an open decision of one question; or, when the owner has answered the same
        question in the agent's project, return that answered decision (ask_owner), None when
        only memory holds the answer."""
        asked = self.ask_owner(agent_id, [decisions.item(question, options, recommendation)])
        if asked.decision is not None:
            return asked.decision
        number = asked.earlier[0].decision
        return decisions.get(self.store, number) if number is not None else None

    def give_step_result(self, agent_id: str, result: str) -> dict[str, Any]:
        """Record the result the agent gives as its chat's current step's lead (the
        step_result tool; core/steps.py)."""
        try:
            return steps.give_result(self.store, self.agent(agent_id), result)
        except steps.StepError as exc:
            raise OrchestratorError(str(exc)) from None

    def pick_workflow(self, agent_id: str, workflow: str, why: str) -> dict[str, str]:
        """Record the workflow the lead of a chat on Auto picks (the pick_workflow tool;
        core/auto_pick.py)."""
        return auto_pick.pick(self.store, self.agent(agent_id), workflow, why)

    def picks_workflow(self, agent_id: str) -> bool:
        """Whether the agent leads a chat on Auto that has yet to pick its workflow."""
        return workflow_picks.picking(self.store, agent_id)

    def step_results(self, agent_id: str) -> list[str]:
        """The results the agent's current step declares; [] when it leads none."""
        agent = self.store.get_agent(agent_id)
        return steps.results_of(self.store, agent) if agent else []

    def runs_step_team(self, agent_id: str) -> bool:
        """Whether the agent runs a parallel step that lets it start agents, though no lead."""
        agent = self.store.get_agent(agent_id)
        return agent is not None and task_workflow.step_starts_agents(self.store, agent)

    def makes_agents(self, agent_id: str) -> bool:
        """Whether the agent leads a workflow's step that may make agents of its own."""
        sub = step_team.current(self.store, agent_id)
        return sub is not None and sub.own

    def ask_owner(
        self, agent_id: str, questions: Any, for_message: int | None = None
    ) -> decisions.Asked:
        """Record an open decision of the questions (a card: decisions.check_card), leaving
        out each one the owner has answered before in the agent's project (no re-asking);
        with none left, nothing is recorded. `for_message`: a team message the agent received
        and forwards; its sender gets the answer too (answer_decision)."""
        agent = self.agent(agent_id)
        if for_message:
            bus.forwardable(self, agent, for_message)
        try:
            return decisions.ask(self.store, agent, questions, for_message or None)
        except ValueError as exc:
            raise OrchestratorError(str(exc)) from None

    def withdraw_decision(self, decision_id: int, agent_id: str) -> decisions.Decision:
        """Withdraw an open decision for `agent_id` ("": the interactive session). The
        top-level orchestrator and the interactive session may withdraw any, a lead those
        of its project, every other agent only its own. A requester other than the caller
        is told with a user message, unless it is archived."""
        asked = decisions.get(self.store, decision_id)
        held = (step_runs.KIND, done_means.KIND)
        if asked is not None and asked.kind in held and asked.state == decisions.OPEN:
            raise OrchestratorError(
                f"decision #{decision_id} holds the chat's work until the owner answers it; it cannot"
                " be withdrawn"
            )
        caller = self.store.get_agent(agent_id) if agent_id else None
        everywhere = not agent_id or (caller is not None and caller.project is None)
        project = caller.project if caller and caller.project and self.is_lead(caller) else None
        try:
            decision = decisions.withdraw(self.store, decision_id, agent_id, project, everywhere)
        except ValueError as exc:
            raise OrchestratorError(str(exc)) from None
        requester = self.store.get_agent(decision.agent_id)
        if (
            decision.agent_id != agent_id
            and requester is not None
            and requester.id not in self.store.archived()
        ):  # tell it, as an answer is delivered; an archived agent is not woken for this
            with contextlib.suppress(OrchestratorError):  # removed meanwhile: still withdrawn
                self.send(requester.id, decisions.withdrawn_message(decision, agent_id))
        # A forwarded question (ask_owner's for_message): its asker waits for no answer.
        forwarded = messages.get(self.store, decision.for_message) if decision.for_message else None
        if forwarded is not None:
            with contextlib.suppress(OrchestratorError):
                bus.withdrawn(self, forwarded, decision.id)
        return decision

    def agent_decisions(self, agent_id: str) -> list[decisions.Decision]:
        """The decisions the agent asked for, open and closed, oldest first."""
        return decisions.asked_by(self.store, agent_id)

    def list_decisions(self, closed: bool = False) -> list[dict[str, Any]]:
        """Open decisions (with `closed` all), each with the requesting agent's display
        name, whether it is archived (an answer restores it) or gone, and what happens
        until it is answered (core/inbox.py)."""
        archived = self.store.archived()
        listed = []
        for decision in decisions.listing(self.store, closed):
            agent = self.store.get_agent(decision.agent_id)
            state = "gone" if agent is None else "archived" if agent.id in archived else None
            name = desktop.display_name(self.store, decision.agent_id)
            listed.append(
                {
                    **decision.to_dict(),
                    "agent_name": name,
                    "agent_state": state,
                    "without_answer": inbox.without_answer(self.store, decision, name),
                }
            )
        return listed

    def decision_plan(self, decision_id: int) -> dict[str, Any]:
        """A plan decision's plan and its earlier versions, as the owner reviews it."""
        try:
            return plans.view(self.store, decision_id)
        except ValueError as exc:
            raise OrchestratorError(str(exc)) from None

    def save_decision_plan(self, decision_id: int, text: Any) -> dict[str, Any]:
        """Save the owner's edits to an open plan decision's plan (Approve with my edits)."""
        try:
            return plans.save(self.store, decision_id, text)
        except ValueError as exc:
            raise OrchestratorError(str(exc)) from None

    def open_decisions(self) -> set[int]:
        """The numbers of the open decisions (one query)."""
        return {decision.id for decision in decisions.listing(self.store)}

    def answer_decision(
        self,
        decision_id: int,
        answer: Any,
        by: str | None = None,
        proof: str | None = None,
        version: str | None = None,
    ) -> dict[str, Any]:
        """Answer an open decision (an option number picks that option); the answer goes
        to the agent as a user message. A plan review's answer is checked and worded by
        plans.prepare, a memory card's by memories.prepare (which writes the entry). A
        question's answers are then proposed for memory (memories.propose_answers), unless
        `by` says who answered instead of the owner (overnight.BY). `proof`: what the caller
        gave of the owner's secret, which an answer for a workflow's step, to a request for
        approval or to one to sign in needs from a service that holds one (owner.py). `version`: of
        the card that was answered, a quick action's or a change's outside the code
        (outside_changes.py)."""
        asked = decisions.get(self.store, decision_id)
        owners = by == overnight.BY or owner.confirmed(proof)
        prepare = None
        if asked is not None and asked.kind == memories.KIND:

            def prepare(decision: decisions.Decision, agent: Agent, given: Any) -> Any:
                return memories.prepare(self, decision, agent, given)

        elif asked is not None and asked.kind == step_runs.KIND:
            if os.environ.get(devserver.TURN_ENV):  # the command line, run by an agent's turn
                raise OrchestratorError("only the owner answers for a workflow's step")
            if not owners:
                raise OrchestratorError(
                    f"only the owner answers for a workflow's step: {owner.IN_THE_APP}"
                )
            if isinstance(answer, list):  # the command line gives a list of answers
                if len(answer) != 1:
                    raise OrchestratorError("a step's question takes one answer")
                answer = answer[0]

            def prepare(decision: decisions.Decision, agent: Agent, given: Any) -> Any:
                return steps.prepare(self.store, decision, agent, given)

        elif asked is not None and asked.kind == done_means.KIND:
            if os.environ.get(devserver.TURN_ENV):  # the command line, run by an agent's turn
                raise OrchestratorError("only the owner says whether the work is done")
            if isinstance(answer, list):  # the command line gives a list of answers
                if len(answer) != 1:
                    raise OrchestratorError("this question takes one answer")
                answer = answer[0]

            def prepare(decision: decisions.Decision, agent: Agent, given: Any) -> Any:
                if decisions.choose(decision.options, given) == done_means.STOP:
                    return steps.prepare_stop(self.store, decision, agent)
                return done_means.prepare(self.store, decision, given, by)

        elif asked is not None and asked.kind == approvals.KIND:
            if os.environ.get(devserver.TURN_ENV):  # the command line, run by an agent's turn
                raise OrchestratorError("only the owner answers what an agent may do")
            if not owners:
                raise OrchestratorError(
                    f"only the owner answers what an agent may do: {owner.IN_THE_APP}"
                )
            if isinstance(answer, list):  # the command line gives a list of answers
                if len(answer) != 1:
                    raise OrchestratorError("a request for approval takes one answer")
                answer = answer[0]

            def prepare(decision: decisions.Decision, _: Agent, given: Any) -> Any:
                return approvals.prepare(decision, given, overnight=by == overnight.BY)

        elif asked is not None and asked.kind == outside_changes.KIND:
            if by != overnight.BY:
                open_pr.owner_only(proof)
            if isinstance(answer, list):  # the command line gives a list of answers
                if len(answer) != 1:
                    raise OrchestratorError("a change takes one answer")
                answer = answer[0]

            def prepare(decision: decisions.Decision, agent: Agent, given: Any) -> Any:
                by_night = by == overnight.BY
                return outside_changes.prepare(
                    self.store, decision, agent, given, version, by_night
                )

        elif asked is not None and asked.kind in decisions.ACTIONS:
            open_pr.owner_only(proof)
            if isinstance(answer, list):  # the command line gives a list of answers
                if len(answer) != 1:
                    raise OrchestratorError("a quick action takes one answer")
                answer = answer[0]
            confirm = (
                quick_actions.prepare
                if asked.kind == decisions.QUICK_ACTION
                else issue_actions.prepare
            )

            def prepare(decision: decisions.Decision, agent: Agent, given: Any) -> Any:
                return confirm(self, decision, agent, given, version)

        elif asked is not None and asked.kind == connections.KIND:
            if isinstance(answer, list):  # the command line gives a list of answers
                if len(answer) != 1:
                    raise OrchestratorError("a request to sign in takes one answer")
                answer = answer[0]
            if connection_ops.starts_sign_in(self, asked, answer, proof):
                # It stays open until the service is there again.
                return {"decision": asked.to_dict(), "agent_id": asked.agent_id, "run_id": None}
            prepare = connection_ops.prepare

        elif asked is not None and asked.kind == plans.KIND:
            if isinstance(answer, list):  # the command line gives a list of answers
                if len(answer) != 1:
                    raise OrchestratorError("a plan review takes one answer")
                answer = answer[0]

            def prepare(_: decisions.Decision, agent: Agent, given: Any) -> Any:
                return plans.prepare(self.store, agent, given)

        # A forwarded question (ask_owner's for_message): its asker gets the answer too.
        forwarded = messages.get(self.store, asked.for_message) if asked else None
        asker = self.store.get_agent(forwarded.sender_id) if forwarded else None
        note = f"Passed on to {asker.id} (its message {forwarded.id})." if asker else None
        if by == overnight.BY:
            note = " ".join(filter(None, (overnight.ANSWER_NOTE, note)))
        try:
            decision, run_id = decisions.answer(
                self.store,
                decision_id,
                answer,
                lambda agent_id, text: self.send(agent_id, text).id,
                prepare,
                note,
                by,
            )
        except ValueError as exc:
            raise OrchestratorError(str(exc)) from None
        if forwarded is not None and asker is not None:
            with contextlib.suppress(OrchestratorError):  # gone meanwhile: the lead has it
                bus.pass_on(self, forwarded, decisions.message(decision, decision.answers))
        if by is None:
            memories.propose_answers(self, decision)  # a question's answers, for memory
        if decision.kind == step_runs.KIND and run_id is None:
            steps.answered(self.store, decision.agent_id, self._launch)
        if decision.kind == done_means.KIND and run_id is None:
            lifecycle.answered(self.store, decision.agent_id, self._launch)
        return {"decision": decision.to_dict(), "agent_id": decision.agent_id, "run_id": run_id}

    def overnight(self) -> dict[str, Any]:
        """Overnight mode: on, started_at, until, and the unseen morning summary."""
        return overnight_ops.view(self)

    def start_overnight(self, until: str) -> dict[str, Any]:
        """Turn overnight mode on until `until` (overnight.until_of), or move its end."""
        try:
            overnight.start(self.store, overnight.until_of(until))
        except ValueError as exc:
            raise OrchestratorError(str(exc)) from None
        return self.overnight()

    def stop_overnight(self) -> dict[str, Any]:
        """Turn overnight mode off now, with its morning summary."""
        overnight_ops.stop(self)
        return self.overnight()

    def overnight_seen(self, window_id: int) -> dict[str, Any]:
        """Put a morning summary away."""
        if not overnight.seen(self.store, window_id):
            raise OrchestratorError(f"overnight mode has no ended time #{window_id}")
        return self.overnight()

    def overnight_tick(self) -> overnight.Window | None:
        """Overnight mode's tick (core/overnight.py): the window it ended, if any. Cards that
        waited too long run out with it, whether or not it is on."""
        try:
            connection_access.run_out(self)
        except Exception as exc:  # a locked database, say: the next tick tries again
            print(f"running out changes failed: {exc!r}", file=sys.stderr)
        return overnight_ops.tick(self, self._launch)

    def review_plan(
        self, reviewer_id: str, agent_id: str, choice: str, comments: str = ""
    ) -> dict[str, Any]:
        """A lead's answer to the plan of a worker it spawned with `plan` (plans.py): one of
        plans.CHOICES, with comments for Keep planning. Delivered as a message from the
        lead, so that the lead hears when the worker is done."""
        agent = self.agent(agent_id)
        lead = plans.reviewer(self.store, agent)
        if lead is None or lead.id != reviewer_id:
            raise OrchestratorError(f"you do not review the plans of {agent_id}")
        given = f"{choice}\n{comments}" if comments.strip() else choice
        try:
            run_id = plans.review(
                self.store,
                agent,
                given,
                f"your lead {reviewer_id}",
                lambda target, text: self.send(target, text, sender=reviewer_id).id,
            )
        except ValueError as exc:
            raise OrchestratorError(str(exc)) from None
        return {"agent_id": agent.id, "run_id": run_id}

    # -- messages (messages.py) -------------------------------------------

    def post_message(
        self,
        sender_id: str,
        recipient_id: str,
        body: Any,
        *,
        project: str | None = None,
        team_lead_id: str | None = None,
        attachment_path: str | None = None,
        mode: str = messages.QUEUED,
        contract: bool = False,
    ) -> messages.Message:
        try:
            return messages.add(
                self.store,
                sender_id=sender_id,
                recipient_id=recipient_id,
                body=body,
                project=project,
                team_lead_id=team_lead_id,
                attachment_path=attachment_path,
                mode=mode,
                contract=contract,
            )
        except ValueError as exc:
            raise OrchestratorError(str(exc)) from None

    def queue_message(self, agent_id: str, body: Any) -> messages.Message:
        """The owner's message to the agent, read at its next turn without starting one
        (core/delivery.py). Raises KeyError for an unknown agent."""
        agent = self.agent(agent_id)
        return self.post_message(
            messages.USER,
            agent.id,
            body,
            project=agent.project,
            team_lead_id=access.team_lead(self, agent),
        )

    def inbox(self, recipient_id: str) -> list[messages.Message]:
        return messages.undelivered(self.store, recipient_id)

    def mark_messages_delivered(self, message_ids: list[int], run_id: int) -> int:
        return messages.mark_delivered(self.store, message_ids, run_id)

    def withdraw_message(self, message_id: int, sender_id: str | None = None) -> bool:
        return messages.withdraw(self.store, message_id, sender_id)

    def team_messages(self, team_lead_id: str) -> list[messages.Message]:
        return messages.team_listing(self.store, team_lead_id)

    def agent_messages(self, agent_id: str) -> list[messages.Message]:
        """The latest messages the agent sent or received (its session), oldest first."""
        return messages.of_agent(self.store, agent_id, views.SESSION_MESSAGES)

    # -- the bus as agents use it (core/bus.py) ----------------------------

    def post_to_team(
        self,
        sender_id: str | None,
        recipient_id: str,
        body: Any,
        *,
        blocking: bool = False,
        attachment: str | None = None,
        contract: bool = False,
    ) -> messages.Message:
        return bus.post(
            self,
            sender_id,
            recipient_id,
            body,
            blocking=blocking,
            attachment=attachment,
            contract=contract,
        )

    def read_inbox(self, agent_id: str | None) -> list[messages.Message]:
        return bus.read_inbox(self, agent_id)

    def team_of(self, agent_id: str | None) -> list[dict[str, Any]]:
        return bus.team_view(self, agent_id)

    def team_lead_of(self, agent: Agent) -> str | None:
        """The lead whose team thread the agent's messages go to (access.team_lead)."""
        return access.team_lead(self, agent)

    def gets_lead_tools(self, agent: Agent) -> bool:
        """Whether the agent's MCP server keeps the lead tools (access.is_lead): an unreadable
        role does not. The facade's own `is_lead` (core/archive.py) counts one as a lead, so
        that archiving errs towards keeping."""
        return access.is_lead(self, agent)

    # -- task board (board.py) --------------------------------------------

    def board_items(self, project: str | None = None, state: str | None = None) -> list[board.Item]:
        """A project's items (None: every registered project's), optionally of one state.
        Removing a project deletes its items; those of a project removed by an older version
        are kept but not listed (registering it again brings them back)."""
        try:
            items = board.listing(self.store, project and self.project(project).name, state)
        except ValueError as exc:
            raise OrchestratorError(str(exc)) from None
        if project:
            return items
        known = {p.name for p in self.store.list_projects()}
        return [item for item in items if item.project in known]

    board_view = boards.linked_view  # every project's board at once (core/boards.py)

    def board_item(self, item_id: int) -> board.Item:
        try:
            return board.get(self.store, item_id)
        except ValueError as exc:
            raise OrchestratorError(str(exc)) from None

    board_detail = boards.linked_detail  # an item with its history and runs

    def add_board_item(
        self,
        project: str,
        title: Any,
        description: Any = "",
        state: Any = board.IDEA,
        agent_id: Any = None,
        branch: Any = None,
        actor: board.Actor | None = None,
    ) -> board.Item:
        """A new item, with its optional links; all of it is checked before it is stored.
        `actor` (here and below): who makes the change; None is the owner."""
        name = self.project(project).name
        try:
            return board.add(
                self.store, name, title, description, state, agent_id, branch, actor or board.OWNER
            )
        except ValueError as exc:
            raise OrchestratorError(str(exc)) from None

    def update_board_item(
        self, item_id: int, changes: dict[str, Any], actor: board.Actor | None = None
    ) -> board.Item:
        """Change title, description, state, agent_id or branch ("" clears a link)."""
        try:
            return board.update(self.store, item_id, changes, actor or board.OWNER)
        except ValueError as exc:
            raise OrchestratorError(str(exc)) from None

    def move_board_item(
        self, item_id: int, direction: str, actor: board.Actor | None = None
    ) -> board.Item:
        try:
            return board.move(self.store, item_id, direction, actor or board.OWNER)
        except ValueError as exc:
            raise OrchestratorError(str(exc)) from None

    def delete_board_item(self, item_id: int) -> board.Item:
        """Delete an item for good, with its history and links; the item as it was."""
        try:
            return board.delete(self.store, item_id)
        except ValueError as exc:
            raise OrchestratorError(str(exc)) from None

    place_board_item = boards.place_board_item  # into a state, before an item
    add_item_from_message = boards.add_item_from_message  # linked to its message
    link_decision = boards.link_decision  # a decision that blocks an item

    def dispatch_board(
        self, project: str, ids: Any = None, actor: board.Actor | None = None
    ) -> dict[str, Any]:
        """Send the project's ready items (with `ids`: only those of them that are still
        ready) to its lead as one user message (none: nothing is sent); they become
        in_progress and linked to the lead. An agent `actor` sends it as itself. `note` (only
        when there is one): the lead was created now on a fallback provider."""
        name = self.project(project).name
        if ids is not None and (not isinstance(ids, list) or not all(type(i) is int for i in ids)):
            raise OrchestratorError("ids must be a list of board item ids")
        ready = [item.id for item in board.listing(self.store, name, board.READY)]
        if not [i for i in ready if ids is None or i in ids]:
            return {"items": [], "agent_id": None, "run_id": None}
        items, lead, run_id = boards.to_lead(self, name, ids, actor or board.OWNER)
        sent = {"items": [item.to_dict() for item in items], "agent_id": lead.id, "run_id": run_id}
        return boards.noted(sent, lead)

    dispatch_items = boards.dispatch_items  # named items, any projects

    board_sync = boards.board_sync  # the throttled git pass; a merged item moves to done
    board_live = boards.board_live  # the items' agent and branch state, from the database

    # -- the supported harnesses and their availability (core/availability.py)

    provider_list = availability.provider_list
    model_list = availability.model_list  # every usable one's models as one list

    # -- workflow files (workflows.py) ----------------------------------

    def workflows(
        self, project: str | None = None
    ) -> tuple[list[workflow_files.Workflow], list[workflow_files.Problem]]:
        """Every workflow the lookup finds for `project` (or outside any project), and the
        files that failed to load."""
        return workflow_files.available(self.project(project).path if project else None)

    def workflow(self, name: str, project: str | None = None) -> workflow_files.Workflow:
        """The workflow `name` as the lookup resolves it, validated."""
        try:
            return workflow_files.find(name, self.project(project).path if project else None)
        except workflow_files.WorkflowError as exc:
            raise OrchestratorError(str(exc)) from None

    # the IDE's workflow editor (core/workflow_editor.py)
    workflow_list = workflow_editor.workflow_list
    workflow_schema = workflow_editor.workflow_schema
    workflow_check = workflow_editor.workflow_check
    workflow_save = workflow_editor.workflow_save

    # the IDE's Roles page (core/role_editor.py)
    role_list = role_editor.role_list
    role_save = role_editor.role_save

    # copying and importing workflows and roles (core/workflow_share.py)
    workflow_copy = workflow_share.workflow_copy
    workflow_import = workflow_share.workflow_import
    workflow_convert = workflow_share.workflow_convert

    # -- the skill registry with each skill's usage (core/skill_list.py) --

    skill_list = skill_list.skill_list

    # -- what shapes a project's agents, read from the disk (core/inventory.py) --

    inventory = inventories.inventory
    instruction_text = inventories.instruction_text

    # the IDE's skill editor (core/skill_editor.py)
    skill_text = skill_editor.skill_text
    skill_save = skill_editor.skill_save
    skill_copy = skill_editor.skill_copy

    # -- settings (core/setup.py) ----------------------------------------

    settings = agent_setup.stored_settings
    update_settings = agent_setup.update_settings
    set_switch = agent_setup.set_switch
    effective = agent_setup.effective
    inherited = agent_setup.inherited
    setup = agent_setup.setup
    set_overrides = agent_setup.set_overrides
    set_provider = agent_setup.set_provider
    _agent_or_orchestrator_draft = agent_setup._agent_or_orchestrator_draft

    # -- capabilities: listing, settings, an agent's own (core/grants.py) --

    capability_list = grants.capability_list
    set_capability = grants.set_capability
    agent_capabilities = grants.agent_capabilities
    set_agent_capabilities = grants.set_agent_capabilities

    # Diagrams: as Settings shows and switches it, and the lead's tool (core/diagrams.py)
    diagrams = diagram_ops.diagrams
    switch_diagrams = diagram_ops.switch_diagrams
    draws_diagrams = diagram_ops.draws_diagrams
    draw_diagram = diagram_ops.draw_diagram
    # What is drawn, for the desktop app: a chat's, and the project's map (core/diagram_views.py)
    chat_diagrams = diagram_views.chat_diagrams
    chat_diagram_page = diagram_views.chat_diagram_page
    project_map = diagram_views.project_map
    project_map_page = diagram_views.project_map_page
    map_drawn_at = staticmethod(diagram_views.map_drawn_at)
    # The map with its sources and its age, asked for, and the lead's tool (core/project_map.py)
    map_view = map_ops.map_view
    ask_map = map_ops.ask_map
    refresh_map = map_ops.refresh_map
    draw_map = map_ops.draw_map

    # -- MCP servers added in cuadrilla, each the capability mcp:<name> (core/mcp.py) --
    # Turning one on, off or back to inherit: set_capability / set_agent_capabilities.

    mcp_list = mcp_entries.listing
    mcp_show = mcp_entries.show
    mcp_add = mcp_entries.add
    mcp_remove = mcp_entries.remove
    mcp_set_key = mcp_entries.set_key
    mcp_remove_key = mcp_entries.remove_key
    mcp_login = connection_ops.mcp_login
    mcp_check = connection_ops.mcp_check

    # -- connections: the services a project uses (core/connections.py) --

    project_connections = connection_ops.project_connections
    project_connection = connection_ops.connection
    connect = connection_ops.connect
    check_connections = connection_ops.check_connections
    sign_in = connection_ops.sign_in
    cancel_sign_in = connection_ops.cancel_sign_in
    disconnect = connection_ops.disconnect
    signed_in_tick = connection_ops.signed_in_tick
    # What agents may do with each, and the changes they ask for (core/connection_access.py)
    set_connection = connection_access.set_connection
    look_at_tools = connection_access.look_at_tools
    has_connections = connection_access.has_connections
    describe_change = connection_access.describe_change

    # -- observation (core/views.py) --------------------------------------

    view = views.view
    _context = views._context
    run_history = views.run_history
    overview = views.overview
    wait_idle = views.wait_idle
    settled = views.settled
    wait = views.wait
    changes = views.changes

    # -- the code view of a worktree, read-only (core/code_view.py) -------

    code_changes = code_views.code_changes
    code_patch = code_views.code_patch
    code_commits = code_views.code_commits
    code_tree = code_views.code_tree
    code_file = code_views.code_file
    revert_file = code_views.revert_file

    # -- committing the files and hunks the owner chooses (core/commit_files.py) ------

    code_uncommitted = commit_ops.code_uncommitted
    code_hunks = commit_ops.code_hunks
    commit_files = commit_ops.commit_files

    # -- memory: user, project and private entries (core/memories.py) --------

    memory_list = memories.memory_list
    memory_entry = memories.memory_entry
    memory_add = memories.memory_add
    memory_edit = memories.memory_edit
    memory_validate = memories.memory_validate
    memory_move = memories.memory_move
    memory_remove = memories.memory_remove
    memory_read = memories.memory_read
    memory_received = memories.memory_received
    propose_memory = memories.propose_memory

    # -- dev servers per worktree, from .claude/launch.json (core/devservers.py) --

    dev_servers = dev_server_ops.dev_servers
    dev_server_start = dev_server_ops.dev_server_start
    dev_server_stop = dev_server_ops.dev_server_stop

    # -- each chat's ports, the servers on them, who holds one (core/ports.py) --

    chat_environment = port_ops.chat_environment
    detect_servers = port_ops.detect_servers
    running_servers = port_ops.running_servers
    port_holder = port_ops.port_holder

    # -- what a project runs to be tried, and what a chat needs to run it (core/run_commands.py) --

    project_commands = run_command_ops.project_commands
    confirm_project_commands = run_command_ops.confirm_project_commands
    commands_to_run = run_command_ops.commands_to_run

    # -- what sets up each new worktree, and how it went in a chat (core/worktree_setup.py) --

    project_setup = worktree_setup_ops.project_setup
    confirm_project_setup = worktree_setup_ops.confirm_project_setup
    chat_setup = worktree_setup_ops.chat_setup
    chat_setup_output = worktree_setup_ops.chat_setup_output
    answer_chat_setup = worktree_setup_ops.answer_chat_setup

    # -- which env files the worktrees get (core/env_files.py) --

    project_env_files = env_file_ops.project_env_files
    set_project_env_files = env_file_ops.set_project_env_files
    chat_env_files = env_file_ops.chat_env_files
    set_chat_env_files = env_file_ops.set_chat_env_files
    choose_env_file = env_file_ops.choose_env_file
    picks_env = env_file_ops.picks_env

    # -- automation profiles: defaults, projects, chats (core/automation.py) --

    automation_profile = automation_ops.automation_profile
    set_automation_profile = automation_ops.set_automation_profile

    # -- where chats start and land, and releases (core/branch_flow.py) --

    project_branch_flow = flow_ops.project_branch_flow
    set_branch_flow = flow_ops.set_branch_flow
    release = flow_ops.release

    # -- plain reads (core/reads.py) --------------------------------------

    projects = reads.projects
    agents = reads.agents
    get_agent = reads.get_agent
    agent_count = reads.agent_count
    archived_ids = reads.archived_ids
    reconcile = reads.reconcile
    active_runs = reads.active_runs
    running_count = reads.running_count
    get_run = reads.get_run
    run_kind = reads.run_kind
    get_usage = reads.get_usage
    total_spent = reads.total_spent
    get_event = reads.get_event
    events = reads.events

    # -- cost reports and budgets (core/costs.py) ---------------------------

    cost_report = costs.report
    budget_list = costs.budget_list
    set_budget = costs.set_budget
    remove_budget = costs.remove_budget

    # -- a period's usage (core/usage.py) ----------------------------------

    usage = usages.usage

    # -- the token ledger (core/ledger.py) ----------------------------------

    ledger = ledgers.ledger
    set_weekly_limit = ledgers.set_weekly_limit
    task_estimate = ledgers.task_estimate
    set_task_estimate = ledgers.set_task_estimate

    # -- notices: pages, cuadrilla's window and posting process (core/notices.py) --

    notices = notice_reads.notices
    page_notices = notice_reads.page_notices
    notice_cursor = notice_reads.notice_cursor
    claim_notice = notice_reads.claim_notice
    notice_step = notice_reads.notice_step
    release_notice = notice_reads.release_notice
    leave_waiting = notice_reads.leave_waiting
    hand_over_notice = notice_reads.hand_over_notice
    notice_backlog = notice_reads.notice_backlog
    worth_showing = notice_reads.worth_showing
    ingest_notices = notice_reads.ingest_notices
    notice_trace = notice_reads.notice_trace
    page_present = notice_reads.page_present

    # -- the dashboard window of `cuadrilla app` (app_open.py) ----------------

    # A second `cuadrilla app` asks the open window to come forward (and show a target); its page
    # gets the request with /api/state. No store: callable on the class.
    request_app_open = staticmethod(app_open.request)
    app_open_request = staticmethod(app_open.latest)

    # -- delivery (core/delivery.py, core/access.py) ----------------------

    wait_for_agents = delivery.wait_for_agents
    delivery_floor = delivery.delivery_floor
    mark_delivered = delivery.mark_delivered
    lineage = access.lineage

    # -- archive (core/archive.py) ----------------------------------------

    is_lead = archiving.is_lead
    unsaved = archiving.unsaved
    _held = archiving._held
    _check_held = archiving._check_held
    _archivable = archiving._archivable
    archive = archiving.archive
    restore = archiving.restore
    archive_safe = archiving.archive_safe
    auto_archive = archiving.auto_archive
    tidy = archiving.tidy
    remove = archiving.remove
    clean_up_task = archiving.clean_up_task
    delete_task = archiving.delete_task

    # -- chats: a folder's tasks as conversations (core/chats.py) ---------

    chat_list = chats.chat_list
    search_chats = chats.search_chats
    chat_record = chats.chat_record
    chat_checklists = chats.chat_checklists
    chat_team = team_view.chat_team
    chat_run = run_view.chat_run
    chat_checks = run_view.chat_checks
    chat_outcome = outcome.chat_outcome
    checking = chats.checking
    ready_to_test = ready.ready_to_test
    looks_good = ready.looks_good
    gate_file = run_view.gate_file
    workflow_runs = run_view.workflow_runs
    start_chat = chats.start_chat
    in_trial = chats.in_trial
    rename_chat = chats.rename_chat
    archive_chat = chats.archive_chat
    mark_chat_done = chats.mark_chat_done
    mark_chat_working = chats.mark_chat_working
    snooze_chat = chats.snooze_chat
    unsnooze_chat = chats.unsnooze_chat
    delete_chat = chats.delete_chat
    auto_done = chats.auto_done
    chat_lead = chats.chat_lead
    # its pull requests, opened by the owner (core/open_pr.py)
    pull_request_drafts = open_pr.pull_request_drafts
    open_pull_request = open_pr.open_pull_request
    mark_drafts_ready = open_pr.mark_drafts_ready
    # how their checks stand on the host, and the watch that looks (core/pull_watch.py)
    watch_pulls = pull_watch.watch_pulls
    pull_checks = pull_watch.pull_checks_now
    failed_log = pull_watch.failed_log
    # and those between any two branches, with no chat (core/new_pull.py)
    new_pull_options = new_pull.new_pull_options
    open_new_pull = new_pull.open_new_pull
    draft_new_pull = new_pull.draft_new_pull
    # and work moved between branches: merge, rebase, cherry-pick (core/move.py)
    branches = move_ops.branches
    move_plan = move_ops.move_plan
    move = move_ops.move
    # what a chat's lead does and reads in the owner's checkouts (core/quick_actions.py, repo_reads.py)
    quick_action = quick_actions.act
    retitle_quick_action = quick_actions.retitle
    # the issues a lead finds, files and changes (core/issue_actions.py)
    issue_action = issue_actions.act
    issue_asks = issue_actions.asks_for
    redraft_issue = issue_actions.redraft
    read_git = repo_reads.read_git
    # and where its work lands, by a merge or a push of the owner's (core/land.py)
    land_options = land_ops.land_options
    set_land_base = land_ops.set_land_base
    land = land_ops.land
    # the conflicts of the two, resolved in its worktree (core/conflicts.py)
    start_merge = conflicts.start_merge
    resolve_conflicts = conflicts.resolve_conflicts
    resolution = conflicts.resolution
    merge_over = conflicts.merge_over
    # in a folder without Git (core/folders.py)
    chat_snapshots = folders.chat_snapshots
    undo_file = folders.undo_file
    apply_chat = folders.apply_chat
    applied_files = folders.applied_files
    initialize_git = folders.initialize_git
    project_repositories = folders.project_repositories
    project_refused = folders.project_refused
    settle_chats = chats.settle_chats  # auto_done when it is due
    clear_worktrees = chats.clear_worktrees
    tidy_worktrees = chats.tidy_worktrees  # clear_worktrees when due, in a process

    # -- state: backup, list, restore (core/state.py) ---------------------

    backup_state = state_backups.backup
    list_backups = state_backups.listing
    restore_state = state_backups.restore

    # -- version and upgrades (core/upgrade.py) ---------------------------

    version_info = staticmethod(upgrade.version_info)
    check_release = staticmethod(upgrade.check)  # the only network call, and only on request
    prepare_upgrade = upgrade.prepare
