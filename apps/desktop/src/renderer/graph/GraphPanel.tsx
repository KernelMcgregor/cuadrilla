// The Graph panel: a project's commits drawn with react-git-log, each agent's badge at the head
// of the branch it works on, and its branches with how far ahead and behind the base they are
// and their open pull requests. The graph and the pull requests come from the main process
// (src/main/git.ts, src/main/forge.ts); both are read again when the project or an agent's
// branch or status changes, which is when commits land, after a Fetch, Pull or Push, and the
// pull requests also when one changes on the host (src/main/pullSync.ts). The Source control
// view shows it beside its sidebar (src/renderer/source/SourcePanel.tsx).

import { GitLog, type CustomTableRow } from "@tomplum/react-git-log";
import { useEffect, useMemo, useRef, useState } from "react";

import type { PullsResult, PullSummary } from "../../main/forge";
import type { GitGraph } from "../../main/git";
import { useDark } from "../design/appearance";
import { Dot, type Tone } from "../design/Badge";
import { useReveal } from "../layout/reveal";
import { selectAgent } from "../session/selection";
import { useGitChanges } from "../source/changed";
import type { AgentView } from "../tasks/state";
import { statusOf, statusTone } from "../tasks/tree";
import { useLiveState } from "../tasks/useLiveState";
import { type BranchRow, branchRows, headsByCommit, toEntries } from "./overlay";

/** The last graph read, kept when a later read fails, and the last read's error. */
interface Read {
  graph: GitGraph | null;
  error: string | null;
}

const UNREAD: Read = { graph: null, error: null };

/** `repo`: the folder's repository to draw, when it holds several; the panel is keyed by it. */
export function GraphPanel({ repo }: { repo?: string }) {
  const { state, running } = useLiveState();
  const [chosen, setChosen] = useState<string | null>(null);
  const [read, setRead] = useState<Read>(UNREAD);
  const [pulls, setPulls] = useState<PullsResult | null>(null);

  const projects = state?.projects ?? [];
  const project = projects.find((p) => p.name === chosen) ?? projects[0] ?? null;
  const archived = state?.archived ?? [];
  const agents = useMemo(
    () => (project ? project.agents.filter((agent) => !archived.includes(agent.id)) : []),
    [project, archived],
  );
  // What makes the graph worth reading again: the project, and its agents' branches and statuses.
  const key = project
    ? [project.name, ...agents.map((a) => `${a.id}:${a.branch}:${a.status}`)].join("\n")
    : null;
  const projectName = project?.name ?? null;
  const changes = useGitChanges();

  useEffect(() => {
    if (projectName === null) return;
    let cancelled = false;
    window.openfleet.git
      .graph(projectName, repo)
      .then((graph) => !cancelled && setRead({ graph, error: null }))
      .catch(
        (error: unknown) =>
          !cancelled &&
          setRead((last) => ({
            graph: last.graph,
            error: error instanceof Error ? error.message : String(error),
          })),
      );
    // The pull requests come on their own: a host that is slow or out of reach holds up nothing.
    window.openfleet.git
      .pulls(projectName, repo)
      .then((result) => !cancelled && setPulls(result))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [key, projectName, repo, changes]);

  useEffect(() => {
    if (projectName === null) return;
    let cancelled = false;
    const stop = window.openfleet.git.onPullsChanged(() => {
      window.openfleet.git
        .pulls(projectName, repo)
        // What is shown stays when nobody asked and it can't be read.
        .then((result) => !cancelled && result.ok && setPulls(result))
        .catch(() => {});
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [projectName, repo]);

  if (state === null) return <p className="placeholder">Waiting for the service…</p>;
  if (project === null) return <p className="placeholder">No projects yet.</p>;

  return (
    <div className="graph" data-stale={!running}>
      {!running && <p className="stale">The service is not running; this may be out of date.</p>}
      {projects.length > 1 && (
        <label className="graph-bar">
          Project{" "}
          <select
            value={project.name}
            onChange={(event) => {
              setChosen(event.target.value);
              setRead(UNREAD);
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
      {read.graph === null && read.error === null && (
        <p className="placeholder">Reading the graph…</p>
      )}
      {read.error !== null && (
        <p className="error" role="alert">
          {read.error}
        </p>
      )}
      {pulls !== null && !pulls.ok && <p className="placeholder">{pulls.error}</p>}
      {read.graph !== null && (
        <Graph
          project={project.name}
          graph={read.graph}
          agents={agents}
          archived={archived}
          pulls={pulls?.ok ? pulls.pulls : []}
        />
      )}
    </div>
  );
}

function Graph({
  project,
  graph,
  agents,
  archived,
  pulls,
}: {
  project: string;
  graph: GitGraph;
  agents: AgentView[];
  archived: string[];
  pulls: PullSummary[];
}) {
  const dark = useDark();
  const reveal = useReveal();
  const rows = branchRows(graph, agents, archived);
  const heads = headsByCommit(rows);
  const entries = useMemo(() => toEntries(graph), [graph]);
  const open = (agent: AgentView) => {
    selectAgent(agent.id);
    reveal("chat");
  };

  const drawing = useDecoration();

  const row: CustomTableRow = ({ commit }) => (
    <div className="commit" data-commit={commit.hash}>
      <span className="message">{commit.message}</span>
      {(heads.get(commit.hash) ?? []).map(({ branch, agents: working }) => (
        <span key={branch.name} className="head">
          <span className="branch-name">{branch.name}</span>
          {working.map((agent) => (
            <button
              key={agent.id}
              type="button"
              className="agent-badge"
              aria-label={`Open ${agent.name}'s session`}
              title={`${agent.name} (${agent.role}, ${statusOf(agent)})`}
              onClick={() => open(agent)}
            >
              <Dot
                tone={statusTone(agent)}
                data-testid="status"
                data-status={statusOf(agent)}
              />
              {agent.name}
            </button>
          ))}
        </span>
      ))}
    </div>
  );

  return (
    <>
      {rows
        .filter((r) => r.farBehind)
        .map(({ branch }) => (
          <p key={branch.name} className="warning" role="alert">
            {branch.name} is {branch.behind} commits behind {graph.base}. Merge {graph.base} into
            it.
          </p>
        ))}
      {graph.truncated && (
        <p className="placeholder">Only the latest {graph.commits.length} commits are shown.</p>
      )}
      <ul className="branches" aria-label={`Branches of ${project}`}>
        {rows.map((r) => (
          <BranchItem
            key={r.branch.name}
            row={r}
            base={graph.base}
            pull={pulls.find((pull) => pull.branch === r.branch.name)}
          />
        ))}
      </ul>
      <div className="graph-log" ref={drawing}>
        <GitLog
          entries={entries}
          currentBranch={graph.currentBranch}
          theme={dark ? "dark" : "light"}
        >
          <GitLog.GraphHTMLGrid />
          <GitLog.Table row={row} />
        </GitLog>
      </div>
    </>
  );
}

/** The library draws each cell of the graph as a button without a name, with a tab order of its
 *  own. The rows beside them say the same in words, so the cells are left to the pointer. */
function useDecoration() {
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (log.current === null) return;
    const hide = () => {
      const cells = log.current?.querySelectorAll('[id^="graph-column-"], [id^="commit-node-"]');
      for (const cell of cells ?? []) {
        // Only what differs, as writing an attribute calls the observer again.
        if (cell.getAttribute("tabindex") !== "-1") cell.setAttribute("tabindex", "-1");
        if (!cell.hasAttribute("aria-hidden")) cell.setAttribute("aria-hidden", "true");
      }
    };
    hide();
    const observer = new MutationObserver(hide);
    const attributeFilter = ["tabindex"];
    observer.observe(log.current, { childList: true, subtree: true, attributeFilter });
    return () => observer.disconnect();
  }, []);
  return log;
}

export const CHECKS: Record<PullSummary["checks"], string> = {
  passed: "Checks passed",
  failed: "Checks failed",
  pending: "Checks running",
  none: "No checks",
  unknown: "Checks unknown",
};

export const CHECKS_TONE = {
  passed: "passed",
  failed: "failed",
  pending: "waiting",
  none: undefined,
  unknown: undefined,
} as const satisfies Record<PullSummary["checks"], Tone | undefined>;

function BranchItem({
  row,
  base,
  pull,
}: {
  row: BranchRow;
  base: string;
  pull: PullSummary | undefined;
}) {
  const { branch } = row;
  const counts =
    branch.name === base
      ? "base"
      : branch.ahead !== null && branch.behind !== null
        ? `${branch.ahead} ahead, ${branch.behind} behind ${base}`
        : null;
  return (
    <li className="branch" aria-label={branch.name} data-far-behind={row.farBehind}>
      <span className="branch-name">{branch.name}</span>
      {counts !== null && <span className="counts">{counts}</span>}
      {branch.worktree !== null && (
        <span className="worktree" title={branch.worktree}>
          worktree
        </span>
      )}
      {pull !== undefined && (
        <span className="pull" data-draft={pull.draft}>
          <span className="number" title={pull.title}>
            #{pull.number}
          </span>
          <Dot tone={CHECKS_TONE[pull.checks]} title={CHECKS[pull.checks]} />
          {pull.unresolved !== null && pull.unresolved > 0 && (
            <span className="unresolved">{pull.unresolved} unresolved</span>
          )}
        </span>
      )}
    </li>
  );
}
