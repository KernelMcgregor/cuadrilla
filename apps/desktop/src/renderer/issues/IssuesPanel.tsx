// The Issues panel (spec item 8): a project's open issues, grouped by milestone or label and
// filtered, each with its task, the task's branch and its pull request. The issues come from the
// project's repo host or the Linear team it picked here, and the pull requests from its repo
// host, both through the main process (src/main/issues.ts, src/main/forge.ts); both are read
// again when the project, its issue source or an agent's branch or status changes.

import { type FormEvent, useEffect, useMemo, useState } from "react";

import type { PullsResult } from "../../main/forge";
import type { IssueDetailResult } from "../../main/assign";
import { type IssueKey, issueLabel, isTeamKey } from "../../main/issueRules";
import type { IssuesResult } from "../../main/issues";
import type { IssueSource } from "../../main/issueSource";
import { Badge, Dot } from "../design/Badge";
import { CHECKS, CHECKS_TONE } from "../graph/GraphPanel";
import { useReveal } from "../layout/reveal";
import { selectAgent } from "../session/selection";
import { type FromIssue, NewTaskDialog } from "../tasks/NewTaskDialog";
import type { AgentView } from "../tasks/state";
import { statusOf, statusTone } from "../tasks/tree";
import { useLiveState } from "../tasks/useLiveState";
import { type Filters, filterRows, type GroupBy, groupRows, type IssueRow, rowsOf } from "./issues";

const NO_FILTERS: Filters = { mine: false, ready: false, unblocked: false };

const FILTERS: { key: keyof Filters; label: string }[] = [
  { key: "mine", label: "Assigned to me" },
  { key: "ready", label: "Agent-ready" },
  { key: "unblocked", label: "Not blocked" },
];

export function IssuesPanel() {
  const { state, running, starts } = useLiveState();
  const [chosen, setChosen] = useState<string | null>(null);
  const [issues, setIssues] = useState<IssuesResult | null>(null);
  const [pulls, setPulls] = useState<PullsResult | null>(null);
  const [groupBy, setGroupBy] = useState<GroupBy>("milestone");
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  // Assign to agent: the issue New task starts from, and what the last assignment said.
  const [assigning, setAssigning] = useState<FromIssue | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Counts the issue source's changes, so the issues are read again after one.
  const [sourceChanges, setSourceChanges] = useState(0);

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
  }, [key, projectName, sourceChanges]);

  if (state === null) return <p className="placeholder">Waiting for the service…</p>;
  if (project === null) return <p className="placeholder">No projects yet.</p>;

  const rows = issues?.ok ? rowsOf(issues.issues, agents, pulls?.ok ? pulls.pulls : []) : [];
  const me = issues?.ok ? issues.me : null;
  const groups = groupRows(filterRows(rows, filters, me), groupBy);

  // The issue is read again, for its text and whether an agent may take it now.
  async function assign(issueKey: IssueKey) {
    setNotice(null);
    const name = project!.name;
    const result = await window.openfleet.git.issue(name, issueKey).catch(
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
          starts={starts}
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
        <SourcePicker
          key={project.name}
          project={project.name}
          onChange={() => {
            setIssues(null);
            setSourceChanges((count) => count + 1);
          }}
          onError={setNotice}
        />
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
                key={row.issue.key}
                row={row}
                onAssign={running ? () => void assign(row.issue.key) : null}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** Where the project's issues come from: its repo's host, or a Linear team, kept by the main
 *  process for the project's repo. */
function SourcePicker({
  project,
  onChange,
  onError,
}: {
  project: string;
  /** Called once a new source is kept. */
  onChange: () => void;
  onError: (message: string) => void;
}) {
  const [kept, setKept] = useState<IssueSource | null>(null);
  const [linear, setLinear] = useState(false);
  const [team, setTeam] = useState("");

  useEffect(() => {
    let cancelled = false;
    window.openfleet.git
      .issueSource(project)
      .then((source) => {
        if (cancelled) return;
        setKept(source);
        setLinear(source.kind === "linear");
        setTeam(source.kind === "linear" ? source.team : "");
      })
      .catch(() => !cancelled && setKept({ kind: "host" }));
    return () => {
      cancelled = true;
    };
  }, [project]);

  async function keep(source: IssueSource) {
    try {
      await window.openfleet.git.setIssueSource(project, source);
      setKept(source);
      onChange();
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  }

  function useTeam(event: FormEvent) {
    event.preventDefault();
    const key = team.trim().toUpperCase();
    if (!isTeamKey(key)) {
      onError(`${key || "An empty key"} isn't a Linear team key, such as ENG.`);
      return;
    }
    setTeam(key);
    void keep({ kind: "linear", team: key });
  }

  if (kept === null) return null;
  const keptTeam = kept.kind === "linear" ? kept.team : null;
  return (
    <form className="issue-source" onSubmit={useTeam}>
      <label>
        Issues from{" "}
        <select
          value={linear ? "linear" : "host"}
          onChange={(event) => {
            const toLinear = event.target.value === "linear";
            setLinear(toLinear);
            if (!toLinear && kept.kind !== "host") void keep({ kind: "host" });
          }}
        >
          <option value="host">Repo host</option>
          <option value="linear">Linear</option>
        </select>
      </label>
      {linear && (
        <>
          <label>
            Team{" "}
            <input
              value={team}
              placeholder="ENG"
              size={6}
              onChange={(event) => setTeam(event.target.value)}
            />
          </label>
          <button type="submit" disabled={team.trim().toUpperCase() === keptTeam}>
            Use team
          </button>
        </>
      )}
    </form>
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
    <li className="issue" aria-label={`${issueLabel(issue.key)} ${issue.title}`}>
      <div className="issue-title">
        <span className="number">{issueLabel(issue.key)}</span> {issue.title}
      </div>
      <div className="issue-facts">
        {issue.labels.map((label) => (
          <Badge key={label}>{label}</Badge>
        ))}
        {issue.blockedBy !== null && issue.blockedBy.length > 0 && (
          <span className="blocked">
            Blocked by {issue.blockedBy.map(issueLabel).join(", ")}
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
            <Dot tone={statusTone(task)} data-testid="status" data-status={statusOf(task)} />
            {task.name}
          </button>
        )}
        {task?.branch && <span className="branch-name">{task.branch}</span>}
        {pull !== null && (
          <span className="pull" data-draft={pull.draft}>
            <span className="number" title={pull.title}>
              PR #{pull.number}
            </span>
            <Dot tone={CHECKS_TONE[pull.checks]} title={CHECKS[pull.checks]} />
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
