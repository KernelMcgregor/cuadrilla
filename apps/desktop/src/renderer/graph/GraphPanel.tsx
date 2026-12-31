// Source control's History, as docs/design/45-history-commit-detail.png draws it: in the sidebar the
// folder's repositories and the branches of the one picked (Filters.tsx), whose menus move work from
// one to another (../move), as a commit dragged onto one does (drag.tsx); beside it the commits of
// every branch, their lanes (lanes.ts, LaneDrawing.tsx) named for their chats, and who made each
// (whose.ts). Find a commit narrows them to those that match. The commit picked opens in a pane on
// the right (Details.tsx), over the list when there is no room beside it, and a file of it shows its
// diff in place of both, until Escape or the arrow in its bar.
// The main process reads the graph (src/main/git.ts), again whenever the sidebar is (usePolled).

import { type KeyboardEvent, type PointerEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { FileDiff } from "../../main/fileDiff";
import type { GitGraph, GraphCommit } from "../../main/git";
import { agentsOf } from "../chat/record";
import { Button, IconButton } from "../design/Button";
import { Empty } from "../design/Empty";
import { Icon } from "../design/Icon";
import { Menu, type MenuItem } from "../design/Menu";
import { Land } from "../chats/LandMenu";
import { useReveal } from "../layout/reveal";
import { branchItems, commitItem, pickOf, type Target, useTargets } from "../move/move";
import { useMove } from "../move/MoveDialog";
import { selectAgent } from "../session/selection";
import { DiffPane, type Look } from "../source/DiffView";
import { usePolled } from "../source/polled";
import { Side } from "../source/Side";
import type { LiveState } from "../tasks/state";
import { chatIdOf, chatName } from "../team/team";
import { askCommit, findCommit, useAskedCommit } from "./asked";
import { Author } from "./Author";
import { Details, type Known } from "./Details";
import { useCommitDrag } from "./drag";
import { ALL, type Filter, Filters, Shown as ShownMenu, type ShownChat } from "./Filters";
import { Lanes } from "./LaneDrawing";
import { columnsOf, laneColours, layOut, orderCommits, reach, type Row, type Shown } from "./lanes";
import { shortWhen } from "./when";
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

/** `repos`: the folder's repositories, when it holds several, and `repo` the one to draw. `page`:
 *  what leads to Source control's other page. */
export function GraphPanel({
  state,
  repos = [],
  repo,
  onRepo,
  page,
  ...looks
}: {
  state: LiveState | null;
  repos?: readonly string[];
  repo?: string;
  onRepo?(name: string): void;
  page?: ReactNode;
} & Looks) {
  // The sidebar outlives a change of repository, so that the focus stays on the one picked.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const project = state?.projects[0]?.name;
  return (
    <>
      <Side history action={page}>
        {state !== null && repos.length > 0 && (
          <section className="history-filter" aria-label="Repositories">
            <h3>Repository</h3>
            <ul>
              {repos.map((name) => (
                <li key={name}>
                  <button
                    type="button"
                    aria-current={name === repo || undefined}
                    onClick={() => onRepo?.(name)}
                  >
                    <Icon name="folder" size="sm" />
                    <span className="name">{name}</span>
                    <span className="count">{tasks(state, name)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        <div ref={setSlot} />
      </Side>
      {state === null || project === undefined ? (
        <section className="source-main" aria-labelledby="graph-title">
          <Bar />
          <p className="pane-state">Reading the history…</p>
        </section>
      ) : (
        <Graph
          key={`${project}:${repo ?? ""}`}
          state={state}
          project={project}
          repo={repo}
          slot={slot}
          {...looks}
        />
      )}
    </>
  );
}

/** How many chats work on a branch of the repository. */
function tasks(state: LiveState, repo: string): string {
  const everyone = agentsOf(state);
  const chats = [...agentsByBranch(state, repo, []).values()].map(({ id }) => chatIdOf(id, everyone));
  const count = new Set(chats).size;
  return count === 1 ? "1 task" : `${count} tasks`;
}

function Bar({ about, children }: { about?: string; children?: ReactNode }) {
  return (
    <header className="source-bar history-bar">
      <h2 id="graph-title">History</h2>
      {about !== undefined && <p className="about">{about}</p>}
      {children !== undefined && <div className="source-bar-end">{children}</div>}
    </header>
  );
}

function Graph({
  state,
  project,
  repo,
  slot,
  ...looks
}: {
  state: LiveState;
  project: string;
  repo?: string;
  /** Where the sidebar has room for the filters. */
  slot: HTMLElement | null;
} & Looks) {
  const last = useRef<GitGraph | null>(null);
  const read = usePolled(state, () =>
    window.openfleet.git.graph(project, repo).then(
      (graph): Read => {
        // One that says the same stays the same, so that it isn't laid out again.
        if (JSON.stringify(graph) !== JSON.stringify(last.current)) last.current = graph;
        return { graph: last.current, failed: false };
      },
      (): Read => ({ graph: last.current, failed: true }),
    ),
  );
  const graph = read?.graph ?? null;
  const byBranch = agentsByBranch(state, repo, graph?.branches ?? []);
  const whose = useWhose(state, project, repo, read, byBranch);
  const colourOf = useMemo(() => (graph === null ? () => 0 : laneColours(graph)), [graph]);

  // The chats with a branch here, in the order of the lanes.
  const everyone = agentsOf(state);
  const chats = new Map<string, ShownChat>();
  const chatOf = (branch: string): ShownChat | undefined => {
    const agent = byBranch.get(branch);
    return agent && chats.get(chatIdOf(agent.id, everyone));
  };
  const names = new Set(graph?.branches.map(({ name }) => name));
  const drawn = new Set(graph?.commits.map(({ branch }) => branch));
  const branches = [...drawn, ...names].filter((name) => names.has(name));
  for (const branch of new Set(branches)) {
    const agent = byBranch.get(branch);
    if (agent === undefined || branch === graph?.base) continue;
    const id = chatIdOf(agent.id, everyone);
    const known = chats.get(id);
    if (known !== undefined) known.branches.push(branch);
    else {
      const title = chatName(everyone.find((each) => each.id === id) ?? agent);
      chats.set(id, { id, title, branches: [branch], colour: colourOf(branch) });
    }
  }

  // Work moved from one branch to another.
  const move = useMove(project);
  const targets = useTargets(project, state)?.get(repo ?? "");
  /** The branches here, in the service's order; as the graph has them until it says. */
  const here: readonly Target[] = (
    targets ??
    (graph?.branches ?? []).map(({ name }) => {
      const chat = chatOf(name);
      return { name, is: chat && ("chat" as const), chat: chat?.id ?? null, title: chat?.title ?? null };
    })
  )
    .filter(({ name }) => names.has(name))
    .map((each) => ({ ...each, is: each.is ?? null }));
  const work = here.find(({ is }) => is === "work")?.name ?? graph?.base ?? "";
  const reached = useMemo(() => {
    const byHash = new Map(graph?.commits.map((commit) => [commit.hash, commit]));
    return new Map(graph?.branches.map(({ name, head }) => [name, reach(byHash, [head])]));
  }, [graph]);
  /** How many commits it has that the work branch lacks; not known of one with older ones too. */
  const ownOf = (name: string): number | undefined => {
    const [own, base] = [reached.get(name), reached.get(work)];
    if (name === work || graph?.truncated || own === undefined || base === undefined) return undefined;
    return graph?.commits.filter(({ hash, parents }) => own.has(hash) && !base.has(hash) && parents.length < 2).length;
  };
  const holders = (hash: string) => [...reached].flatMap(([name, all]) => (all.has(hash) ? [name] : []));
  const pickFor = (commit: GraphCommit): MenuItem[] =>
    // Which of its parents a merge is a change from isn't said: what it brought is picked instead.
    commit.parents.length > 1 ? [] : [commitItem(commit.hash, holders(commit.hash), here, move.ask, repo)];
  const drag = useCommitDrag(
    ({ hash, parents }, branch) => parents.length < 2 && names.has(branch) && !holders(hash).includes(branch),
    ({ hash }, branch) => move.ask(pickOf(hash, branch, repo)),
  );
  const [landing, setLanding] = useState<{ chat: string; at: HTMLElement | null } | null>(null);
  const itemsOf = ({ name, is, chat }: Target): MenuItem[] => {
    const repos = repo === undefined ? undefined : [repo];
    const items = branchItems(name, here, move.ask, { repos, count: ownOf(name) });
    if (is !== "chat" || chat === null || !chats.has(chat)) return items;
    const at = () => slot?.querySelector<HTMLElement>(`[data-branch="${CSS.escape(name)}"]`) ?? null;
    return [...items, ["Land ▾", () => setLanding({ chat, at: at() }), undefined, { icon: "land" }]];
  };
  const agents = whose.agents.filter(
    (each, at, all) => all.findIndex(({ name }) => name === each.name) === at,
  );

  const [picked, setPicked] = useState<Filter>(ALL);
  const [words, setWords] = useState<string | null>(null);
  // What is gone gives way to all of them.
  const there = {
    all: () => true,
    chat: (filter: Filter) => filter.kind === "chat" && chats.has(filter.id),
    branch: (filter: Filter) => filter.kind === "branch" && names.has(filter.name),
    agent: (filter: Filter) =>
      filter.kind === "agent" && agents.some(({ name }) => name === filter.name),
  };
  const filter = there[picked.kind](picked) ? picked : ALL;
  const nameOf = (commit: GraphCommit): string => {
    const maker = whose.of(commit);
    return typeof maker === "object" ? maker.name : "";
  };
  const shown = ((): Shown => {
    if (graph === null) return null;
    const some: Shown =
      filter.kind === "chat"
        ? { branches: chats.get(filter.id)?.branches ?? [] }
        : filter.kind === "branch"
          ? { branches: [filter.name] }
          : filter.kind === "agent"
            ? {
                hashes: new Set(
                  graph.commits.flatMap((commit) => {
                    const maker = whose.of(commit);
                    const made = typeof maker === "object" && maker.agent !== undefined;
                    return made && maker.name === filter.name ? commit.hash : [];
                  }),
                ),
              }
            : null;
    const sought = words?.trim().toLowerCase();
    if (!sought) return some;
    const found = orderCommits(graph, some).filter(
      (commit) =>
        commit.message.toLowerCase().includes(sought) ||
        commit.hash.startsWith(sought) ||
        nameOf(commit).toLowerCase().includes(sought),
    );
    return { hashes: new Set(found.map(({ hash }) => hash)) };
  })();
  // Laid out again only when what shows changed, not with each state the service pushes.
  const key = shown && ("branches" in shown ? shown.branches : [...shown.hashes]).join("\n");
  const kind = shown && Object.keys(shown)[0];
  const latest = useRef(shown);
  latest.current = shown;
  const rows = useMemo(
    () => (graph === null ? [] : layOut(graph, latest.current)),
    [graph, key, kind],
  );

  const [open, setOpen] = useState<string | null>(null);
  const [file, setFile] = useState<Opened | null>(null);
  // The file the diff was closed on, which the focus goes back to.
  const [returned, setReturned] = useState<string | null>(null);
  const known = useRef<Known>(new Map());
  // One that no longer shows is closed, and doesn't come back by itself.
  const gone = open !== null && graph !== null && rows.every(({ commit }) => commit.hash !== open);
  useEffect(() => {
    if (gone) setOpen(null);
  }, [gone]);

  // The commit another view asked for, opened once the graph is read.
  const asked = useAskedCommit();
  const [missing, setMissing] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const [found, setFound] = useState<string | null>(null);
  useEffect(() => {
    if (asked === null || graph === null || (asked.repo !== undefined && asked.repo !== repo)) return;
    const commit = findCommit(graph.commits, asked.hash);
    askCommit(null);
    setPicked(ALL);
    setWords(null);
    setFile(null);
    setOpen(commit?.hash ?? null);
    setFound(commit?.hash ?? null);
    setMissing(commit === undefined ? asked.hash : null);
  }, [asked, graph, repo]);
  const focusRow = (hash: string) =>
    // The focus brings it into view.
    list.current?.querySelector<HTMLElement>(`[data-commit="${hash}"] button.message`)?.focus();
  useEffect(() => {
    if (found === null) return;
    focusRow(found);
    setFound(null);
  }, [found]);
  const reveal = useReveal();

  const pick = (hash: string | null) => {
    setOpen(hash);
    setReturned(null);
    setMissing(null);
  };
  const close = () => {
    if (open !== null) focusRow(open);
    pick(null);
  };
  const show = (next: Filter) => {
    setPicked(next);
    setFile(null);
    pick(null);
  };
  const filters =
    slot !== null &&
    graph !== null &&
    graph.commits.length > 0 &&
    createPortal(
      <Filters
        branches={here.map((each) => ({
          name: each.name,
          colour: colourOf(each.name),
          chat: each.title,
          items: itemsOf(each),
        }))}
        agents={agents}
        filter={filter}
        shown={
          filter.kind === "chat"
            ? (chats.get(filter.id)?.branches ?? [])
            : filter.kind === "branch"
              ? [filter.name]
              : []
        }
        onFilter={show}
      />,
      slot,
    );

  const row = rows.find(({ commit }) => commit.hash === open);
  // The list stays under a diff, where it was scrolled to.
  const history = (
    <div
      className="history"
      hidden={file !== null}
      onKeyDown={(event) => {
        // Unless it is a menu's.
        if (event.key !== "Escape" || event.defaultPrevented || open === null) return;
        if ((event.target as Element).closest(".ui-menu")) return;
        event.preventDefault();
        close();
      }}
    >
      <section className="source-main" aria-labelledby="graph-title">
        <Bar about={`${repo === undefined ? "" : `${repo} · `}each lane is a task`}>
          {graph !== null && graph.commits.length > 0 && (
            <>
              <Find
                words={words}
                onWords={(next) => {
                  setWords(next);
                  setMissing(null);
                }}
              />
              <ShownMenu chats={[...chats.values()]} base={graph.base} filter={filter} onFilter={show} />
            </>
          )}
        </Bar>
        {read === undefined ? (
          <p className="pane-state">Reading the history…</p>
        ) : graph === null ? (
          <Empty icon="source" failed>
            The history can&rsquo;t be read.
          </Empty>
        ) : (
          <>
            {read.failed && (
              <p className="source-error" role="alert">
                The history can&rsquo;t be read again.
              </p>
            )}
            {missing !== null && (
              <p className="source-error" role="alert">
                Commit <code>{missing.slice(0, 7)}</code> isn&rsquo;t in this history.
              </p>
            )}
            {rows.length === 0 ? (
              <Empty icon="source">
                {graph.commits.length === 0 ? "No commits yet." : "No commit matches."}
              </Empty>
            ) : (
              <div className="graph" ref={list}>
                <Commits
                  rows={rows}
                  whose={whose.of}
                  labelOf={(branch) => chatOf(branch)?.title ?? branch}
                  colourOf={colourOf}
                  open={open}
                  onOpen={pick}
                  tips={new Map(graph.branches.map(({ name, head }) => [name, head]))}
                  dragged={drag.dragged}
                  onPress={drag.start}
                  itemsOf={pickFor}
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
      {graph !== null && row !== undefined && (
        <aside className="commit-pane" aria-label="Commit">
          <div>
            <Details
              key={row.commit.hash}
              commit={row.commit}
              maker={whose.of(row.commit)}
              chat={chatOf(row.commit.branch)}
              tips={graph.branches.filter(({ head }) => head === row.commit.hash)}
              state={state}
              repo={repo}
              known={known.current}
              returned={returned}
              items={pickFor(row.commit)}
              onPick={({ path }, { hash, parent }) => {
                setReturned(null);
                setFile({ hash, path, parent });
              }}
              onOpenChat={(chatId) => {
                selectAgent(chatId);
                reveal("chat");
              }}
              onClose={close}
            />
          </div>
        </aside>
      )}
    </div>
  );
  return (
    <>
      {filters}
      {history}
      {file !== null && (
        <CommitDiff
          file={file}
          repo={repo}
          onClose={() => {
            setReturned(file.path);
            setFile(null);
          }}
          {...looks}
        />
      )}
      {drag.ghost}
      {move.dialog}
      {landing !== null && (
        <Land
          project={project}
          chatId={landing.chat}
          at={landing.at}
          onClose={() => setLanding(null)}
          onShowPull={() => {
            selectAgent(landing.chat);
            reveal("pr");
          }}
        />
      )}
    </>
  );
}

/** A button that gives way to a field: the commits that hold the words show. Null: closed. */
function Find({ words, onWords }: { words: string | null; onWords(words: string | null): void }) {
  const opener = useRef<HTMLButtonElement>(null);
  const closed = useRef(false);
  useEffect(() => {
    if (words === null && closed.current) opener.current?.focus();
    closed.current = false;
  }, [words]);
  if (words === null) {
    return (
      <Button ref={opener} onClick={() => onWords("")}>
        <Icon name="search" size="sm" />
        Find a commit
      </Button>
    );
  }
  return (
    <input
      type="search"
      className="history-find"
      aria-label="Find a commit"
      placeholder="Subject, hash or agent"
      autoFocus
      value={words}
      onChange={(event) => onWords(event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        closed.current = true;
        onWords(null);
      }}
      onBlur={() => words === "" && onWords(null)}
    />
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

/** How many commits Page Up and Page Down go by. */
const PAGE = 10;

function Commits({
  rows,
  whose,
  labelOf,
  colourOf,
  open,
  onOpen,
  tips,
  dragged,
  onPress,
  itemsOf,
}: {
  rows: Row[];
  whose(commit: GraphCommit): Maker | Unsettled | undefined;
  /** What a branch's lane is called. */
  labelOf(branch: string): string;
  colourOf(branch: string): number;
  /** The commit in the pane. */
  open: string | null;
  onOpen(hash: string | null): void;
  /** The local branches' last commits, by name: a commit dropped on one's row goes onto it. */
  tips: ReadonlyMap<string, string>;
  dragged: string | null;
  onPress(commit: GraphCommit, event: PointerEvent): void;
  itemsOf(commit: GraphCommit): MenuItem[];
}) {
  const [menu, setMenu] = useState<{ commit: GraphCommit; at: { x: number; y: number } } | null>(null);
  const list = useRef<HTMLOListElement>(null);
  // Tab stops at one commit, and the arrows go from there to the others.
  const [at, setAt] = useState(open);
  const stop = rows.some(({ commit }) => commit.hash === at) ? at : rows[0].commit.hash;
  const columns = columnsOf(rows);
  // A lane has its name once, at its top.
  const named = new Set<string>();

  const onKeyDown = (event: KeyboardEvent) => {
    const all = [...(list.current?.querySelectorAll<HTMLElement>("button.message") ?? [])];
    const from = all.indexOf(event.target as HTMLElement);
    const end = rows.length - 1;
    const to = {
      ArrowDown: from + 1,
      ArrowUp: from - 1,
      PageDown: Math.min(from + PAGE, end),
      PageUp: Math.max(from - PAGE, 0),
      Home: 0,
      End: end,
    }[event.key];
    if (from === -1 || to === undefined) return;
    event.preventDefault();
    if (to < 0 || to > end) return;
    all[to].focus();
    // The pane follows, once it is open.
    if (open !== null) onOpen(rows[to].commit.hash);
  };

  return (
    <>
    {menu !== null && (
      <Menu
        bare
        label="Actions for this commit"
        at={menu.at}
        head={
          <>
            {menu.commit.message || "No message"}
            <code>{menu.commit.hash.slice(0, 7)}</code>
          </>
        }
        items={[
          ...itemsOf(menu.commit),
          ["Copy hash", () => void navigator.clipboard?.writeText(menu.commit.hash)],
        ]}
      />
    )}
    <ol className="commits" aria-label="Commits" ref={list} onKeyDown={onKeyDown}>
      {rows.map((row) => {
        const { commit } = row;
        const opened = commit.hash === open;
        const tip = tips.get(commit.branch) === commit.hash;
        const label = labelOf(commit.branch);
        // A commit that came in with a merge is on a lane of its own, which has no name.
        const first = row.colour === colourOf(commit.branch) && !named.has(label);
        if (first) named.add(label);
        return (
          <li
            key={commit.hash}
            className="commit"
            data-commit={commit.hash}
            data-open={opened}
            data-branch={tip ? commit.branch : undefined}
            data-dragged={dragged === commit.hash || undefined}
            onPointerDown={(event) => onPress(commit, event)}
            onContextMenu={(event) => {
              event.preventDefault();
              setMenu({ commit, at: { x: event.clientX, y: event.clientY } });
            }}
          >
            <Lanes row={row} columns={columns} />
            <span className="grip">
              <Icon name="grip" size="sm" />
            </span>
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
                {first && (
                  <span className="lane-name" data-lane={row.colour} title={commit.branch}>
                    {label}
                  </span>
                )}
                <Refs commit={commit} />
              </span>
              <Author maker={whose(commit)} />
              <time
                dateTime={commit.committerDate}
                title={new Date(commit.committerDate).toLocaleString()}
              >
                {shortWhen(commit.committerDate)}
              </time>
            </div>
          </li>
        );
      })}
    </ol>
    </>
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
      <span
        className="ref"
        title={first.name}
        data-branch={first.kind === "branch" ? first.name : undefined}
      >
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
