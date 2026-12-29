// The Source control view (ADR 0013, ADR 0031), as docs/design/44-source-by-task.png draws it: the
// folder's Git by task. A sidebar with Fetch, Pull and Push, then a section for your checkout
// (Checkout.tsx) and one for each chat that has a worktree (ChatSection.tsx), all of them or the one
// you pick, and the open pull requests (Pulls.tsx); beside it, the commit graph
// (graph/GraphPanel.tsx), or the diff of the file you picked (DiffView.tsx). A folder without Git
// gets Initialize Git (NoGit.tsx); of one that holds several repositories, each section has what is
// in each. Everything comes from the window's folder (src/main/source.ts, src/main/tasks.ts,
// src/main/forge.ts).

import { type ReactNode, useCallback, useEffect, useState } from "react";

import type { Change, SourceState } from "../../main/source";
import { groupChats, stateOf } from "../chats/list";
import { Button } from "../design/Button";
import { Dot } from "../design/Badge";
import { Icon } from "../design/Icon";
import { Menu, type MenuItem } from "../design/Menu";
import { useAskedCommit } from "../graph/asked";
import { GraphPanel } from "../graph/GraphPanel";
import { useDraft } from "../layout/drafts";
import { useReveal } from "../layout/reveal";
import { selectAgent } from "../session/selection";
import { childRepos, type LiveState } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import { chatName } from "../team/team";
import { SyncBar } from "./Branch";
import type { Picked } from "./Changes";
import { ChangedBy, ChatSection, showWorktree, type Task } from "./ChatSection";
import { Checkout, type Seen, YOURS } from "./Checkout";
import { DiffView, type Look } from "./DiffView";
import { NoGit, Refused, withoutGit } from "./NoGit";
import { Pulls, useAllPulls } from "./Pulls";
import { RepoSwitcher, useRepos } from "./Repos";
import { IDLE, type Place, placeKey, useRuns } from "./runs";
import { shortBranch } from "./shortBranch";
import { useApplied, useChats, useTasks } from "./useTasks";

/** The sidebar, under the view's name: the Shell leaves the heading of this view to it. */
function Side({ filter, children }: { filter?: ReactNode; children: ReactNode }) {
  return (
    <section className="source-side" aria-label="Source control">
      <header>
        <h2 id="view-source">Source control</h2>
        {filter}
      </header>
      {children}
    </section>
  );
}

/** Where the file is now: on its side, or on the other after it was staged or unstaged; null
 *  once it has no change left. */
function follow<P extends Picked>(picked: P, changes: readonly Change[]): P | null {
  const change = changes.find((each) => each.path === picked.path);
  if (change === undefined) return null;
  if (change[picked.side] !== null) return picked;
  return { ...picked, side: picked.side === "staged" ? "unstaged" : "staged" };
}

/** Whether a folder whose Git can't be read has some: it holds a repository. */
const unreadable = (state: LiveState | null) =>
  Boolean(state?.projects[0]?.repos?.length) && withoutGit(state) === null;

/** The view of a folder without Git: its frame, with nothing to list. */
export function SourceWithoutGit({ project }: { project: string }) {
  return (
    <div className="source">
      <Side>{null}</Side>
      <div className="source-main">
        <NoGit project={project} />
      </div>
    </div>
  );
}

/** The view of a folder that can't be read: what it holds is not known. */
export function SourceRefused() {
  return (
    <div className="source">
      <Side>{null}</Side>
      <div className="source-main">
        <Refused />
      </div>
    </div>
  );
}

/** A file open beside the sidebar, and where it is. */
type OpenFile = Picked & Place;

const isSame = (one: OpenFile, other: OpenFile) =>
  one.path === other.path && one.side === other.side && placeKey(one) === placeKey(other);

/** What the sidebar shows: all, your checkout, or the chat of that id. */
const ALL = "all";
const MINE = "yours";

export function SourcePanel({ onStartChat }: { onStartChat(branch: string, repo?: string): void }) {
  const { state } = useLiveState();
  const repos = useRepos(state);
  const project = state?.projects[0]?.name ?? null;
  const several = repos !== undefined && repos.length > 1 ? repos : null;
  const names = several?.map((repo) => repo.name) ?? [undefined];

  const [runs, run] = useRuns();
  const [seen, setSeen] = useState<Seen>({});
  const onSeen = useCallback(
    (repo: string, source: SourceState | null) => setSeen((all) => ({ ...all, [repo]: source })),
    [],
  );
  const works = useTasks(state);
  const chats = useChats(withoutGit(state) === null ? project : null, state);
  const [pulls, readPulls] = useAllPulls(project, repos === undefined ? [] : names);
  const applied = useApplied(
    state,
    project,
    Object.entries(seen).flatMap(([repo, source]) =>
      (source?.changes ?? []).map(({ path }) => (repo === "" ? path : `${repo}/${path}`)),
    ),
  );

  // The file whose diff shows in place of the graph, and how its diff is drawn.
  const [picked, setPicked] = useState<OpenFile | null>(null);
  const [look, setLook] = useState<Look>("split");
  const [graphRepo, setGraphRepo] = useState<string | null>(null);
  const [shown, setShown] = useDraft("source:shown", ALL);
  const [open, setOpen] = useDraft<Readonly<Record<string, boolean>>>("source:open", {});
  // The graph it is in shows, in place of a file's diff.
  const asked = useAskedCommit();
  useEffect(() => {
    if (asked === null) return;
    if (asked.repo !== undefined) setGraphRepo(asked.repo);
    setPicked(null);
  }, [asked]);

  const changesAt = ({ repo, chat }: Place): readonly Change[] | undefined => {
    if (chat === undefined) return seen[repo ?? ""]?.changes;
    if (works === undefined) return undefined;
    const work = works.find((each) => each.chat === chat);
    return work?.repos.find((each) => each.repo === (repo ?? null))?.changes ?? [];
  };
  const changes = picked === null ? undefined : changesAt(picked);
  const file = picked === null || changes === undefined ? picked : follow(picked, changes);
  // One without a change left is closed for good, and one that was staged stays on its new side.
  useEffect(() => {
    if (file !== picked) setPicked(file);
  }, [file, picked]);

  // Until they are read, the live state says whether there are several.
  if (repos === undefined && (state === null || childRepos(state.projects[0]).length > 1)) {
    return (
      <div className="source">
        <Side>
          <p className="source-line placeholder">Reading Git…</p>
        </Side>
      </div>
    );
  }
  if (several === null && seen[""] === null && !unreadable(state)) {
    return (
      <div className="source">
        <Side>{null}</Side>
        <div className="source-main">
          <NoGit project={project} />
        </div>
      </div>
    );
  }

  // In the chat list's order; one the list doesn't have, such as a snoozed one, comes last.
  const order = groupChats(chats).flatMap((group) => group.chats.map((chat) => chat.id));
  const rank = (id: string) => order.indexOf(id) + 1 || Infinity;
  const agents = state?.projects[0]?.agents ?? [];
  const tasks = (works ?? [])
    .map((work): Task => {
      const chat = chats.find((each) => each.id === work.chat) ?? null;
      const lead = agents.find((agent) => agent.id === work.chat);
      const numbers = work.repos.flatMap(({ repo, branch }) => {
        const read = pulls[repo ?? ""];
        return read?.ok ? read.pulls.filter((pull) => pull.branch === branch).map((pull) => pull.number) : [];
      });
      const title = chat?.title ?? (lead === undefined ? work.chat : chatName(lead));
      return { work, title, chat, lead, pulls: numbers };
    })
    .toSorted((a, b) => (rank(a.work.chat) === rank(b.work.chat) ? 0 : rank(a.work.chat) - rank(b.work.chat)));
  const titleOf = (id: string) =>
    chats.find((chat) => chat.id === id)?.title ??
    agents.filter((agent) => agent.id === id).map(chatName)[0];

  // A chat whose worktree is gone gives way to all of them.
  const only = shown === MINE || tasks.some(({ work }) => work.chat === shown) ? shown : ALL;
  const pick = (next: OpenFile) => {
    // The same file again closes it.
    setPicked((now) => (now !== null && isSame(now, next) ? null : next));
    if (next.repo !== undefined) setGraphRepo(next.repo);
  };
  const mine = file !== null && file.chat === undefined ? file : null;

  const main = () => {
    const change = file && changes?.find((each) => each.path === file.path);
    if (file !== null && !change) {
      return (
        <section className="source-main">
          <header className="source-bar" />
          <p className="pane-state">Reading the diff…</p>
        </section>
      );
    }
    if (file !== null && change) {
      const task = tasks.find(({ work }) => work.chat === file.chat);
      return (
        <DiffView
          key={`${placeKey(file)}:${file.side}:${file.path}`}
          place={{ repo: file.repo, chat: file.chat }}
          picked={file}
          change={change}
          look={look}
          onLook={setLook}
          run={runs[placeKey(file)] ?? IDLE}
          onRun={run}
          lead={<Where repo={file.repo} task={task} />}
          {...(task !== undefined && state !== null && project !== null
            ? chatDiff(task, file, state, project)
            : {})}
        />
      );
    }
    // One that is gone from the folder gives way to the first.
    const current = several && (several.find((repo) => repo.name === graphRepo) ?? several[0]).name;
    return (
      <GraphPanel
        key={current}
        state={state}
        repo={current ?? undefined}
        switcher={
          several && <RepoSwitcher repos={several} current={current} onPick={setGraphRepo} all={false} />
        }
        look={look}
        onLook={setLook}
      />
    );
  };

  return (
    <div
      className="source"
      onKeyDown={(event) => {
        // Escape closes the diff, unless it is a dialog's, a menu's, or the diff's own search.
        if (event.key !== "Escape" || event.defaultPrevented) return;
        if ((event.target as Element).closest(".ui-dialog, .ui-menu, .find-widget")) return;
        setPicked(null);
      }}
    >
      <Side filter={tasks.length > 0 && <Filter tasks={tasks} only={only} onPick={setShown} />}>
        <SyncBar
          // Of all of them or of none: a Fetch of those read so far would pass over the rest.
          repos={
            names.some((repo) => seen[repo ?? ""] === undefined)
              ? []
              : names.flatMap((repo) => {
                  const source = seen[repo ?? ""];
                  return source ? [{ repo, source }] : [];
                })
          }
          runs={runs}
          onRun={run}
        />
        {tasks.length > 0 && (
          <p className="source-hint">Changes grouped by task. Each chat works in its own worktree.</p>
        )}
        {/* It reads your checkout for the buttons above, also while a chat alone is shown. */}
        <div className="source-tasks" hidden={only !== ALL && only !== MINE}>
          <Checkout
            state={state}
            repos={names}
            seen={seen}
            onSeen={onSeen}
            runs={runs}
            onRun={run}
            picked={mine}
            onPick={(next, repo) => pick({ ...next, repo })}
            from={(path) => {
              const chat = applied.get(path);
              return chat === undefined ? undefined : titleOf(chat);
            }}
            unreadable={unreadable(state)}
          />
        </div>
        {state !== null && project !== null && (
          <div className="source-tasks">
            {tasks
              .filter(({ work }) => only === ALL || only === work.chat)
              .map((task) => {
                const id = task.work.chat;
                return (
                  <ChatSection
                    key={id}
                    task={task}
                    state={state}
                    project={project}
                    // The only one shown starts open.
                    open={open[id] ?? only === id}
                    onFold={(next) => setOpen((all) => ({ ...all, [id]: next }))}
                    runs={runs}
                    onRun={run}
                    picked={file?.chat === id ? file : null}
                    onPick={(next, repo) => pick({ ...next, repo, chat: id })}
                  />
                );
              })}
          </div>
        )}
        <Pulls state={state} repos={names} pulls={pulls} onRead={readPulls} onStartChat={onStartChat} />
      </Side>
      {main()}
    </div>
  );
}

function Filter({
  tasks,
  only,
  onPick,
}: {
  tasks: readonly Task[];
  only: string;
  onPick(shown: string): void;
}) {
  const alike = (title: string) => tasks.filter((task) => task.title === title).length > 1;
  const named: [id: string, name: string][] = [
    [ALL, "All tasks"],
    [MINE, YOURS],
    ...tasks.map(({ work, title }): [string, string] => [
      work.chat,
      alike(title) ? `${title} (${shortBranch(work.repos[0].branch)})` : title,
    ]),
  ];
  return (
    <Menu
      label="Tasks shown"
      text={
        <>
          <span className="shown">{named.find(([id]) => id === only)?.[1]}</span>
          <span className="caret" aria-hidden>
            ▾
          </span>
        </>
      }
      items={named.map(([id, name]): MenuItem => [name, () => onPick(id), id === only])}
    />
  );
}

/** Where a file is, in the diff's bar: the chat, then the repository. */
function Where({ task, repo }: { task?: Task; repo?: string }) {
  if (task === undefined && repo === undefined) return null;
  return (
    <span className="source-where">
      {task !== undefined && (
        <>
          <Dot tone={task.chat === null ? undefined : stateOf(task.chat).dot} aria-hidden />
          <strong title={task.title}>{task.title}</strong>
          <span aria-hidden>›</span>
        </>
      )}
      {repo !== undefined && (
        <>
          <Icon name="folder" size="sm" />
          <span className="repo">{repo}</span>
          <span aria-hidden>›</span>
        </>
      )}
    </span>
  );
}

/** What the diff of a chat's file has besides: whose it is, and the way to the chat. */
function chatDiff(task: Task, file: OpenFile, state: LiveState, project: string) {
  const repo = task.work.repos.find((each) => each.repo === (file.repo ?? null));
  if (repo === undefined) return {};
  return {
    about: <ChangedBy work={task.work} repo={repo} path={file.path} state={state} project={project} />,
    actions: <ChatActions chat={task.work.chat} show={() => showWorktree(repo)} />,
  };
}

function ChatActions({ chat, show }: { chat: string; show(): Promise<string | null> }) {
  const reveal = useReveal();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      {error !== null && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
      <Button
        onClick={() => {
          selectAgent(chat);
          reveal("chat");
        }}
      >
        Open the chat
      </Button>
      <Button onClick={() => void show().then(setError)}>Show worktree</Button>
    </>
  );
}
