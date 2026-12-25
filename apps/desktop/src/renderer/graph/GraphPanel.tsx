// The commit graph beside Source control's sidebar, as docs/design/16-view-source-control.png
// draws it: the base branch and every chat's, their lanes (lanes.ts, LaneDrawing.tsx) and a row for each
// commit, with its branch, its author and its age. Tags and other branches on a commit have a chip
// after its message. The menu in the bar narrows it to one branch; a chat's branch opens the chat.
// The main process reads it (src/main/git.ts), again whenever the sidebar is (usePolled).

import { type ReactNode, useMemo, useRef, useState } from "react";

import type { GitGraph, GraphBranch, GraphCommit } from "../../main/git";
import { ago } from "../chats/list";
import { Empty } from "../design/Empty";
import { Menu } from "../design/Menu";
import { useReveal } from "../layout/reveal";
import { selectAgent } from "../session/selection";
import { usePolled } from "../source/polled";
import type { AgentView, LiveState } from "../tasks/state";
import { columnsOf, layOut, type Row } from "./lanes";
import { Lanes } from "./LaneDrawing";

/** The last graph read, kept when a later read fails, and whether the last one did. */
interface Read {
  graph: GitGraph | null;
  failed: boolean;
}

/** `repo`: the folder's repository to draw, when it holds several; the panel is keyed by it.
 *  `switcher` picks another. */
export function GraphPanel({
  state,
  repo,
  switcher,
}: {
  state: LiveState | null;
  repo?: string;
  switcher?: ReactNode;
}) {
  const project = state?.projects[0]?.name;
  if (state === null || project === undefined) {
    return (
      <section className="source-main" aria-labelledby="graph-title">
        <Bar switcher={switcher} />
        <p className="pane-state">Reading the branches…</p>
      </section>
    );
  }
  return <Graph key={project} state={state} project={project} repo={repo} switcher={switcher} />;
}

function Bar({
  switcher,
  about,
  children,
}: {
  switcher?: ReactNode;
  about?: string;
  children?: ReactNode;
}) {
  return (
    <header className="source-bar">
      {switcher}
      <h2 id="graph-title">Branches</h2>
      {about !== undefined && <p className="about">{about}</p>}
      {children !== undefined && <div className="source-bar-end graph-branches">{children}</div>}
    </header>
  );
}

function Graph({
  state,
  project,
  repo,
  switcher,
}: {
  state: LiveState;
  project: string;
  repo?: string;
  switcher?: ReactNode;
}) {
  const last = useRef<GitGraph | null>(null);
  const read = usePolled(state, () =>
    window.openfleet.git.graph(project, repo).then(
      (graph): Read => ({ graph: (last.current = graph), failed: false }),
      (): Read => ({ graph: last.current, failed: true }),
    ),
  );
  const [picked, setPicked] = useState<string | null>(null);
  const graph = read?.graph ?? null;
  // One that is gone gives way to all of them.
  const only = graph?.branches.some(({ name }) => name === picked) ? picked : null;
  const rows = useMemo(() => (graph === null ? [] : layOut(graph, only)), [graph, only]);
  const agents = agentsByBranch(state, repo, graph?.branches ?? []);

  return (
    <section className="source-main" aria-labelledby="graph-title">
      <Bar
        switcher={switcher}
        about={
          rows.length > 0
            ? `${only ?? `${graph?.base} and every chat’s branch`}, newest first`
            : undefined
        }
      >
        {graph !== null && rows.length > 0 && (
          <Menu
            label="Branches shown"
            text={
              <>
                {only ?? "All branches"}
                <span className="caret" aria-hidden>
                  ▾
                </span>
              </>
            }
            items={[
              ["All branches", () => setPicked(null), only === null],
              ...graph.branches.map(({ name }): Parameters<typeof Menu>[0]["items"][number] => [
                name,
                () => setPicked(name),
                name === only,
              ]),
            ]}
          />
        )}
      </Bar>
      {read === undefined ? (
        <p className="pane-state">Reading the branches…</p>
      ) : graph === null ? (
        <Empty icon="source" failed>
          The branches can&rsquo;t be read.
        </Empty>
      ) : (
        <>
          {read.failed && (
            <p className="source-error" role="alert">
              The branches can&rsquo;t be read again.
            </p>
          )}
          {rows.length === 0 ? (
            <Empty icon="source">No commits yet.</Empty>
          ) : (
            <div className="graph">
              <Commits rows={rows} agents={agents} />
              {graph.truncated && (
                <p className="older">
                  Older commits than the last {graph.commits.length} are not shown.
                </p>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** The agent of each branch: the chat's lead before the others that work on it. */
function agentsByBranch(
  state: LiveState,
  repo: string | undefined,
  branches: readonly GraphBranch[],
): Map<string, AgentView> {
  const agents = new Map<string, AgentView>();
  const live = state.projects[0].agents.filter(({ id }) => !state.archived?.includes(id));
  const leadsFirst = live.toSorted(
    (a, b) => Number(a.parent_id !== null) - Number(b.parent_id !== null),
  );
  for (const agent of leadsFirst) {
    const branch =
      agent.branch || agent.repos?.find((each) => each.name === repo && each.changed)?.branch;
    if (branch && !agents.has(branch)) agents.set(branch, agent);
  }
  // What only the branch's remote has yet is the chat's too.
  for (const { name, upstream } of branches) {
    const agent = agents.get(name);
    if (agent !== undefined && upstream !== null) agents.set(upstream, agent);
  }
  return agents;
}

function Commits({ rows, agents }: { rows: Row[]; agents: ReadonlyMap<string, AgentView> }) {
  const reveal = useReveal();
  const columns = columnsOf(rows);
  // Tab stops once at each chat's branch, not at every commit of it.
  const seen = new Set<string>();
  return (
    <ol className="commits" aria-label="Commits">
      {rows.map((row) => {
        const { commit } = row;
        const agent = agents.get(commit.branch);
        const first = !seen.has(commit.branch);
        seen.add(commit.branch);
        return (
          <li key={commit.hash} className="commit" data-commit={commit.hash}>
            <Lanes row={row} columns={columns} />
            <div className="facts">
              <span className="said">
                <span className="message" title={commit.message}>
                  {commit.message}
                </span>
                <Refs commit={commit} />
              </span>
              {agent === undefined ? (
                <span className="on" data-lane={row.colour} title={commit.branch}>
                  {commit.branch}
                </span>
              ) : (
                <button
                  type="button"
                  className="on"
                  data-lane={row.colour}
                  title={`Open ${agent.name}`}
                  tabIndex={first ? undefined : -1}
                  onClick={() => {
                    selectAgent(agent.id);
                    reveal("chat");
                  }}
                >
                  {commit.branch}
                </button>
              )}
              <span className="author">{authorOf(commit, agent)}</span>
              <time dateTime={commit.committerDate} title={new Date(commit.committerDate).toLocaleString()}>
                {ago(commit.committerDate, Date.now(), 2)}
              </time>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** Agents mostly commit with your identity: on a chat's branch, that is the chat's agent. */
function authorOf({ author, yours }: GraphCommit, agent: AgentView | undefined): string {
  return yours ? (agent?.name ?? "you") : author;
}

function Refs({ commit }: { commit: GraphCommit }) {
  // The row names its own branch already. Its remote one comes first: it says what is pushed.
  const pushed = (name: string) => name.endsWith(`/${commit.branch}`);
  const [first, ...more] = commit.refs
    .filter((ref) => ref.kind === "tag" || ref.name !== commit.branch)
    .toSorted((a, b) => Number(pushed(b.name)) - Number(pushed(a.name)));
  if (first === undefined) return null;
  return (
    <>
      <span className="ref" title={first.name}>
        {first.name}
      </span>
      {more.length > 0 && (
        <span className="ref" title={more.map(({ name }) => name).join(", ")}>
          +{more.length}
        </span>
      )}
    </>
  );
}
