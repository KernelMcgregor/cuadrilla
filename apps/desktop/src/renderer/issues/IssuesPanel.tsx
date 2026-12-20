// The Issues panel (spec item 8): a project's open issues, grouped by milestone or label and
// filtered, each with its task, the task's branch and its pull request. The issues and pull
// requests come from the main process (src/main/issues.ts, src/main/forge.ts); both are read
// again when the project or an agent's branch or status changes.

import { useEffect, useMemo, useState } from "react";

import type { PullsResult } from "../../main/forge";
import type { IssueDetailResult } from "../../main/assign";
import type { IssuesResult } from "../../main/issues";
import { CHECKS } from "../graph/GraphPanel";
import { useReveal } from "../layout/reveal";
import { selectAgent } from "../session/selection";
import { type FromIssue, NewTaskDialog } from "../tasks/NewTaskDialog";
import type { AgentView } from "../tasks/state";
import { statusOf } from "../tasks/tree";
import { useLiveState } from "../tasks/useLiveState";
import { type Filters, filterRows, type GroupBy, groupRows, type IssueRow, rowsOf } from "./issues";

const NO_FILTERS: Filters = { mine: false, ready: false, unblocked: false };

const FILTERS: { key: keyof Filters; label: string }[] = [
  { key: "mine", label: "Assigned to me" },
  { key: "ready", label: "Agent-ready" },
  { key: "unblocked", label: "Not blocked" },
];

export function IssuesPanel() {
  const { state, running } = useLiveState();
  const [chosen, setChosen] = useState<string | null>(null);
  const [issues, setIssues] = useState<IssuesResult | null>(null);
  const [pulls, setPulls] = useState<PullsResult | null>(null);
  const [groupBy, setGroupBy] = useState<GroupBy>("milestone");
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  // Assign to agent: the issue New task starts from, and what the last assignment said.
  const [assigning, setAssigning] = useState<FromIssue | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const projects = state?.projects ?? [];
  const project = projects.find((p) => p.name === chosen) ?? projects[0] ?? null;
  const archived = state?.archived ?? [];
  const agents = useMemo(
    () => (project ? project.agents.filter((agent) => !archived.includes(agent.id)) : []),
    [project, archived],
  );
  // What makes the issues worth reading again: the project, and its agents' branches and
  // statuses (a task started, or a pull request opened).
  const key = project
    ? [project.name, ...agents.map((a) => `${a.id}:${a.branch}:${a.status}`)].join("\n")
    : null;
  const projectName = project?.name ?? null;

  useEffect(() => {
    if (projectName === null) return;
    let cancelled = false;
    window.openfleet.git
      .issues(projectName)
      .then((result) => !cancelled && setIssues(result))
      .catch(
        (error: unknown) =>
          !cancelled &&
          setIssues({ ok: false, error: error instanceof Error ? error.message : String(error) }),
      );
    window.openfleet.git
      .pulls(projectName)
      .then((result) => !cancelled && setPulls(result))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [key, projectName]);

  if (state === null) return <p className="placeholder">Waiting for the service…</p>;
  if (project === null) return <p className="placeholder">No projects yet.</p>;

  const rows = issues?.ok ? rowsOf(issues.issues, agents, pulls?.ok ? pulls.pulls : []) : [];
  const me = issues?.ok ? issues.me : null;
  const groups = groupRows(filterRows(rows, filters, me), groupBy);

  // The issue is read again, for its text and whether an agent may take it now.
  async function assign(number: number) {
    setNotice(null);
    const name = project!.name;
    const result = await window.openfleet.git.issue(name, number).catch(
      (error: unknown): IssueDetailResult => ({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    if (result.ok) setAssigning({ project: name, issue: result.issue });
    else setNotice(result.error);
  }

  return (
    <div className="issues" data-stale={!running}>
      {assigning !== null && (
        <NewTaskDialog
          state={state}
          from={assigning}
          onClose={(said) => {
            setAssigning(null);
            if (said !== undefined) setNotice(said);
          }}
        />
      )}
      <div className="issues-bar">
        {projects.length > 1 && (
          <label>
            Project{" "}
            <select
              value={project.name}
              onChange={(event) => {
                setChosen(event.target.value);
                setIssues(null);
                setPulls(null);
              }}
            >
              {projects.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Group by{" "}
          <select value={groupBy} onChange={(event) => setGroupBy(event.target.value as GroupBy)}>
            <option value="milestone">Milestone</option>
            <option value="label">Label</option>
          </select>
        </label>
        {FILTERS.map(({ key: name, label }) => (
          <label key={name}>
            <input
              type="checkbox"
              checked={filters[name]}
              // Without the signed-in user, no issue is known to be assigned to me.
              disabled={name === "mine" && issues?.ok === true && me === null}
              onChange={(event) => setFilters({ ...filters, [name]: event.target.checked })}
            />{" "}
            {label}
          </label>
        ))}
      </div>
      {notice !== null && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {issues === null && <p className="placeholder">Reading the issues…</p>}
      {issues !== null && !issues.ok && <p className="notice">{issues.error}</p>}
      {issues?.ok && groups.length === 0 && (
        <p className="placeholder">
          {rows.length === 0 ? "No open issues." : "No issues match the filters."}
        </p>
      )}
      {groups.map((group) => (
        <section key={group.name} className="issue-group" aria-label={group.name}>
          <h3>{group.name}</h3>
          <ul>
            {group.rows.map((row) => (
              <IssueItem
                key={row.issue.number}
                row={row}
                onAssign={running ? () => void assign(row.issue.number) : null}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function IssueItem({
  row,
  onAssign,
}: {
  row: IssueRow;
  /** Null while the service isn't running. */
  onAssign: (() => void) | null;
}) {
  const reveal = useReveal();
  const { issue, task, pull } = row;
  const open = (agent: AgentView) => {
    selectAgent(agent.id);
    reveal("session");
  };
  return (
    <li className="issue" aria-label={`#${issue.number} ${issue.title}`}>
      <div className="issue-title">
        <span className="number">#{issue.number}</span> {issue.title}
      </div>
      <div className="issue-facts">
        {issue.labels.map((label) => (
          <span key={label} className="label">
            {label}
          </span>
        ))}
        {issue.blockedBy !== null && issue.blockedBy.length > 0 && (
          <span className="blocked">
            Blocked by {issue.blockedBy.map((number) => `#${number}`).join(", ")}
          </span>
        )}
        {task !== null && (
          <button
            type="button"
            className="agent-badge"
            aria-label={`Open ${task.name}'s session`}
            title={`${task.name} (${statusOf(task)})`}
            onClick={() => open(task)}
          >
            <span className="dot" data-testid="status" data-status={statusOf(task)} />
            {task.name}
          </button>
        )}
        {task?.branch && <span className="branch-name">{task.branch}</span>}
        {pull !== null && (
          <span className="pull" data-draft={pull.draft}>
            <span className="number" title={pull.title}>
              PR #{pull.number}
            </span>
            <span className="checks" data-checks={pull.checks} title={CHECKS[pull.checks]} />
          </span>
        )}
        {task === null && (
          <button
            type="button"
            className="assign"
            disabled={onAssign === null}
            onClick={() => onAssign?.()}
          >
            Assign to agent
          </button>
        )}
      </div>
    </li>
  );
}
