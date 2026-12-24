// The Source control view (ADR 0013): the folder's Git as in VS Code. A sidebar with the branch
// and Fetch, Pull and Push (and a remote URL to add when there is none), the changes not yet
// committed, the commits to push and to pull, each chat's branch with its state, and the open
// pull requests with their checks and the comments waiting for you; beside it, the branch graph
// with each chat's agents marked on its branch. A folder without Git gets Initialize Git
// (NoGit.tsx). A pull request opened outside the app can be opened as a chat: its head is
// fetched into a local branch (src/main/pullChat.ts), and New chat opens on that branch.
// Everything comes from the window's folder (src/main/source.ts, src/main/forge.ts).

import { useCallback, useEffect, useState } from "react";

import type { PullSummary, PullsResult } from "../../main/forge";
import type { Change, ChangeKind, SourceCommit, SourceState, SyncAction } from "../../main/source";
import { stateOf } from "../chats/list";
import { useChatRows } from "../chats/open";
import { Button } from "../design/Button";
import { Dot } from "../design/Badge";
import { Field } from "../design/Field";
import { ForgeProblem } from "../forge/SignIn";
import { CHECKS, CHECKS_TONE, GraphPanel } from "../graph/GraphPanel";
import { useReveal } from "../layout/reveal";
import { HEAD_MS } from "../layout/useHead";
import { selectAgent } from "../session/selection";
import type { AgentView, LiveState } from "../tasks/state";
import { statusOf, statusTone } from "../tasks/tree";
import { useLiveState } from "../tasks/useLiveState";
import { gitChanged, useGitChanges } from "./changed";
import { NoGit, withoutGit } from "./NoGit";

export function SourcePanel({ onStartChat }: { onStartChat(branch: string): void }) {
  return (
    <div className="source">
      <SourceSide onStartChat={onStartChat} />
      <div className="source-graph">
        <GraphPanel />
      </div>
    </div>
  );
}

/** What the last read gave: not read yet, no Git, or the folder's state. */
type Read = { kind: "reading" } | { kind: "none" } | { kind: "read"; source: SourceState };

/** What runs: Fetch, Pull, Push, or Add remote. */
type Doing = SyncAction | "remote";

const DOING: Record<Doing, string> = {
  fetch: "Fetching…",
  pull: "Pulling…",
  push: "Pushing…",
  remote: "Adding the remote…",
};
const DONE: Record<Doing, string> = {
  fetch: "Fetched.",
  pull: "Pulled.",
  push: "Pushed.",
  remote: "Added origin. Publish pushes your branch to it.",
};

function SourceSide({ onStartChat }: { onStartChat(branch: string): void }) {
  const { state } = useLiveState();
  const read = useSource(state);
  const [busy, setBusy] = useState<Doing | null>(null);
  const [said, setSaid] = useState<{ text: string; failed: boolean } | null>(null);

  const run = async (action: Doing, url = "") => {
    setBusy(action);
    setSaid(null);
    try {
      const result =
        action === "remote"
          ? await window.openfleet.git.addRemote(url)
          : await window.openfleet.git.sync(action);
      setSaid(
        result.ok ? { text: DONE[action], failed: false } : { text: result.error, failed: true },
      );
    } catch (error) {
      setSaid({ text: error instanceof Error ? error.message : String(error), failed: true });
    } finally {
      setBusy(null);
      gitChanged();
    }
  };

  return (
    <section className="source-side" aria-label="Source control">
      {read.kind === "reading" && <p className="placeholder">Reading Git…</p>}
      {read.kind === "none" && (
        <NoGit project={(withoutGit(state) ?? state?.projects[0])?.name ?? null} />
      )}
      {read.kind === "read" && (
        <>
          <Branch
            source={read.source}
            busy={busy}
            onRun={(action) => void run(action)}
            onAddRemote={(url) => void run("remote", url)}
          />
          {busy !== null && (
            <p className="source-said" role="status">
              {DOING[busy]}
            </p>
          )}
          {said !== null &&
            (said.failed ? (
              <p className="source-said error" role="alert">
                {said.text}
              </p>
            ) : (
              <p className="source-said" role="status">
                {said.text}
              </p>
            ))}
          <Changes changes={read.source.changes} />
          <Commits
            title="To push"
            commits={read.source.toPush}
            count={read.source.ahead}
            empty="Nothing to push."
          />
          <Commits
            title="To pull"
            commits={read.source.toPull}
            count={read.source.behind}
            empty="Nothing to pull."
          />
        </>
      )}
      <ChatsAndPulls state={state} onStartChat={onStartChat} />
    </section>
  );
}

/** The folder's state: read at first, when an agent's branch or status changes, after a Fetch,
 *  Pull or Push, when the window comes to the front, and every HEAD_MS. What is shown stays
 *  when a later read fails. */
function useSource(state: LiveState | null): Read {
  const [read, setRead] = useState<Read>({ kind: "reading" });
  const agents = state?.projects.flatMap((project) => project.agents) ?? [];
  const key = agents.map((agent) => `${agent.id}:${agent.branch}:${agent.status}`).join("\n");
  const changes = useGitChanges();

  useEffect(() => {
    let latest = 0;
    let gone = false;
    const load = () => {
      const ticket = ++latest;
      window.openfleet.git.source().then(
        (source) => {
          if (gone || ticket !== latest) return;
          setRead(source === null ? { kind: "none" } : { kind: "read", source });
        },
        () => {},
      );
    };
    load();
    const timer = setInterval(load, HEAD_MS);
    window.addEventListener("focus", load);
    return () => {
      gone = true;
      clearInterval(timer);
      window.removeEventListener("focus", load);
    };
  }, [key, changes]);

  return read;
}

function Branch({
  source,
  busy,
  onRun,
  onAddRemote,
}: {
  source: SourceState;
  busy: Doing | null;
  onRun(action: SyncAction): void;
  onAddRemote(url: string): void;
}) {
  const noRemote = source.remotes.length === 0;
  const detached = source.branch === null;
  const why = (action: SyncAction): string | undefined => {
    if (noRemote) return "This folder has no remote.";
    if (action === "fetch") return undefined;
    if (detached) return "No branch is checked out.";
    if (action === "pull" && source.upstream === null) return "This branch isn't on a remote yet.";
    return undefined;
  };
  const button = (action: SyncAction, label: string) => {
    const reason = why(action);
    return (
      <Button
        variant={action === "push" && (source.ahead ?? 1) > 0 && !reason ? "primary" : "secondary"}
        disabled={busy !== null || reason !== undefined}
        title={reason}
        onClick={() => onRun(action)}
      >
        {label}
      </Button>
    );
  };

  return (
    <div className="source-branch">
      <h3>Branch</h3>
      <p>
        <span className="branch" data-testid="source-branch">
          {source.branch ?? `Detached at ${source.head ?? "no commit"}`}
        </span>{" "}
        {source.upstream !== null ? (
          <span className="upstream">
            {source.upstream}
            {source.ahead !== null && ` · ↑${source.ahead} ↓${source.behind}`}
          </span>
        ) : (
          !detached && (
            <span className="upstream">{noRemote ? "No remote" : "Not on a remote yet"}</span>
          )
        )}
      </p>
      <div className="source-actions">
        {button("fetch", "Fetch")}
        {button("pull", "Pull")}
        {button("push", source.upstream === null && !detached && !noRemote ? "Publish" : "Push")}
      </div>
      {noRemote && <AddRemote busy={busy !== null} onAdd={onAddRemote} />}
    </div>
  );
}

/** A remote URL for a folder that has none: it becomes origin, and Push publishes to it. */
function AddRemote({ busy, onAdd }: { busy: boolean; onAdd(url: string): void }) {
  const [url, setUrl] = useState("");
  return (
    <form
      className="source-remote"
      onSubmit={(event) => {
        event.preventDefault();
        onAdd(url);
      }}
    >
      <Field label="Remote URL" hint="It becomes origin, and Push publishes your branch to it.">
        <input
          type="text"
          value={url}
          placeholder="https://github.com/my-org/my-app.git"
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setUrl(event.target.value)}
        />
      </Field>
      <Button type="submit" disabled={busy || url.trim() === ""}>
        Add remote
      </Button>
    </form>
  );
}

const LETTER: Record<ChangeKind, string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  copied: "C",
  untracked: "U",
  conflicted: "!",
};

const KIND: Record<ChangeKind, string> = {
  modified: "Modified",
  added: "Added",
  deleted: "Deleted",
  renamed: "Renamed",
  copied: "Copied",
  untracked: "Untracked",
  conflicted: "Conflict",
};

function Changes({ changes }: { changes: Change[] }) {
  return (
    <section className="source-list" aria-label="Changes">
      <h3>
        Changes <span className="count">{changes.length}</span>
      </h3>
      {changes.length === 0 ? (
        <p className="placeholder">No uncommitted changes.</p>
      ) : (
        <ul>
          {changes.map((change) => (
            <li key={change.path} className="change" data-kind={change.kind}>
              <span className="kind" title={KIND[change.kind]} aria-label={KIND[change.kind]}>
                {LETTER[change.kind]}
              </span>
              <span
                className="path"
                title={change.from ? `${change.from} → ${change.path}` : change.path}
              >
                {change.path}
              </span>
              {change.staged && <span className="staged">staged</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Commits({
  title,
  commits,
  count,
  empty,
}: {
  title: string;
  commits: SourceCommit[];
  /** How many there are; null without an upstream to count from. */
  count: number | null;
  empty: string;
}) {
  if (count === null) return null;
  return (
    <section className="source-list" aria-label={title}>
      <h3>
        {title} <span className="count">{count}</span>
      </h3>
      {count === 0 ? (
        <p className="placeholder">{empty}</p>
      ) : (
        <ul>
          {commits.map((commit) => (
            <li
              key={commit.hash}
              className="source-commit"
              title={`${commit.hash.slice(0, 7)} · ${commit.author}`}
            >
              {commit.message}
            </li>
          ))}
          {count > commits.length && (
            <li className="placeholder">and {count - commits.length} more</li>
          )}
        </ul>
      )}
    </section>
  );
}

/** The chats' branches with their state, and the open pull requests. A pull request of a chat's
 *  branch opens that chat's Pull request tab; any other can be opened as a new chat. */
function ChatsAndPulls({
  state,
  onStartChat,
}: {
  state: LiveState | null;
  onStartChat(branch: string): void;
}) {
  const project = state?.projects[0] ?? null;
  const [pulls, readPulls] = usePulls(project?.name ?? null);
  const rows = useChatRows();
  const reveal = useReveal();
  if (project === null) return null;

  const archived = new Set(state?.archived ?? []);
  const leads = project.agents.filter(
    (agent) => agent.parent_id === null && agent.branch !== null && !archived.has(agent.id),
  );
  const leadOf = (branch: string) => leads.find((lead) => lead.branch === branch);
  const open = (lead: AgentView, tab: "chat" | "pr") => {
    selectAgent(lead.id);
    reveal(tab);
  };
  const list = pulls?.ok ? pulls.pulls : [];

  return (
    <>
      <section className="source-list" aria-label="Chats' branches">
        <h3>
          Chats <span className="count">{leads.length}</span>
        </h3>
        {leads.length === 0 ? (
          <p className="placeholder">No chat has a branch yet.</p>
        ) : (
          <ul>
            {leads.map((lead) => {
              const row = rows.find((chat) => chat.id === lead.id);
              const chatState = row ? stateOf(row) : null;
              const pull = list.find((each) => each.branch === lead.branch);
              return (
                <li key={lead.id} className="source-chat">
                  <button type="button" className="row" onClick={() => open(lead, "chat")}>
                    {chatState ? (
                      <Dot tone={chatState.dot} title={chatState.label} data-state={chatState.id} />
                    ) : (
                      <Dot tone={statusTone(lead)} title={statusOf(lead)} />
                    )}
                    <span className="title">{row?.title ?? lead.name}</span>
                    <span className="branch">{lead.branch}</span>
                    {pull !== undefined && <span className="number">#{pull.number}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <section className="source-list" aria-label="Pull requests">
        <h3>
          Pull requests <span className="count">{list.length}</span>
        </h3>
        {pulls === null ? (
          <p className="placeholder">Reading the pull requests…</p>
        ) : !pulls.ok ? (
          <ForgeProblem className="notice" message={pulls.error} onSignedIn={readPulls} />
        ) : list.length === 0 ? (
          <p className="placeholder">No open pull requests.</p>
        ) : (
          <ul>
            {list.map((pull) => (
              <PullRow
                key={pull.number}
                pull={pull}
                project={project.name}
                lead={leadOf(pull.branch)}
                onOpen={open}
                onStartChat={onStartChat}
              />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

function PullRow({
  pull,
  project,
  lead,
  onOpen,
  onStartChat,
}: {
  pull: PullSummary;
  project: string;
  lead: AgentView | undefined;
  onOpen(lead: AgentView, tab: "pr"): void;
  onStartChat(branch: string): void;
}) {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const openAsChat = async () => {
    setOpening(true);
    setError(null);
    try {
      const result = await window.openfleet.git.openPull(project, pull.number);
      if (result.ok) onStartChat(result.branch);
      else setError(result.error);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setOpening(false);
    }
  };
  const body = (
    <>
      <Dot tone={CHECKS_TONE[pull.checks]} title={CHECKS[pull.checks]} />
      <span className="number">#{pull.number}</span>
      <span className="title">{pull.title}</span>
      {pull.draft && <span className="draft">draft</span>}
      <span className="checks">{CHECKS[pull.checks]}</span>
      {pull.unresolved !== null && pull.unresolved > 0 && (
        <span className="unresolved">
          {pull.unresolved} {pull.unresolved === 1 ? "comment waits" : "comments wait"} for you
        </span>
      )}
    </>
  );
  return (
    <li className="source-pull" aria-label={`#${pull.number} ${pull.title}`}>
      {lead === undefined ? (
        <>
          <div className="row">{body}</div>
          <Button disabled={opening} onClick={() => void openAsChat()}>
            {opening ? "Opening…" : "Open as chat"}
          </Button>
          {error !== null && <p className="notice">{error}</p>}
        </>
      ) : (
        <button type="button" className="row" onClick={() => onOpen(lead, "pr")}>
          {body}
        </button>
      )}
    </li>
  );
}

/** The project's open pull requests, read again when one changes on the host, and a way to
 *  read them again (after a sign-in). */
function usePulls(project: string | null): [PullsResult | null, () => void] {
  const [pulls, setPulls] = useState<PullsResult | null>(null);
  const [asked, setAsked] = useState(0);
  const changes = useGitChanges();
  useEffect(() => {
    if (project === null) return;
    let gone = false;
    const load = (quiet: boolean) =>
      window.openfleet.git
        .pulls(project)
        // A later failure nobody asked for leaves what is shown.
        .then((result) => !gone && (result.ok || !quiet) && setPulls(result))
        .catch(() => {});
    void load(false);
    const stop = window.openfleet.git.onPullsChanged(() => void load(true));
    return () => {
      gone = true;
      stop();
    };
  }, [project, changes, asked]);
  return [pulls, useCallback(() => setAsked((n) => n + 1), [])];
}
