"""A task's workflow at run time (docs/workflows.md#at-run-time).

A task is a lead's team: the lead and the agents below it, up to the next lead. Its workflow
is the one recorded on the lead (`agents.workflow`), the built-in `default` when none is.
At the task's start the workflow's roles are written into the task folder,
`<lead cwd>/.agents/tasks/<lead id>/roles/<role>.md`, and the task's agents load their role
from there first (roles.load), so the workflow sets their model, effort, advisor, tools and
skills. A role file that is already there is kept: an edit to it sticks.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from . import (
    automation,
    branch_flow,
    commit_guard,
    config,
    diagram_lines,
    done_rounds,
    loadout,
    messages,
    overnight,
    plan_files,
    plan_first,
    repo_trees,
    roles,
    step_runs,
    step_team,
    workflow_picks,
    workflows,
)
from .models import Agent
from .store import Store

DEFAULT = "default"
BASE_ROLE = "worker"  # what a role only the workflow names (`hard-worker`) is based on
HARD_WORKER = "hard-worker"  # the stronger worker a lead may add for a hard slice
SHARED = "shared"  # `team.worktrees`: the task's workers share one worktree
SEPARATE = "separate"  # each has its own
ANSWER_FILE = "answer.md"  # the last answer of a step that sent the run back, in its history


def step_role(step: str) -> str:
    """The role in the task folder of the agent that runs the parallel step (core/steps.py)."""
    return f"step-{step}"


def is_lead(store: Store, agent: Agent) -> bool:
    """Whether the agent's role is a lead's; an unreadable role is not."""
    project = store.get_project(agent.project) if agent.project else None
    try:
        return roles.load(agent.role, project.path if project else None).lead
    except KeyError, ValueError, OSError, roles.SchemaError:  # fail closed
        return False


def leads_task(agent: Agent) -> bool:
    """Whether a lead was started for one task (a chat, core/chats.py): it has a title or a
    worktree of its own. The project's long-lived lead (dispatch.lead) has neither."""
    return agent.title is not None or agent.owns_worktree


def lead_of(store: Store, agent: Agent) -> Agent | None:
    """The lead of the agent's task: the agent itself when it is a lead, else the nearest
    lead above it in its project (None: it is in no task). Unlike access.team_lead, which
    the message bus uses, it stops at the project: the orchestrator above is no task's lead."""
    seen: set[str] = set()
    current: Agent | None = agent
    while current and current.project == agent.project and current.id not in seen:
        if is_lead(store, current):
            return current
        seen.add(current.id)
        current = store.get_agent(current.parent_id) if current.parent_id else None
    return None


def chat_lead(store: Store, agent_id: str) -> Agent | None:
    """The lead of the chat the agent is in: the top of its project's tree, started for one task
    (core/chats.leads); None: it is in no chat."""
    current, seen = store.get_agent(agent_id), {agent_id}
    while current and current.parent_id and current.parent_id not in seen:
        above = store.get_agent(current.parent_id)
        if above is None or above.project != current.project:
            break
        seen.add(above.id)
        current = above
    if current and current.project and leads_task(current) and is_lead(store, current):
        return current
    return None


def team_head(store: Store, agent: Agent) -> Agent | None:
    """Whose step rules the agents that `agent` starts, and counts them: the agent of a parallel
    step that has not ended when `agent` is it or is below it, else the task's lead (None: the
    agent is in no task). The task stays the lead's (`lead_of`): its workflow, roles and folder."""
    lead = lead_of(store, agent) if agent.project else None
    seen: set[str] = set()
    current: Agent | None = agent
    while lead and current and current.id != lead.id and current.id not in seen:
        if runs_parallel_step(store, current):
            return current
        seen.add(current.id)
        current = store.get_agent(current.parent_id) if current.parent_id else None
    return lead


def runs_parallel_step(store: Store, agent: Agent) -> bool:
    """Whether the agent runs a step of a parallel block that has not ended."""
    led = step_runs.led_by(store, agent.id)
    return led is not None and led[1].block is not None and led[1].status != step_runs.DONE


def step_starts_agents(store: Store, agent: Agent) -> bool:
    """Whether the agent runs a parallel step whose `sub_agents` let it start agents: it is no
    lead, but gets the tools to run them (mcp_server.STEP_TEAM_TOOLS)."""
    return runs_parallel_step(store, agent) and step_team.current(store, agent.id) is not None


def crew(store: Store, head: Agent) -> list[Agent]:
    """The agents that `head` (team_head) counts as its own: the task's members for its lead,
    the agents below it for a parallel step's agent. Not the review agent cuadrilla starts
    itself (core/done_review.py): it takes no place of the team's."""
    reviewers = done_rounds.reviewers(store)
    if lead_of(store, head) == head:
        return [agent for agent in members(store, head) if agent.id not in reviewers]
    agents = store.list_agents(head.project)
    below, found = {head.id}, True
    while found:
        found = False
        for agent in agents:
            if agent.parent_id in below and agent.id not in below:
                below.add(agent.id)
                found = True
    return [agent for agent in agents if agent.id in below and agent.id != head.id]


def workflow_name(store: Store, agent: Agent) -> str | None:
    """The name of the agent's task's workflow; None: the agent is in no task."""
    lead = lead_of(store, agent) if agent.project else None
    return (lead.workflow or DEFAULT) if lead else None


def roles_dir(store: Store, agent: Agent) -> Path | None:
    """The task folder's roles directory; None: the agent is in no task."""
    lead = lead_of(store, agent) if agent.project else None
    return task_dir(lead) / "roles" if lead else None


def task_dir(lead: Agent) -> Path:
    """The task folder of the task `lead` leads: its roles, plans and handed-over files."""
    return Path(lead.cwd) / ".agents" / "tasks" / lead.id


def role_of(store: Store, agent: Agent, project_path: str | None) -> roles.Role:
    """The agent's role, from its task's roles first. Raises KeyError for an unknown one,
    RoleFileError for one whose file cannot be used."""
    return roles.load(agent.role, project_path, roles_dir(store, agent))


SIBLINGS, TASK = "siblings", "task"  # messaging.scope


@dataclass(frozen=True)
class Messaging:
    """A task's message bus settings (`messaging`), within the bus's safe bounds."""

    cap_chars: int = messages.MAX_BODY
    blocking_budget: int = messages.BLOCKING_BUDGET
    scope: str = SIBLINGS
    digest: bool = True

    @classmethod
    def of(cls, data: dict[str, Any]) -> Messaging:
        """From a workflow's `messaging`, each value held within its bounds whatever the file
        says (the schema checks them too; these hold for a file it did not check)."""
        return cls(
            cap_chars=_within(data.get("cap_chars"), messages.MIN_BODY, messages.MAX_BODY),
            blocking_budget=_within(
                data.get("blocking_budget"), 0, messages.MAX_BLOCKING_BUDGET, cls.blocking_budget
            ),
            scope=TASK if data.get("scope") == TASK else SIBLINGS,
            digest=data.get("digest") is not False,
        )


def _within(value: Any, low: int, high: int, default: int | None = None) -> int:
    if not isinstance(value, int) or isinstance(value, bool):
        return high if default is None else default
    return min(max(value, low), high)


def messaging(store: Store, agent: Agent) -> Messaging:
    """The message bus settings of the agent's task: the bus's defaults outside a task, and
    when its workflow does not load (the lead's next turn says why)."""
    try:
        workflow = workflow_of(store, agent)
    except workflows.WorkflowError:
        return Messaging()
    return Messaging.of(workflow.messaging) if workflow else Messaging()


WAIT, ASSUME = "wait", "assume"  # gates.questions


@dataclass(frozen=True)
class Gates:
    """Where a task stops for the owner (`gates`). A workflow that names none still asks
    before a pull request, as the lead role does."""

    questions: str = WAIT
    plan: bool = False
    pr: bool = True

    @classmethod
    def of(cls, data: dict[str, Any]) -> Gates:
        return cls(
            questions=ASSUME if data.get("questions") == ASSUME else WAIT,
            plan=data.get("plan") is True,
            pr=data.get("pr") is not False,
        )


OVERNIGHT_GATES = Gates(questions=ASSUME, plan=False, pr=False)


def in_effect(store: Store, gates: Gates) -> Gates:
    """The gates a task stops at now: none while overnight mode is on (overnight.py), whose
    agents assume instead of waiting, plan without a review and open a pull request without
    asking; else the workflow's."""
    return OVERNIGHT_GATES if overnight.active(store) else gates


LEAD_COMMITS, WORKERS_COMMIT = "lead", "workers"  # finish.commits
CURATOR = "curator"


@dataclass(frozen=True)
class Finish:
    """How a task finishes (`finish`). A workflow that names none has its lead commit (spec
    principle 6), open a pull request and have the curator run."""

    commits: str = LEAD_COMMITS
    pr: bool = True
    curator: bool = True

    @classmethod
    def of(cls, data: dict[str, Any]) -> Finish:
        return cls(
            commits=WORKERS_COMMIT if data.get("commits") == WORKERS_COMMIT else LEAD_COMMITS,
            pr=data.get("pr") is not False,
            curator=data.get("curator") is not False,
        )


def finish_of(store: Store, agent: Agent) -> Finish:
    """The finish of the agent's task: the defaults outside a task, and when its workflow
    does not load (the lead's next turn says why)."""
    try:
        workflow = workflow_of(store, agent)
    except workflows.WorkflowError:
        return Finish()
    return Finish.of(workflow.finish) if workflow else Finish()


def profile_opens(store: Store, lead: Agent) -> bool:
    """Whether the chat's pull request and merge are its automation profile's
    (core/git_deliver.py): not while its workflow says it opens none (`finish.pr: false`, an end
    that delivers nothing), nor in a try of a workflow or a run the owner stopped, nor while its
    lead asks before it opens one itself (`gates.pr`)."""
    if (run := step_runs.latest(store, lead.id)) is not None:
        delivers = run.end["action"] in ("pull_request", "merge")
        return run.status == step_runs.DONE and delivers and not run.trial
    try:
        workflow = workflow_of(store, lead)
    except workflows.WorkflowError:
        return False
    if workflow is None or not Finish.of(workflow.finish).pr:
        return False
    return not in_effect(store, Gates.of(workflow.gates)).pr


def plan_dial(store: Store, agent: Agent) -> str:
    """Whether the agent plans first now, as its chat's profile says (plan_first.value): NO for
    any agent but a chat's lead and the agent of a parallel step, and before a chat on Auto has
    picked its workflow."""
    chat = chat_lead(store, agent.id)
    if chat is None or workflow_picks.picking(store, chat.id):
        return plan_first.NO
    team = None
    if agent.id == chat.id and step_runs.latest(store, chat.id) is None:
        try:
            team = workflow_of(store, chat)
        except workflows.WorkflowError:  # its turn says why
            return plan_first.NO
    dial = plan_first.value(store, agent, chat, team)
    # A worker's worktree: the lead judged its task small and went ahead, so no later answer of
    # its is a plan.
    if dial == plan_first.LARGE and agent.id == chat.id:
        below = [each for each in members(store, chat) if each.owns_worktree]
        return plan_first.NO if below else dial
    return dial


def start_planning(store: Store, agent: Agent) -> None:
    """As the agent's work starts: put it in plan review when the dial says always."""
    if agent.plan_state is None and plan_dial(store, agent) == plan_first.ALWAYS:
        store.set_plan_state(agent.id, plan_files.PLANNING)


def plans_by_answer(store: Store, agent: Agent) -> bool:
    """Whether the answer of the agent's turn is its plan, once it has a plan's sections: in plan
    review on a program that cannot hold a plan, and while it may judge its task large. Never for
    an agent outside a chat's own work."""
    if agent.plan_state is None:
        return plan_dial(store, agent) == plan_first.LARGE
    if plan_files.holds(agent.provider):
        return False
    chat = chat_lead(store, agent.id)
    return chat is not None and (chat.id == agent.id or runs_parallel_step(store, agent))


def plan_lines(store: Store, agent: Agent) -> list[str]:
    """In a step's brief: what the Plan first dial asks of its agent, or the plan it had
    approved."""
    said = plan_first.line(store, agent, plan_dial(store, agent))
    if said is None:
        return []
    after = " What this step hands over comes after that." if agent.plan_state else ""
    return [f"- Plan: {said}.{after}"]


OWNER_COMMITS = (
    "none, the owner commits this work: leave every change uncommitted, unless they ask you to"
    " commit"
)


COMMIT_MESSAGE = (
    f"- Commit messages: a subject of at most {commit_guard.SUBJECT} characters in the imperative"
    ' ("Add the export", not "Added the export"), a blank line, then a body that says why.'
    " Co-author lines stay at the end."
)


def owner_commits(store: Store, lead: Agent, workflow: workflows.Workflow) -> bool:
    """Whether the chat's profile leaves its commits to the owner. Work that is joined by its
    commits (worktrees of their own) is committed all the same."""
    chat = chat_lead(store, lead.id)
    if chat != lead or Finish.of(workflow.finish).commits != LEAD_COMMITS:
        return False
    if not (lead.owns_worktree or shares(store, lead, workflow)):
        return False
    profile = automation.resolve(store, lead.project, lead.id)
    return profile.value(automation.COMMIT) == "you"


def commits_refused(store: Store, agent: Agent) -> bool:
    """Whether the agent may not commit: its task's lead commits (`finish.commits: lead`)
    and it works in the lead's checkout or in one of the task's shared worktrees
    (task_worktrees), their owners included: the lead commits there with `git -C`. An
    agent in a worktree of its own commits there."""
    lead = lead_of(store, agent) if agent.project else None
    if lead is None or lead == agent or not has_git(store, agent):
        return False
    if step_runs.parallel_step(store, agent.id) is not None:  # its worktree joins by its commits
        return False
    if team_head(store, agent) != lead:  # below a parallel step's agent, in its worktree
        return False
    hosts = {host.cwd for host in task_worktrees(store, lead)}
    if agent.cwd != lead.cwd and agent.cwd not in hosts:
        return False
    return finish_of(store, agent).commits == LEAD_COMMITS


def has_git(store: Store, agent: Agent) -> bool:
    """Whether the agent's work is committed: its project is a Git repository, or its workspace
    has worktrees of the repositories in the project's folder."""
    project = store.get_project(agent.project) if agent.project else None
    return project is None or project.git or has_repos(store, agent)


def has_repos(store: Store, agent: Agent) -> bool:
    """Whether the agent works in a workspace of several repositories (repo_trees.py)."""
    return bool(repo_trees.read(store, agent))


def task_worktrees(store: Store, lead: Agent) -> list[Agent]:
    """The agents that own the shared worktrees of the lead's task, lead first: the one
    spawning joins (shared_worktree), and each archived owner before it while an unarchived
    agent of the task still works in its worktree (each was the task's worktree once). An
    owner after it has a worktree of its own. [] when the workflow shares none or no agent
    of it owns one yet."""
    project = store.get_project(lead.project) if lead.project else None
    archived = store.archived(lead.project)
    working = {agent.cwd for agent in [lead, *members(store, lead)] if agent.id not in archived}
    hosts = []
    for owner in worktree_owners(store, lead, project.path if project else None):
        if owner.id not in archived:
            return [*hosts, owner]
        if owner.cwd in working:
            hosts.append(owner)
    return hosts


def find(name: str, project_path: str | Path | None) -> workflows.Workflow:
    """The workflow `name` as a task without steps runs it: one lead and its team, which for a
    workflow with steps is its team view (workflows.as_team). One with steps and no lead role
    is refused: only a chat runs it, from its start (core/steps.py), and then its task's
    workflow is the one its run pinned (`of_lead`). Raises WorkflowError."""
    team = workflows.as_team(workflows.find(name, project_path))
    if team is None:
        raise workflows.WorkflowError(
            f"the workflow '{name}' has steps, which only a new chat runs, and no lead role to"
            " run as one team; choose another workflow"
        )
    return team


def of_lead(store: Store, lead: Agent, project_path: str | Path | None) -> workflows.Workflow:
    """The workflow the lead's task runs: the one its chat's run of a workflow with steps
    pinned when it started, else its own by name (`find`). Raises WorkflowError."""
    run = step_runs.latest(store, lead.id)
    if run is not None:
        return run.pinned()
    return find(lead.workflow or DEFAULT, project_path)


def workflow_of(store: Store, agent: Agent) -> workflows.Workflow | None:
    """The workflow of the agent's task; None: it is in no task. Raises WorkflowError."""
    lead = lead_of(store, agent) if agent.project else None
    if lead is None:
        return None
    project = store.get_project(agent.project) if agent.project else None
    return of_lead(store, lead, project.path if project else None)


def brief(store: Store, agent: Agent) -> str:
    """The system prompt section on the agent's task's workflow (`_brief`), and in a chat the
    skills that the owner's profile wins over: the agents read them too."""
    text = _brief(store, agent)
    lead = lead_of(store, agent) if text else None
    chat = chat_lead(store, lead.id) if lead else None
    if chat is None:
        return text
    lines = []
    if chat == agent and (workflow := workflow_of(store, agent)) is not None:
        lines += diagram_lines.lines(store, agent, workflow, plan_dial(store, agent))
    lines += [
        f"- Skills: do not follow the `{each.said.skill}` skill on"
        f" {automation.MATTERS[each.said.dial]}. The owner's settings hold instead."
        for each in automation.resolve(store, chat.project, chat.id).conflicts
        if each.profile_wins
    ]
    if project := store.get_project(chat.project or ""):
        lines += branch_flow.overruled_lines(store, project)
    return "\n".join([text, *lines])


def _brief(store: Store, agent: Agent) -> str:
    """The system prompt section on the agent's task's workflow: for its lead the gates and
    the finish; for the task's other agents how they ask (member_questions) and, for one that
    may not commit (commits_refused), that rule; "" for an agent in no task. Raises
    WorkflowError for a lead whose workflow does not load."""
    lead = lead_of(store, agent) if agent.project else None
    if lead is None:
        return ""
    led = step_runs.led_by(store, agent.id)
    if led is not None and led[1].block is not None:
        return parallel_brief(store, agent, lead, *led)
    if lead != agent:
        lines = [f"## Workflow `{lead.workflow or DEFAULT}`", member_questions(store, agent, lead)]
        if commits_refused(store, agent):
            lines.append(
                "- Commits: your lead commits this task's work. Leave your changes uncommitted"
                " and tell your lead they are ready."
            )
        return "\n".join(lines)
    workflow = workflow_of(store, agent)
    if workflow is None:
        return ""
    gates, finish = in_effect(store, Gates.of(workflow.gates)), Finish.of(workflow.finish)
    with_git = has_git(store, agent)
    if not with_git:
        finish = replace(finish, pr=False)
    questions = lead_questions(gates)
    if (run := step_runs.latest(store, agent.id)) is not None:
        return step_brief(store, agent, run, workflow, questions, with_git)
    free = (
        "your plan needs no approval: write it to"
        f" `./.agents/tasks/{agent.id}/plans/{agent.id}-plan.md`, then go ahead"
    )
    if gates.plan and plan_files.holds(agent.provider):
        plan = "your plan waits for the user's approval (plan mode)"
    else:
        said = plan_first.line(store, agent, plan_dial(store, agent))
        plan = free if said is None else said
        if said == plan_first.JUDGE:
            plan = f"{said}; {free}"
    if not finish.pr:
        pr = "this task opens none: report the checked work instead"
    elif gates.pr:
        pr = "before you open one, ask the user with request_decision and wait for the approval"
    elif chat_lead(store, agent.id) == agent:
        dial = automation.resolve(store, agent.project, agent.id).value(automation.PULL_REQUEST)
        pr = (
            "none, the owner opens it: report the checked work"
            if dial == "you"
            else f"open none yourself: {config.PROJECT_NAME} opens it once the task is done"
        )
    else:
        pr = "open it when the work is checked, without asking"
    commits = (
        "none, this folder is not a Git repository: leave the task's work in your copy of it,"
        " and the user applies it to the folder"
        if not with_git
        else OWNER_COMMITS
        if owner_commits(store, agent, workflow)
        else lead_commits(store, agent, workflow)
        if finish.commits == LEAD_COMMITS
        else "each agent commits its own work"
    )
    if not finish.curator:
        curator = "this task runs no curator"
    elif finish.pr:
        # Its `.knowledge/` notes need a branch: the task's, before the pull request is merged.
        curator = (
            f"once the work is done and before you open the pull request, spawn the `{CURATOR}`"
            " with what the task learned, and commit its changes: its notes go in the pull"
            " request"
        )
    else:
        curator = f"once the task is done, spawn the `{CURATOR}` with what the task learned"
    return (
        f"## Workflow `{workflow.name}`\n"
        f"- Questions before planning: {questions}.\n"
        f"- Plan: {plan}.\n"
        f"- Team: {team_line(workflow, with_git, has_repos(store, agent))}.\n"
        f"- Commits: {commits}.\n"
        + (f"{COMMIT_MESSAGE}\n" if with_git else "")
        + f"- Pull request: {pr}.\n"
        f"- Knowledge base: {curator}."
    )


def lead_questions(gates: Gates) -> str:
    """A lead's Questions line: whether it waits for the owner's answers (`gates.questions`)."""
    return (
        "first check your memory, `.knowledge/` and the earlier answers (below, when there"
        " are any), and ask only what they leave open; "
    ) + (
        "ask the user what the plan needs with request_decision and wait for the answers"
        if gates.questions == WAIT
        else "do not wait for answers: decide, and write each assumption you made under"
        " `## Questions and answers` in your plan"
    )


TASK_CHARS = 20_000  # of the chat's task, in a step's brief


def step_brief(
    store: Store,
    lead: Agent,
    run: step_runs.WorkflowRun,
    workflow: workflows.Workflow,
    questions: str,
    with_git: bool,
) -> str:
    """The `## Workflow` section of a chat's lead in a run of a workflow with steps: the
    current step's job, the chat's task, what earlier steps handed over and what this one
    hands over. Every turn of the step has it, so a new session needs nothing else."""
    step = step_runs.current(store, run.id)
    if run.status != step_runs.RUNNING or step is None:
        return (
            f"## Workflow `{run.workflow}`\n"
            f"- Its run has ended ({run.status}): do what the owner asks. Open no pull request"
            " and merge nothing unless they ask."
            + (f"\n- Commits: {OWNER_COMMITS}." if owner_commits(store, lead, workflow) else "")
        )
    definition = run.definition_of(step)
    if "agent" not in definition:
        return pause_brief(run, step)
    lines = [
        f"## Workflow `{run.workflow}`: step `{step.step}` ({run.place(step)})",
        "You lead this step in a session of its own: earlier steps hand over through files,"
        " not through this conversation, and the next step starts with a new one.",
        *_step_lines(store, run, step, f"./.agents/tasks/{lead.id}"),
        *plan_lines(store, lead),
    ]
    sub = step_team.current(store, lead.id)
    commits = (
        "none, this folder is not a Git repository: leave the work in your copy of it"
        if not with_git
        else OWNER_COMMITS
        if owner_commits(store, lead, workflow)
        else lead_commits(store, lead, workflow)
        if Finish.of(workflow.finish).commits == LEAD_COMMITS
        else "each agent commits its own work"
    )
    lines += [
        f"- Questions: {questions}.",
        *_starts_lines(sub),
        f"- Team: {step_team_line(workflow, sub, with_git, has_repos(store, lead))}.",
        f"- Commits: {commits}.",
        *([COMMIT_MESSAGE] if with_git else []),
        "- Pull request and merging into the base branch: none in this step; the workflow's end"
        " does what it says.",
        "- When the step's work is done and handed over, end your turn: the next step starts"
        " by itself.",
    ]
    return "\n".join(lines)


def pause_brief(run: step_runs.WorkflowRun, step: step_runs.StepRun) -> str:
    """The `## Workflow` section of a chat's lead that gets a message while the run is at a gate
    or at parallel steps: the lead has no step then."""
    definition = run.definition_of(step)
    if "gate" in definition:
        where = f"waits at the gate `{step.step}` for the owner's approval, which they give there"
    elif "end" in definition:
        action = definition["end"]["action"].replace("_", " ")
        where = f"is at its end ({action}), which is checked and carried out without you"
    else:
        names = ", ".join(f"`{inner['id']}`" for inner in definition["parallel"]["steps"])
        where = f"runs the parallel steps {names}, each with an agent of its own"
    return (
        f"## Workflow `{run.workflow}`: `{step.step}`\n"
        f"- The workflow {where}. You lead no step now: answer what you are asked, change no"
        " files and start no agents. The next step starts by itself."
    )


def parallel_brief(
    store: Store,
    agent: Agent,
    lead: Agent,
    run: step_runs.WorkflowRun,
    step: step_runs.StepRun,
) -> str:
    """The `## Workflow` section of the agent of a parallel step."""
    block = run.steps[step.position]
    beside = [f"`{s['id']}`" for s in block["parallel"]["steps"] if s["id"] != step.step]
    first = block["parallel"].get("wait") == "first"
    if has_repos(store, agent):
        where, merged = "a workspace", "branches are merged in each repository"
        commits = (
            "commit your work on your branch in each repository you changed before you end; leave"
            " nothing there uncommitted."
        )
    elif has_git(store, agent):
        where, merged = "a worktree", "branches are merged"
        commits = "commit your work on your branch before you end; leave nothing uncommitted."
    else:
        where, merged = "a copy of the folder", "copies are joined"
        commits = "none, this folder is not a Git repository: what your copy changed is your work."
    taken = (
        "The first step whose work passes is taken, and the others stop."
        if first
        else f"The steps' {merged} once all are done, so keep to your part."
    )
    lines = [
        f"## Workflow `{run.workflow}`: parallel step `{step.step}`",
        f"You do this step at the same time as {', '.join(beside)}, each in {where} of its own"
        " that starts from the chat's work.",
        *_step_lines(store, run, step, str(task_dir(lead))),
        *plan_lines(store, agent),
        member_questions(store, agent, lead),
        *_parallel_team_lines(store, agent),
        f"- Commits: {commits} {taken}",
        *([COMMIT_MESSAGE] if has_git(store, agent) else []),
        "- Pull request and merging: none in this step.",
        "- When the step's work is done and handed over, end your turn.",
    ]
    return "\n".join(lines)


def _step_lines(
    store: Store, run: step_runs.WorkflowRun, step: step_runs.StepRun, folder: str
) -> list[str]:
    """What a step's agent is told of the work: the chat's task, its job, why the run came back
    to it, what the other steps handed over and what it hands over. `folder`: the task folder, as
    the agent reaches it."""
    definition = run.definition_of(step)
    task = run.task if len(run.task) <= TASK_CHARS else run.task[:TASK_CHARS] + "\n[cut]"
    lines = [
        "- The chat's task, as the owner gave it:",
        "",
        *(f"> {line}" for line in task.splitlines()),
        "",
    ]
    if "instructions" in definition["agent"]:
        lines.append(f"- Your job in this step: {definition['agent']['instructions']}")
    rows = step_runs.steps_of(store, run.id)
    lines += _why_back(run, rows, step, folder)
    done = {row.step: row for row in rows if row.status == step_runs.DONE and row.id != step.id}
    for name, row in done.items():
        handed = run.definition_of(row)
        output = handed.get("output")
        given = f"; its result: `{row.result}`" if row.result else ""
        if "parallel" in handed:
            taken = f": the work of `{row.result}` was taken" if row.result else ""
            lines.append(f"- The parallel steps of `{name}` joined in the task's worktree{taken}.")
        elif output:
            lines.append(f"- Step `{name}` handed over `{folder}/{output}`: read it{given}.")
        elif given:
            lines.append(f"- Step `{name}` is done{given}.")
    if definition["agent"].get("read_only"):
        lines.append(
            "- This step is read-only: change no file of the work, and have no agent of yours"
            " change one. The worktrees are checked when the step ends, and a change fails it."
        )
    if output := definition.get("output"):
        lines.append(
            f"- Hand over: write `{folder}/{output}` before you end; the next steps read it."
        )
    if results := definition.get("results"):
        lines.append(
            f"- Result: before you end, give one of {', '.join(f'`{r}`' for r in results)} with"
            " the step_result tool. It is read as data, never from your text."
        )
    return lines


def _why_back(
    run: step_runs.WorkflowRun,
    rows: list[step_runs.StepRun],
    step: step_runs.StepRun,
    folder: str,
) -> list[str]:
    """In a round after the run went back: what sent it back, and what it found."""
    back = step_runs.sent_back(rows, step)
    source = step_runs.sender(rows, back) if back else None
    if back is None or source is None:
        return []
    definition = run.definition_of(source)
    if "gate" in definition:
        if source.note is None:
            return [f"- The owner sent the work back at the gate `{source.step}`: improve it."]
        said = [f"> {line}" for line in source.note.splitlines()]
        start = f"- The owner sent the work back at the gate `{source.step}`, saying:"
        return [start, "", *said, ""]
    before = [row for row in rows if row.id <= back.id]
    number = step_runs.rounds(before, source.position)
    most = definition["loop"]["max_rounds"]
    lines = [
        f"- This is round {number} of the loop at step `{source.step}` (at most {max(most, number)}):"
        f" it goes on because {source.note}."
    ]
    if "agent" in definition:
        lines.append(
            f"- What step `{source.step}` said last round is in"
            f" `{folder}/history/{source.id}/{ANSWER_FILE}`: read it."
        )
    return lines


def lead_commits(store: Store, lead: Agent, workflow: workflows.Workflow) -> str:
    """The lead's Commits line under `finish.commits: lead` (commits_refused): in a shared
    task whose worktree is not the lead's, it commits there with `git -C`."""
    if not shares(store, lead, workflow) or lead.owns_worktree:
        return "you commit the task's work; the agents in your worktree may not"
    hosts = task_worktrees(store, lead)
    if len(hosts) > 1:
        where = " or ".join(f"`git -C {host.cwd}`" for host in hosts)
        return (
            f"you commit the task's work, in the task's worktrees with {where}; the agents in"
            " them may not"
        )
    where = (
        f"`git -C {hosts[0].cwd}`"
        if hosts
        else "`git -C` and its path (the first worker you start creates it)"
    )
    return (
        f"you commit the task's work, in the task's worktree with {where}; the agents in it may not"
    )


def member_questions(store: Store, agent: Agent, lead: Agent) -> str:
    """The Questions line of a task agent that is not its lead: it asks its parent (the lead,
    usually), which answers or forwards the question to the owner; `gates.questions` says
    whether it waits for the answer. A workflow that does not load: it waits."""
    try:
        workflow = workflow_of(store, agent)
        gate = in_effect(store, Gates.of(workflow.gates) if workflow else Gates()).questions
    except workflows.WorkflowError:
        gate = in_effect(store, Gates()).questions
    parent = agent.parent_id or lead.id
    whom = f"your lead `{parent}`" if parent == lead.id else f"your parent `{parent}`"
    then = (
        "then end your turn: the answer starts your next one"
        if gate == WAIT
        else "do not wait for the answer: go on with the assumption you would make, and name"
        " it in your result"
    )
    return (
        f"- Questions: first check your memory and `.knowledge/`; ask {whom} with a blocking"
        f" post_message what they leave open, all in one message; {then}."
    )


def _starts_lines(sub: step_team.SubAgents | None) -> list[str]:
    """In a step's brief: which agents its lead may start (check_team enforces it)."""
    if sub is None:
        return []
    saved = ", ".join(f"`{role}`" for role in sub.roles)
    own = (
        "agents you make yourself with make_agent, whose `instructions` say what the agent is and"
        " how it works. They are kept in the chat, and the agent has your program, tools and"
        " paths, never more"
    )
    if not sub.own:
        which = f"only the saved roles {saved}"
    elif saved:
        which = f"the saved roles {saved}, and {own}"
    else:
        which = f"no saved role, only {own}"
    return [f"- Agents you may start, whatever your role says: {which}."]


def _parallel_team_lines(store: Store, agent: Agent) -> list[str]:
    """In a parallel step's brief, when its `sub_agents` let its agent start agents: which, how
    many at once, and where they work (check_team and worker_host apply it)."""
    sub = step_team.current(store, agent.id)
    if sub is None:
        return []
    try:
        workflow = workflow_of(store, agent)
    except workflows.WorkflowError:
        workflow = None
    team = workflow.team if workflow else {}
    limit = sub.max_at_once if sub.max_at_once is not None else team.get("max_subagents")
    count = f"at most {limit} sub-agents at once" if limit is not None else "no limit on sub-agents"
    separate = (sub.worktrees or team.get("worktrees")) == SEPARATE
    if separate and has_repos(store, agent):
        where = (
            "each gets a workspace of its own, with a branch in each repository from the last"
            " commit of yours, so commit first; a reviewer or tester checks one with"
            " share_worktree_with. Merge the branches you keep into your worktrees before you end:"
            " only yours join the chat's work"
        )
    elif separate and not has_git(store, agent):
        where = (
            "each gets a copy of your copy of the folder; a reviewer or tester checks one with"
            " share_worktree_with. Bring the changes you keep into your copy before you end: only"
            " yours joins the chat's work"
        )
    elif separate:
        where = (
            "each gets a worktree and branch of its own, from the last commit of yours, so commit"
            " first; a reviewer or tester checks one with share_worktree_with. Merge the branches"
            " you keep into your worktree before you end: only yours joins the chat's work"
        )
    elif not has_git(store, agent):
        where = "they share your copy of the folder, so give them slices whose files do not overlap"
    else:
        where = (
            "they share your worktree: spawn_agent starts each one in it, so give them slices"
            " whose files do not overlap, and see that their work is committed before you end"
        )
    return [*_starts_lines(sub), f"- Team: {count}; {where}."]


def step_team_line(
    workflow: workflows.Workflow,
    sub: step_team.SubAgents | None,
    with_git: bool,
    repos: bool = False,
) -> str:
    """team_line for a step's lead: with what its `sub_agents` say in place of `team`."""
    if sub is None:
        return team_line(workflow, with_git, repos)
    team = dict(workflow.team)
    if sub.max_at_once is not None:
        team["max_subagents"] = sub.max_at_once
    if sub.worktrees is not None:
        team["worktrees"] = sub.worktrees
    line = team_line(
        replace(workflow, team=team),
        with_git,
        repos,
        hard_slices=HARD_WORKER in sub.roles or not team.get("hard_slice_worker", True),
    )
    if (
        with_git
        and not repos
        and sub.worktrees == SEPARATE
        and workflow.team.get("worktrees") == SHARED
    ):
        line += (
            ". Each starts from the last commit of the task's worktree, so commit there first;"
            " before there is one, the first worker's becomes it. Merge the branches you keep into"
            " the task's worktree before you end: the next steps see only that one"
        )
    return line


def team_line(
    workflow: workflows.Workflow,
    with_git: bool = True,
    repos: bool = False,
    hard_slices: bool = True,
) -> str:
    """The lead's brief on its `team` limits (check_team enforces them) and worktrees
    (shared_worktree applies them). `repos`: in a workspace of several repositories (has_repos).
    `hard_slices`: whether to say who takes a hard slice."""
    limit = workflow.team.get("max_subagents")
    count = f"at most {limit} sub-agents at once" if limit is not None else "no limit on sub-agents"
    if workflow.team.get("hard_slice_worker", True):
        model = workflow.roles.get(HARD_WORKER, {}).get("model")
        slices = f"a hard slice may go to `{HARD_WORKER}`" + (f" ({model})" if model else "")
    else:
        worker = workflow.roles.get(BASE_ROLE, {}).get("model") or "the worker's model"
        slices = f"no hard-slice worker: every worker runs {worker}"
    if repos and workflow.team.get("worktrees") == SHARED:
        worktrees = (
            "workers share your workspace, so give them slices whose files do not overlap, such as"
            " one repository each"
        )
    elif repos:
        worktrees = (
            "each worker gets a workspace of its own, with a branch in each repository from the"
            " last commit of yours, so commit first; a reviewer or tester checks one with"
            " share_worktree_with. Merge the branches you keep into your worktrees: only yours are"
            " the task's"
        )
    elif not with_git and workflow.team.get("worktrees") == SHARED:
        worktrees = (
            "workers share your copy of the folder, so give them slices whose files do not overlap"
        )
    elif not with_git:
        worktrees = (
            "each worker gets a copy of your copy of the folder; a reviewer or tester checks one"
            " with share_worktree_with. Only your own copy is applied to the folder: bring into"
            " it the changes you keep"
        )
    elif workflow.team.get("worktrees") == SHARED:
        worktrees = (
            "workers share the task's worktree: spawn_agent starts each one in it (the first"
            " creates it), so give them slices whose files do not overlap"
        )
    else:
        worktrees = (
            "each worker gets its own worktree and branch; a reviewer or tester checks one"
            " with share_worktree_with"
        )
    return "; ".join([count, *([slices] if hard_slices else []), worktrees])


def shares(store: Store, lead: Agent, workflow: workflows.Workflow) -> bool:
    """Whether the lead's task has a worktree its agents share: its workflow's `team` says so,
    or the `sub_agents` of the step it is in."""
    if workflow.team.get("worktrees") == SHARED:
        return True
    sub = step_team.current(store, lead.id)
    return sub is not None and sub.worktrees == SHARED


def worker_host(store: Store, parent: Agent, project_path: str | None) -> Agent | None:
    """The agent whose worktree a new sub-agent of `parent` joins when its lead names none
    (shared_worktree), the agent of a parallel step's own for those it starts; None in a step
    whose agents each get their own."""
    if _separate(store, parent):
        return None
    head = _step_agent(store, parent)
    return head or shared_worktree(store, parent, project_path)


def worker_base(store: Store, parent: Agent, project_path: str | None) -> str | None:
    """The branch the worktree of a new sub-agent of `parent` starts from, in a step whose agents
    each get their own beside the task's shared one, or beside a parallel step's: that one's.
    None: as in any other task."""
    if not _separate(store, parent):
        return None
    host = _step_agent(store, parent) or shared_worktree(store, parent, project_path)
    return host.branch if host and Path(host.cwd).is_dir() else None


def _step_agent(store: Store, parent: Agent) -> Agent | None:
    """The agent of the parallel step `parent` is in (team_head); None: it is in none."""
    head = team_head(store, parent) if parent.project else None
    return head if head and lead_of(store, head) != head else None


def _separate(store: Store, parent: Agent) -> bool:
    head = team_head(store, parent) if parent.project else None
    sub = step_team.current(store, head.id) if head else None
    return sub is not None and sub.worktrees == SEPARATE


def shared_worktree(store: Store, parent: Agent, project_path: str | None) -> Agent | None:
    """The agent whose worktree a new sub-agent of `parent` joins: in a task whose workflow
    shares its worktree (`team.worktrees: shared`), the first of the task's agents, its lead
    first, that owns one and is not archived; a sub-lead's worktree is its own task's, not
    this one's. None outside such a task, or before any of its agents owns a worktree (the
    new one creates it). A workflow that does not load: None."""
    lead = lead_of(store, parent) if parent.project else None
    if lead is None:
        return None
    archived = store.archived(lead.project)
    owners = worktree_owners(store, lead, project_path)
    return next((owner for owner in owners if owner.id not in archived), None)


def worktree_owners(store: Store, lead: Agent, project_path: str | None) -> list[Agent]:
    """The agents of the lead's task, lead first, archived or not, that own a worktree of it
    (a sub-lead's is its own task's), when they share the task's worktree (`shares`); []
    otherwise, and for a workflow that does not load."""
    try:
        workflow = of_lead(store, lead, project_path)
    except workflows.WorkflowError:
        return []
    if not shares(store, lead, workflow):
        return []
    return [
        agent
        for agent in [lead, *members(store, lead)]
        if agent.owns_worktree and (agent == lead or not is_lead(store, agent))
    ]


def task_agents(store: Store, agent: Agent) -> list[Agent]:
    """Every agent of the agent's task: its lead and the agents started inside it (members),
    the agent itself not."""
    lead = lead_of(store, agent) if agent.project else None
    if lead is None:
        return []
    return [other for other in [lead, *members(store, lead)] if other.id != agent.id]


def check_team(
    store: Store,
    parent: Agent,
    role: str,
    model: str | None,
    project_path: str | None,
    made: bool = False,
) -> None:
    """Refuse a sub-agent that `parent`'s task's workflow does not allow (`team`): one past
    `max_subagents` running at once, or, without `hard_slice_worker`, a `hard-worker` or a
    model stronger than the workflow's worker. In a step with `sub_agents`, those say which
    agents and how many at once. `made`: an agent with instructions its lead wrote, which only
    such a step starts. Raises ValueError with the reason, and workflows.WorkflowError for a
    workflow that does not load."""
    lead = lead_of(store, parent) if parent.project else None
    head = team_head(store, parent) if lead else None
    sub = step_team.current(store, head.id) if head else None
    if made and sub is None:
        raise ValueError(
            "only a workflow's step whose `sub_agents` may be its own makes agents: start a"
            " saved role with spawn_agent"
        )
    if lead is None or head is None:
        return
    if sub is not None:
        if why := sub.refusal(role, made):
            raise ValueError(why)
        check_room(store, head)
    workflow = of_lead(store, lead, project_path)
    name = workflow.name
    team = workflow.team
    limit = team.get("max_subagents")
    running = sorted(agent.id for agent in crew(store, head) if store.active_runs(agent.id))
    in_step = sub is not None and sub.max_at_once is not None  # checked above
    if not in_step and limit is not None and len(running) >= limit:
        raise ValueError(
            f"the task's workflow '{name}' runs at most {limit} sub-agents at once, and"
            f" {len(running)} are running ({', '.join(running)}): wait for one to finish, or"
            " give the work to an idle one with send_message"
        )
    if role == CURATOR and not Finish.of(workflow.finish).curator:
        raise ValueError(f"the task's workflow '{name}' runs no curator (finish.curator: false)")
    if team.get("hard_slice_worker", True):
        return
    if role == HARD_WORKER:
        raise ValueError(
            f"the task's workflow '{name}' allows no hard-slice worker: spawn a worker"
        )
    worker = workflow.roles.get(BASE_ROLE, {}).get("model")
    if model and worker and (workflows.rank(model) or 0) > (workflows.rank(worker) or 0):
        raise ValueError(
            f"the task's workflow '{name}' allows no hard-slice worker, so no model stronger"
            f" than its worker's ({worker}): leave the model out, or use {worker}"
        )


STARTING_SECONDS = 60  # a new agent's first turn is queued well within this


def check_room(store: Store, parent: Agent, starting: str | None = None) -> None:
    """In a step with `max_at_once`, refuse one more running agent past it; `starting`: the agent
    that would run, when it is there already. A new agent counts before its first turn is queued,
    so with the write lock held (Store.transaction) no other call can take the same place.
    Raises ValueError."""
    head = team_head(store, parent) if parent.project else None
    sub = step_team.current(store, head.id) if head else None
    if head is None or sub is None or sub.max_at_once is None:
        return
    running = sorted(
        agent.id
        for agent in crew(store, head)
        if agent.id != starting and (store.active_runs(agent.id) or _starting(store, agent))
    )
    if len(running) >= sub.max_at_once:
        raise ValueError(
            f"the step '{sub.step}' runs at most {sub.max_at_once} agents at once, and"
            f" {len(running)} are running ({', '.join(running)}): wait for one to finish"
        )


def _starting(store: Store, agent: Agent) -> bool:
    age = datetime.now(UTC) - datetime.fromisoformat(agent.created_at)
    return age.total_seconds() < STARTING_SECONDS and not store.runs_of(agent.id)


def check_message(store: Store, sender: Agent, agent: Agent) -> None:
    """Refuse a message by which a lead would set an idle agent of its task to work that its step
    may not start (step_team.py), or one too many at once. An agent that another step's lead made
    has what that lead had, so no other step uses it. A new agent was checked when it was created
    (check_team), and one with a turn already only gets another. Raises ValueError."""
    sub = step_team.current(store, sender.id)
    made = agent.role.startswith(roles.MADE)
    if (sub is None and not made) or agent not in crew(store, sender):
        return
    if store.active_runs(agent.id) or not store.runs_of(agent.id):
        return
    if made and (sub is None or not agent.role.startswith(roles.made_name(sub.step, ""))):
        raise ValueError(
            f"'{agent.id}' was made by the lead of another step, with that step's access: start"
            " another agent"
        )
    if sub is not None and (why := sub.refusal(agent.role, made)):
        raise ValueError(why)
    check_room(store, sender, agent.id)


def members(store: Store, lead: Agent) -> list[Agent]:
    """The task's sub-agents: the agents started inside it, other leads' included (not their
    own agents)."""
    return [
        agent
        for agent in store.list_agents(lead.project)
        if agent.parent_id
        and (parent := store.get_agent(agent.parent_id)) is not None
        and lead_of(store, parent) == lead
    ]


def generate(workflow: workflows.Workflow, folder: Path, project_path: str | None) -> list[Path]:
    """Write the workflow's roles that are not in `folder` yet; return the files written.
    Raises KeyError when a role's base role is unknown."""
    written = []
    for name, spec in workflow.roles.items():
        path = folder / f"{name}.md"
        if path.exists():
            continue
        try:
            base = roles.load(name, project_path)
        except KeyError:
            base = roles.load(BASE_ROLE, project_path)
        folder.mkdir(parents=True, exist_ok=True)
        path.write_text(render(base, spec, workflow.name), encoding="utf-8")
        written.append(path)
    return written


def render(base: roles.Role, spec: dict, workflow_name: str) -> str:
    """A role file: the base role with the workflow role's values in its front matter. The
    file no longer says where the role came from, so what a repository's own role may not
    grant (loadout.GRANTS) is left out here."""
    declared = {
        key: value
        for key, value in base.loadout.items()
        if not (base.from_project and loadout.grant_of(key, value))
    }
    meta = {
        "description": base.description,
        "lead": "true" if base.lead else None,
        "worktree": None if base.worktree else "false",
        "provider": base.provider,
        "model": spec.get("model", base.model),
        "effort": spec.get("effort", base.effort),
        "advisor": spec.get("advisor", base.advisor),
        **declared,
        "owns": None if base.owns is None else ", ".join(base.owns),
        "skills": ",".join(spec.get("skills", base.skills)) or None,
        "output_schema": base.output_schema or "none",
        "workflow": workflow_name,
    }
    if "tools" in spec:
        meta["tools"] = ",".join(spec["tools"])
    header = "\n".join(f"{key}: {value}" for key, value in meta.items() if value is not None)
    return f"---\n{header}\n---\n{base.prompt}\n"
