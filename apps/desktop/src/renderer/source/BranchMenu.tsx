// The branch checked out, at the top of Source control's sidebar: a button that opens the
// repository's branches, with a box to filter them. A click switches to one, with your uncommitted
// changes; New branch from… starts one where you are or at any branch or commit, in several
// repositories at once. Each shows its pull request, review and checks (BranchFacts.tsx). Rename and
// Delete show on a row with the pointer or the focus on it, and Delete asks first. A chat's branch
// opens the chat instead: its agents work on it in a worktree. Each one's menu, also with a
// right-click, moves its work to another branch (../move).

import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import type { LocalBranch } from "../../main/branches";
import type { SyncResult } from "../../main/source";
import { Button, IconButton } from "../design/Button";
import { Dialog } from "../design/Dialog";
import { Field } from "../design/Field";
import { Icon } from "../design/Icon";
import { Menu } from "../design/Menu";
import { BranchHead } from "../graph/Filters";
import { type Ask as MoveAsk, branchItems, useTargets } from "../move/move";
import { useMove } from "../move/MoveDialog";
import { useReveal } from "../layout/reveal";
import { selectAgent } from "../session/selection";
import type { AgentView, LiveState } from "../tasks/state";
import { chatName } from "../team/team";
import { BranchFacts } from "./BranchFacts";
import { usePulls } from "./Pulls";
import { useBranchChecks, usePolled } from "./polled";
import type { Run, RunIn } from "./runs";
import { shortBranch } from "./shortBranch";

/** How many branches each group shows; the filter finds the rest. */
const SHOWN = 200;

/** What a dialog over the view asks for. */
type Ask =
  | { kind: "create"; name: string; branches: readonly string[] }
  | { kind: "rename"; branch: LocalBranch }
  | { kind: "delete"; branch: LocalBranch };

/** The agent whose branch it is, in that repository of the folder: a lead before its workers. */
function agentOf(state: LiveState | null, name: string, repo?: string): AgentView | undefined {
  const agents = state?.projects[0]?.agents ?? [];
  const on = agents.filter(
    (agent) =>
      agent.branch === name ||
      agent.repos?.some((each) => each.branch === name && (!repo || each.name === repo)),
  );
  return on.find((agent) => agent.parent_id === null) ?? on[0];
}

export function BranchMenu({
  text,
  label,
  state,
  repo,
  repos,
  run,
  onRun,
}: {
  /** The branch checked out, or where a detached head is. */
  text: ReactNode;
  /** What picking one does, before its name; none: it switches. */
  label?: string;
  state: LiveState | null;
  repo?: string;
  /** All of the folder's, where a new branch can be made at once. */
  repos: readonly (string | undefined)[];
  run: Run;
  onRun: RunIn;
}) {
  const id = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const git = window.openfleet.git;
  const runs = (work: () => Promise<SyncResult>) => onRun(repo ?? "", "branch", work);
  /** The focus goes back to the button, so a dialog opened from here can return it there. */
  const close = () => {
    opener.current?.focus();
    setAt(null);
  };
  const failed = run.failed?.doing === "branch" ? run.failed.error : null;
  const move = useMove(state?.projects[0]?.name ?? null);
  return (
    <>
      <button
        ref={opener}
        type="button"
        className="branch branch-opener"
        data-testid="source-branch"
        title={label === undefined ? "Switch branch" : "Commit to another branch"}
        aria-labelledby={label === undefined ? undefined : `${id}-label ${id}`}
        id={id}
        aria-haspopup="dialog"
        aria-expanded={at !== null}
        onClick={() => {
          const box = opener.current!.getBoundingClientRect();
          setAt(at === null ? { left: box.left, top: box.bottom + 4 } : null);
        }}
      >
        {text}
      </button>
      {label !== undefined && (
        <span id={`${id}-label`} hidden>
          {label}
        </span>
      )}
      {at !== null && (
        <Branches
          at={at}
          opener={opener}
          state={state}
          repo={repo}
          busy={run.busy !== null}
          onClose={close}
          onLeave={() => setAt(null)}
          onAsk={(next) => {
            close();
            setAsk(next);
          }}
          onSwitch={(name) => {
            close();
            void runs(() => git.switchBranch(name, repo));
          }}
          onMove={(asked) => {
            close();
            move.ask(asked);
          }}
        />
      )}
      {move.dialog}
      {ask !== null && (
        <AskDialog
          ask={ask}
          repo={repo}
          repos={repos.filter((each) => each !== undefined)}
          busy={run.busy !== null}
          failed={failed}
          onClose={() => setAsk(null)}
          onRun={runs}
        />
      )}
      {ask === null && failed !== null && (
        <p className="source-error" role="alert">
          {failed}
        </p>
      )}
    </>
  );
}

function Branches({
  at,
  opener,
  state,
  repo,
  busy,
  onClose,
  onLeave,
  onAsk,
  onSwitch,
  onMove,
}: {
  at: { left: number; top: number };
  opener: { current: HTMLElement | null };
  state: LiveState | null;
  repo?: string;
  busy: boolean;
  onClose(): void;
  /** The focus went elsewhere, and stays there. */
  onLeave(): void;
  onAsk(ask: Ask): void;
  onSwitch(name: string): void;
  onMove(asked: MoveAsk): void;
}) {
  const targets = useTargets(state?.projects[0]?.name ?? null, state)?.get(repo ?? "") ?? [];
  const list = usePolled(state, () => window.openfleet.git.branches(repo));
  const project = state?.projects[0]?.name ?? null;
  const [pulls] = usePulls(project, repo);
  const checks = useBranchChecks(state, project, repo);
  /** `pushed`: its name on the remote, which its pull request has. */
  const factsOf = (name: string, pushed: string, note: string | null = null) => (
    <BranchFacts
      pull={pulls?.ok ? pulls.pulls.find((pull) => pull.branch === pushed) : undefined}
      checks={checks[name]}
      note={note}
    />
  );
  const [filter, setFilter] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const reveal = useReveal();
  const wanted = filter.trim().toLowerCase();
  const matching = <T extends { name: string }>(branches: readonly T[]) =>
    branches.filter(({ name }) => name.toLowerCase().includes(wanted));
  const [chats, local] = [true, false].map((ofChats) =>
    matching(list?.local ?? []).filter(
      ({ name }) => (agentOf(state, name, repo) !== undefined) === ofChats,
    ),
  );
  const remote = matching(list?.remote ?? []);
  const matches = chats.length + local.length + remote.length;

  const onKeyDown = (event: KeyboardEvent) => {
    // Its own menus' keys are theirs.
    if ((event.target as Element).closest(".ui-menu")) return;
    if (event.key === "Escape") {
      event.preventDefault(); // or it would close the diff beside it too
      return onClose();
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const stops = [
      ...box.current!.querySelectorAll<HTMLElement>("input, .branch-pick:enabled"),
    ];
    const now = stops.indexOf(document.activeElement as HTMLElement);
    stops[(now + step + stops.length) % stops.length].focus();
  };

  const rowOf = (branch: LocalBranch) => {
    const { name, current, worktree } = branch;
    const agent = agentOf(state, name, repo);
    const archived = agent !== undefined && Boolean(state?.archived.includes(agent.id));
    const title =
      agent !== undefined
        ? archived
          ? `An archived chat's branch (${name})`
          : `Open ${chatName(agent)} (${name})`
        : worktree
          ? "Checked out in another worktree"
          : name;
    const pick = () => {
      if (agent !== undefined) {
        onLeave();
        selectAgent(agent.id);
        reveal("chat");
      } else if (current) onClose();
      else onSwitch(name);
    };
    return (
      <Row
        key={name}
        name={agent === undefined ? name : shortBranch(name)}
        title={title}
        current={current}
        disabled={archived || (agent === undefined && (worktree || (busy && !current)))}
        facts={factsOf(
          name,
          branch.pushed,
          worktree && agent === undefined ? "worktree" : null,
        )}
        onPick={pick}
        more={(at) =>
          targets.length > 0 && (
            <Menu
              label={`Actions for ${name}`}
              at={at}
              over
              head={<BranchHead name={name} chat={agent === undefined ? null : chatName(agent)} />}
              items={branchItems(name, targets, onMove, { repos: repo === undefined ? undefined : [repo] })}
            />
          )
        }
      >
        {agent === undefined && !worktree && (
          <>
            <IconButton
              icon="rename"
              label={`Rename ${name}`}
              disabled={busy}
              onClick={() => onAsk({ kind: "rename", branch })}
            />
            {!current && (
              <IconButton
                icon="delete"
                label={`Delete ${name}`}
                disabled={busy}
                onClick={() => onAsk({ kind: "delete", branch })}
              />
            )}
          </>
        )}
      </Row>
    );
  };

  return (
    <div
      ref={box}
      className="branch-menu"
      role="dialog"
      aria-label="Branches"
      tabIndex={-1}
      style={at}
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        const to = event.relatedTarget;
        // A click on the button closes it by itself.
        if (!event.currentTarget.contains(to) && to !== opener.current) onLeave();
      }}
    >
      <input
        type="text"
        autoFocus
        value={filter}
        placeholder="Filter branches"
        aria-label="Filter branches"
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => setFilter(event.target.value)}
      />
      <div className="branch-menu-list">
        <button
          type="button"
          className="branch-pick branch-new"
          disabled={busy}
          onClick={() => 
            onAsk({
              kind: "create",
              name: matches === 0 ? filter.trim() : "",
              branches: [...(list?.local ?? []), ...(list?.remote ?? [])].map(({ name }) => name),
            })
          }
        >
          <Icon name="add" size="sm" />
          New branch from…
        </button>
        {list === undefined && <p className="placeholder">Reading the branches…</p>}
        {list === null && (
          <p className="source-error" role="alert">
            Git can&rsquo;t read the branches.
          </p>
        )}
        {local.length > 0 && (
          <Group title="Local" count={local.length}>
            {local.slice(0, SHOWN).map(rowOf)}
          </Group>
        )}
        {chats.length > 0 && (
          <Group title="Chats" count={chats.length}>
            {chats.slice(0, SHOWN).map(rowOf)}
          </Group>
        )}
        {remote.length > 0 && (
          <Group title="Remote" count={remote.length}>
            {remote.slice(0, SHOWN).map(({ name }) => (
              <Row
                key={name}
                name={name}
                title={name}
                disabled={busy}
                facts={
                  name.startsWith("origin/") ? factsOf(name, name.slice("origin/".length)) : null
                }
                onPick={() => onSwitch(name)}
              />
            ))}
          </Group>
        )}
        {list && wanted !== "" && matches === 0 && (
          <p className="placeholder">No branch matches</p>
        )}
      </div>
    </div>
  );
}

function Group({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h3>{title}</h3>
      <ul>{children}</ul>
      {count > SHOWN && <p className="placeholder">and {count - SHOWN} more</p>}
    </section>
  );
}

function Row({
  name,
  title,
  current = false,
  disabled,
  facts,
  onPick,
  more,
  children,
}: {
  name: string;
  title: string;
  current?: boolean;
  disabled: boolean;
  facts: ReactNode;
  onPick(): void;
  /** Its menu, at the pointer after a right-click. */
  more?(at: { x: number; y: number } | null): ReactNode;
  children?: ReactNode;
}) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const actions = more?.(at);
  return (
    <li
      className="branch-row with-actions"
      onContextMenu={(event) => {
        if (!actions) return;
        event.preventDefault();
        setAt({ x: event.clientX, y: event.clientY });
      }}
    >
      <button
        type="button"
        className="branch-pick"
        title={title}
        aria-current={current || undefined}
        disabled={disabled}
        onClick={onPick}
      >
        <span className="branch-check">{current && <Icon name="check" size="sm" />}</span>
        <span className="branch-name">{name}</span>
        {facts}
      </button>
      {(actions || children) && (
        <span className="row-actions">
          {children}
          {actions}
        </span>
      )}
    </li>
  );
}

/** Where a new branch starts, and the repositories it is made in. */
function NewBranch({
  branches,
  from,
  onFrom,
  repos,
  picked,
  onPicked,
}: {
  branches: readonly string[];
  from: string;
  onFrom(from: string): void;
  repos: readonly string[];
  picked: readonly string[];
  onPicked(picked: string[]): void;
}) {
  const id = useId();
  return (
    <>
      <div>
        <Field label="From">
          <input
            type="text"
            list={id}
            value={from}
            placeholder="Where you are, or any branch or commit"
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => onFrom(event.target.value)}
          />
        </Field>
        <datalist id={id}>
          {branches.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      </div>
      {repos.length > 1 && (
        <fieldset className="branch-repos">
          <legend>In</legend>
          {repos.map((repo) => (
            <label key={repo}>
              <input
                type="checkbox"
                checked={picked.includes(repo)}
                onChange={() =>
                  onPicked(repos.filter((each) => (each === repo) !== picked.includes(each)))
                }
              />
              {repo}
            </label>
          ))}
        </fieldset>
      )}
    </>
  );
}

const TITLES = { create: "New branch", rename: "Rename branch" } as const;

function AskDialog({
  ask,
  repo,
  repos,
  busy,
  failed,
  onClose,
  onRun,
}: {
  ask: Ask;
  repo?: string;
  repos: readonly string[];
  busy: boolean;
  /** Why the view's last action on a branch failed. */
  failed: string | null;
  onClose(): void;
  onRun(work: () => Promise<SyncResult>): Promise<boolean>;
}) {
  const git = window.openfleet.git;
  const [name, setName] = useState(ask.kind === "create" ? ask.name : ask.branch.name);
  const [from, setFrom] = useState("");
  const [picked, setPicked] = useState<readonly string[]>(repo === undefined ? [] : [repo]);
  // An earlier failure is not this dialog's to show.
  const [tried, setTried] = useState(false);
  const act = async (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    const done = await onRun(() =>
      ask.kind === "create"
        ? git.createBranch(name, from.trim() || undefined, repo === undefined ? undefined : [...picked])
        : ask.kind === "rename"
          ? git.renameBranch(ask.branch.name, name, repo)
          : git.deleteBranch(ask.branch.name, ask.branch.head, repo),
    );
    if (done) onClose();
  };
  const error = tried && !busy ? failed : null;
  const isSame = ask.kind === "rename" && name.trim() === ask.branch.name;

  if (ask.kind === "delete") {
    return (
      <Dialog title={`Delete ${ask.branch.name}?`} onClose={onClose}>
        <Delete branch={ask.branch.name} repo={repo} busy={busy} onClose={onClose} onSubmit={act}>
          {error !== null && (
            <p className="source-error" role="alert">
              {error}
            </p>
          )}
        </Delete>
      </Dialog>
    );
  }
  return (
    <Dialog title={TITLES[ask.kind]} onClose={onClose}>
      <form className="source-discard" onSubmit={(event) => void act(event)}>
        <Field label="Name" error={error}>
          <input
            type="text"
            autoFocus
            value={name}
            spellCheck={false}
            autoComplete="off"
            onFocus={(event) => event.target.select()}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        {ask.kind === "create" && (
          <NewBranch
            branches={ask.branches}
            from={from}
            onFrom={setFrom}
            repos={repos}
            picked={picked}
            onPicked={setPicked}
          />
        )}
        <div className="source-discard-actions">
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            type="submit"
            disabled={
              busy || name.trim() === "" || isSame || (repo !== undefined && picked.length === 0)
            }
          >
            {ask.kind === "create" ? "Create" : "Rename"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** What a delete loses, counted first: until then it can't be confirmed. */
function Delete({
  branch,
  repo,
  busy,
  onClose,
  onSubmit,
  children,
}: {
  branch: string;
  repo?: string;
  busy: boolean;
  onClose(): void;
  onSubmit(event: FormEvent): Promise<void>;
  children: ReactNode;
}) {
  const [lost, setLost] = useState<number | null | undefined>(undefined);
  useEffect(() => {
    let gone = false;
    window.openfleet.git.onlyOnBranch(branch, repo).then(
      (count) => !gone && setLost(count),
      () => !gone && setLost(null),
    );
    return () => {
      gone = true;
    };
  }, [branch, repo]);
  const words =
    lost === undefined
      ? "Reading its commits…"
      : lost === null
        ? "Git can't say whether its commits are on another branch."
        : lost === 0
          ? "Its commits are on another branch too."
          : lost === 1
            ? "1 commit is only on this branch, and is lost with it."
            : `${lost} commits are only on this branch, and are lost with it.`;
  return (
    <form className="source-discard" onSubmit={(event) => void onSubmit(event)}>
      <p>{words}</p>
      {children}
      <div className="source-discard-actions">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={busy || lost === undefined || lost === null}>
          Delete
        </Button>
      </div>
    </form>
  );
}
