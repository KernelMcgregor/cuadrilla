// The commit graph beside Source control's sidebar, as docs/design/16-view-source-control.png
// draws it: the base branch and every chat's, their lanes (lanes.ts, LaneDrawing.tsx) and a row for
// each commit, with its chat or its branch, who made it (whose.ts) and its age. Tags and other
// branches on a commit have a chip after its message. The menu in the bar narrows it to one branch;
// a chat's title opens the chat.
// A click on a commit opens it under its row (Details.tsx), and one on a file of it shows the
// file's diff in place of the graph, until Escape or the arrow in its bar.
// The main process reads it (src/main/git.ts), again whenever the sidebar is (usePolled).

import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import type { FileDiff } from "../../main/fileDiff";
import type { GitGraph, GraphCommit } from "../../main/git";
import { agentsOf } from "../chat/record";
import { ago } from "../chats/list";
import { Avatar } from "../design/Avatar";
import { IconButton } from "../design/Button";
import { Empty } from "../design/Empty";
import { Menu } from "../design/Menu";
import { useReveal } from "../layout/reveal";
import { selectAgent } from "../session/selection";
import { DiffPane, type Look } from "../source/DiffView";
import { usePolled } from "../source/polled";
import type { AgentView, LiveState } from "../tasks/state";
import { chatIdOf, chatName } from "../team/team";
import { askCommit, findCommit, useAskedCommit } from "./asked";
import { Details, type Known } from "./Details";
import { columnsOf, layOut, type Row } from "./lanes";
import { Lanes, LanesOn } from "./LaneDrawing";
import { agentsByBranch, type Maker, type Unsettled, useWhose } from "./whose";

/** The last graph read, kept when a later read fails, and whether the last one did. */
interface Read {
  graph: GitGraph | null;
  failed: boolean;
}

/** A file of a commit, open in the diff. */
interface Opened {
  hash: string;
  path: string;
  /** The commit it is compared with. */
  parent: string | null;
}

/** How the diffs are drawn, the sidebar's files and a commit's alike. */
interface Looks {
  look: Look;
  onLook(look: Look): void;
}

/** `repo`: the folder's repository to draw, when it holds several; the panel is keyed by it.
 *  `switcher` picks another. */
export function GraphPanel({
  state,
  repo,
  switcher,
  ...looks
}: {
  state: LiveState | null;
  repo?: string;
  switcher?: ReactNode;
} & Looks) {
  const project = state?.projects[0]?.name;
  if (state === null || project === undefined) {
    return (
      <section className="source-main" aria-labelledby="graph-title">
        <Bar switcher={switcher} />
        <p className="pane-state">Reading the branches…</p>
      </section>
    );
  }
  return (
    <Graph
      key={project}
      state={state}
      project={project}
      repo={repo}
      switcher={switcher}
      {...looks}
    />
  );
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
  ...looks
}: {
  state: LiveState;
  project: string;
  repo?: string;
  switcher?: ReactNode;
} & Looks) {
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
  const whose = useWhose(state, project, repo, graph, agents);
  const everyone = agentsOf(state);
  /** The chat an agent works in, by its title. */
  const chatOf = (agent: AgentView) => {
    const id = chatIdOf(agent.id, everyone);
    return chatName(everyone.find((each) => each.id === id) ?? agent);
  };

  const [open, setOpen] = useState<string | null>(null);
  const [file, setFile] = useState<Opened | null>(null);
  // The file the diff was closed on, which the focus goes back to.
  const [returned, setReturned] = useState<string | null>(null);
  const known = useRef<Known>(new Map());
  const narrow = (branch: string | null) => {
    setPicked(branch);
    setOpen(null);
  };

  // The commit another view asked for, opened once the graph is read.
  const asked = useAskedCommit();
  const [missing, setMissing] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const [found, setFound] = useState<string | null>(null);
  useEffect(() => {
    if (asked === null || graph === null || (asked.repo !== undefined && asked.repo !== repo)) return;
    const commit = findCommit(graph.commits, asked.hash);
    askCommit(null);
    setPicked(null);
    setFile(null);
    setOpen(commit?.hash ?? null);
    setFound(commit?.hash ?? null);
    setMissing(commit === undefined ? asked.hash : null);
  }, [asked, graph, repo]);
  useEffect(() => {
    if (found === null) return;
    // The focus brings it into view.
    list.current?.querySelector<HTMLElement>(`[data-commit="${found}"] button.message`)?.focus();
    setFound(null);
  }, [found]);

  if (file !== null) {
    return (
      <CommitDiff
        file={file}
        repo={repo}
        onClose={() => {
          setReturned(file.path);
          setFile(null);
        }}
        {...looks}
      />
    );
  }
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
              ["All branches", () => narrow(null), only === null],
              ...graph.branches.map(({ name }): Parameters<typeof Menu>[0]["items"][number] => [
                name,
                () => narrow(name),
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
          {missing !== null && (
            <p className="source-error" role="alert">
              Commit <code>{missing.slice(0, 7)}</code> isn&rsquo;t in this graph.
            </p>
          )}
          {rows.length === 0 ? (
            <Empty icon="source">No commits yet.</Empty>
          ) : (
            <div className="graph" ref={list}>
              <Commits
                rows={rows}
                agents={agents}
                whose={whose}
                chatOf={chatOf}
                open={open}
                onOpen={(hash) => {
                  setOpen(hash);
                  setReturned(null);
                  setMissing(null);
                }}
                details={(commit, author) => (
                  <Details
                    key={commit.hash}
                    commit={commit}
                    author={author}
                    tips={graph.branches.filter(({ head }) => head === commit.hash)}
                    state={state}
                    repo={repo}
                    known={known.current}
                    returned={returned}
                    onPick={({ path }, { hash, parent }) => setFile({ hash, path, parent })}
                  />
                )}
              />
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

function CommitDiff({
  file: { hash, path, parent },
  repo,
  onClose,
  look,
  onLook,
}: { file: Opened; repo?: string; onClose(): void } & Looks) {
  const [read, setRead] = useState<FileDiff>();
  useEffect(() => {
    let gone = false;
    window.openfleet.git
      .commitDiff(hash, path, repo)
      .catch((): FileDiff => ({ kind: "failed", error: "This change can't be shown." }))
      .then((diff) => !gone && setRead(diff));
    return () => {
      gone = true;
    };
  }, [hash, path, repo]);
  return (
    <div
      className="source-main"
      onKeyDown={(event) => {
        // Unless it is a dialog's, a menu's, or the diff's own search.
        if (event.key !== "Escape" || event.defaultPrevented) return;
        if ((event.target as Element).closest(".ui-dialog, .ui-menu, .find-widget")) return;
        event.preventDefault();
        onClose();
      }}
    >
      <DiffPane
        lead={<IconButton icon="back" label="Back to the commit" autoFocus onClick={onClose} />}
        path={path}
        sides={[parent?.slice(0, 7) ?? "Before", hash.slice(0, 7)]}
        read={read}
        look={look}
        onLook={onLook}
      />
    </div>
  );
}

function Commits({
  rows,
  agents,
  whose,
  chatOf,
  open,
  onOpen,
  details,
}: {
  rows: Row[];
  agents: ReadonlyMap<string, AgentView>;
  whose(commit: GraphCommit): Maker | Unsettled | undefined;
  chatOf(agent: AgentView): string;
  /** The commit whose details show. */
  open: string | null;
  onOpen(hash: string | null): void;
  details(commit: GraphCommit, author: string): ReactNode;
}) {
  const reveal = useReveal();
  const list = useRef<HTMLOListElement>(null);
  // Tab stops at one commit, and the arrows go from there to the others.
  const [at, setAt] = useState(open);
  const stop = rows.some(({ commit }) => commit.hash === at) ? at : rows[0].commit.hash;
  const columns = columnsOf(rows);
  // Tab stops once at each chat's branch, not at every commit of it.
  const seen = new Set<string>();

  const onKeyDown = (event: KeyboardEvent) => {
    const all = [...(list.current?.querySelectorAll<HTMLElement>("button.message") ?? [])];
    const of = (hash: string | null) =>
      all.find((each) => each.closest<HTMLElement>("[data-commit]")?.dataset.commit === hash);
    if (event.key === "Escape" && open !== null) {
      event.preventDefault();
      of(open)?.focus();
      onOpen(null);
      return;
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const from = all.indexOf(event.target as HTMLElement);
    if (step === undefined || from === -1) return;
    event.preventDefault();
    all[from + step]?.focus();
  };

  return (
    <ol className="commits" aria-label="Commits" ref={list} onKeyDown={onKeyDown}>
      {rows.map((row) => {
        const { commit } = row;
        const agent = agents.get(commit.branch);
        const first = !seen.has(commit.branch);
        seen.add(commit.branch);
        const maker = whose(commit);
        const opened = commit.hash === open;
        return (
          <li key={commit.hash} className="commit" data-commit={commit.hash} data-open={opened}>
            <div className="commit-row">
              <Lanes row={row} columns={columns} />
              <div className="facts">
                <span className="said">
                  <button
                    type="button"
                    className="message"
                    title={commit.message}
                    aria-expanded={opened}
                    tabIndex={commit.hash === stop ? undefined : -1}
                    onFocus={() => setAt(commit.hash)}
                    onClick={() => onOpen(opened ? null : commit.hash)}
                  >
                    {commit.message || "No message"}
                  </button>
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
                    title={`Open ${chatOf(agent)} (${commit.branch})`}
                    tabIndex={first ? undefined : -1}
                    onClick={() => {
                      selectAgent(agent.id);
                      reveal("chat");
                    }}
                  >
                    {chatOf(agent)}
                  </button>
                )}
                <Author maker={maker} />
                <time
                  dateTime={commit.committerDate}
                  title={new Date(commit.committerDate).toLocaleString()}
                >
                  {ago(commit.committerDate, Date.now(), 2)}
                </time>
              </div>
            </div>
            {opened && (
              <div className="commit-row">
                <LanesOn row={row} columns={columns} />
                <div className="details">{details(commit, typeof maker === "object" ? maker.name : "Not known")}</div>
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

const WHY = {
  unknown: "The chat’s record doesn’t say who made this commit",
  unread: "The service couldn’t be asked who made this commit",
};

function Author({ maker }: { maker: Maker | Unsettled | undefined }) {
  if (maker === undefined) return <span className="author" />;
  if (typeof maker === "string") {
    return (
      <span className="author" title={WHY[maker]}>
        Not known
      </span>
    );
  }
  return (
    <span className="author" title={maker.name}>
      <Avatar name={maker.name} look={maker.look} size="head" />
      <span className="name">{maker.name}</span>
    </span>
  );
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
