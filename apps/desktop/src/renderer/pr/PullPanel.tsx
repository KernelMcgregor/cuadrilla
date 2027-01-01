// The open chat's Pull request tab: the pull or merge request of the chat's task (its lead's
// branch), from the main process (src/main/pullView.ts). What it is, then a card per comment
// thread (./Thread), the ones that wait first; beside them its checks, merging it or asking for
// changes, and the issues it closes (./Side). Its diff is the Changes tab's. A thread can be sent
// to the agent that owns its file, else to the task's lead, and every unresolved one at once to
// the lead with Ask for changes (./review.ts); what someone outside the repo's collaborators
// wrote asks for your OK first. It is read again when another chat opens, when an agent of the
// project changes status, when the main process finds the pull request changed on the host
// (src/main/pullSync.ts), and on Refresh. Under it, the pull requests that wait for the user's
// review (./ReviewRequests); for a review task, its draft review instead of a pull request
// (./ReviewDraft). In a folder of several repositories the chat has a pull request in each it
// changed, merged by itself: a switcher picks the one shown.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { ReviewThread } from "@openfleet/forge";

import type { SyncStatus } from "../../main/pullSync";
import type { PostResult, PullView, PullViewResult } from "../../main/pullView";
import { reviewOf } from "../../main/task";
import { LandButton } from "../chats/LandMenu";
import { NoChat } from "../chats/NoChat";
import { useOpenChat } from "../chats/open";
import { LEAD } from "../design/Avatar";
import { Dot } from "../design/Badge";
import { Button, IconButton } from "../design/Button";
import { Counts } from "../design/Counts";
import { Dictation } from "../dictation/Dictation";
import { useDictated } from "../dictation/useDictated";
import { ForgeProblem } from "../forge/SignIn";
import { useSelectedAgent } from "../session/selection";
import { RepoSwitcher } from "../source/Repos";
import type { AgentView, LiveState } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import { shownName } from "../team/team";
import { Approver, useChatRun } from "./Approver";
import { members, outsidersIn, recipientOf, taskLead, threadMessage } from "./review";
import { ReviewDraftPanel } from "./ReviewDraft";
import { ReviewRequests } from "./ReviewRequests";
import { Checks, Linked, MergeButton, useMerge } from "./Side";
import { Actions, AskFirst, printOf, Thread, type ThreadActions } from "./Thread";
import { shortBranch } from "../source/shortBranch";

const STATE_LABEL = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" } as const;

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

export function PullPanel() {
  const { state, starts } = useLiveState();
  // The chat's lead: another agent of the same chat shows the same pull request. A chat cleaned
  // up here has left the live state: what was selected stays, to say so.
  const selected = useSelectedAgent();
  const agentId = useOpenChat()?.id ?? selected;
  const projects = state?.projects ?? [];
  const project = projects.find((p) => p.agents.some((a) => a.id === agentId)) ?? null;
  const current = project?.name ?? null;
  // A review task has no pull request of its own: it shows its draft review instead.
  const lead = project && agentId !== null ? taskLead(project, agentId) : null;
  const reviewing = lead !== null && reviewOf(lead) !== null;
  const statuses = project?.agents.map((a) => `${a.id}:${a.status}`).join("\n") ?? "";
  return (
    <>
      {agentId === null ? (
        <NoChat>A chat's pull request shows here.</NoChat>
      ) : reviewing && lead !== null ? (
        // Keyed by the lead: selecting another agent of the same review keeps the edits.
        <ReviewDraftPanel key={lead.id} agentId={lead.id} readKey={`${starts}\n${statuses}`} />
      ) : (
        <TaskPull key={agentId} agentId={agentId} state={state} />
      )}
      {state !== null && (
        <ReviewRequests
          projects={projects}
          archived={state.archived}
          current={current}
          open={agentId === null || project === null}
        />
      )}
    </>
  );
}

function TaskPull({ agentId, state }: { agentId: string; state: LiveState | null }) {
  const [last, setLast] = useState<{ repo?: string; result: PullViewResult } | null>(null);
  const [reading, setReading] = useState(false);
  // Kept here: once cleaned up, the task leaves the live state and the pull request with it.
  const [cleaned, setCleaned] = useState(false);
  const latest = useRef(0);
  const [picked, setPicked] = useState<string | null>(null);

  const project = state?.projects.find((p) => p.agents.some((a) => a.id === agentId));
  const lead = project ? taskLead(project, agentId) : null;
  const archived = state?.archived;
  const team = useMemo(
    () =>
      project && lead
        ? members(project, lead).filter((agent) => !archived?.includes(agent.id))
        : [],
    [project, lead, archived],
  );
  const task = useMemo(() => (lead ? { lead, team } : null), [lead, team]);
  // The repositories the chat changed, in a folder of several; the one shown.
  const repos = (lead?.repos ?? []).filter((each) => each.changed);
  const repo = (repos.find((each) => each.name === picked) ?? repos[0])?.name;
  // Another repository's pull request is not this one's.
  const result = last !== null && last.repo === repo ? last.result : null;
  // Commits land when an agent's turn ends: a change of status is worth a new read.
  const key =
    state === null
      ? null
      : (project?.agents.map((a) => `${a.id}:${a.branch}:${a.status}`).join("\n") ?? "");

  /** `quiet`: nobody asked for it, so a failure leaves what is shown, and a reply being
   *  written with it. */
  const read = useCallback(
    async (quiet = false) => {
      const ticket = ++latest.current;
      setReading(true);
      const show = (next: PullViewResult) => {
        if (ticket === latest.current) {
          setLast((now) =>
            quiet && !next.ok && now?.repo === repo && now?.result.ok ? now : { repo, result: next },
          );
        }
      };
      try {
        show(await window.openfleet.git.pull(agentId, repo));
      } catch (failure) {
        show({ ok: false, error: message(failure) });
      } finally {
        if (ticket === latest.current) setReading(false);
      }
    },
    [agentId, repo],
  );
  useEffect(() => {
    // Not before the live state: its first arrival would only read it all again.
    if (key !== null) void read();
  }, [read, key]);

  const branch = result?.ok ? result.branch : null;
  useEffect(
    () =>
      window.openfleet.git.onPullsChanged((branches) => {
        if (branch === null || branches.includes(branch)) void read(true);
      }),
    [read, branch],
  );

  if (state === null) return <p className="tab-empty">Waiting for the service…</p>;

  const again = (
    <Button onClick={() => void read()} disabled={reading}>
      Refresh
    </Button>
  );
  return (
    <div className="pr" aria-busy={reading}>
      {repos.length > 1 && !cleaned && (
        <div className="pr-repos">
          <RepoSwitcher
            repos={repos.map(({ name }) => ({ name }))}
            current={repo ?? null}
            onPick={setPicked}
          />
        </div>
      )}
      {cleaned ? (
        <p className="tab-empty">This chat is in the Archive.</p>
      ) : result === null ? (
        <p className="tab-empty">Reading the pull request…</p>
      ) : !result.ok ? (
        <div className="tab-empty">
          <ForgeProblem className="error" message={result.error} onSignedIn={() => void read()} />
          {again}
        </div>
      ) : result.view === null ? (
        <div className="tab-empty">
          <p>
            No pull request from <code title={result.branch}>{shortBranch(result.branch)}</code> yet.
          </p>
          {lead && project && (
            <LandButton
              project={project.name}
              chatId={lead.id}
              variant="primary"
              onShowPull={() => void read()}
            />
          )}
          {again}
        </div>
      ) : (
        <Pull
          key={repo}
          agentId={agentId}
          repo={repo}
          repos={repos.map((each) => each.name)}
          view={result.view}
          task={task}
          project={project?.name ?? null}
          readKey={key ?? ""}
          reading={reading}
          onRefresh={() => void read()}
          onPosted={() => void read(true)}
          onCleaned={() => setCleaned(true)}
        />
      )}
    </div>
  );
}

/** Every review thread of the view and every comment: the ones that wait, then the plain
 *  comments, which are never done with, then the resolved ones. */
function allThreads(view: PullView): ReviewThread[] {
  const all = [
    ...view.files.flatMap((f) => [...f.threads, ...f.lines.flatMap((l) => l.threads ?? [])]),
    ...view.elsewhere,
    ...view.general,
  ];
  const place = (thread: ReviewThread) => (thread.resolved ? 2 : thread.plain ? 1 : 0);
  return all.sort((a, b) => place(a) - place(b));
}

function Pull({
  agentId,
  repo,
  repos,
  view,
  task,
  project,
  readKey,
  reading,
  onRefresh,
  onPosted,
  onCleaned,
}: {
  agentId: string;
  /** The repository it is in, and all those the chat changed, in a folder of several. */
  repo?: string;
  repos: readonly string[];
  view: PullView;
  task: { lead: AgentView; team: AgentView[] } | null;
  project: string | null;
  /** Changes when the project's agents do. */
  readKey: string;
  reading: boolean;
  onRefresh(): void;
  /** The host has something new from here: read it again. */
  onPosted(): void;
  onCleaned(): void;
}) {
  const { pull } = view;
  const shown = pull.draft && pull.state === "open" ? "draft" : pull.state;
  const [resolve, setResolve] = useState(false);
  // The threads sent from here, as they read then: a new comment makes one unsent again.
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set());
  const [sending, setSending] = useState(false);
  const threads = useMemo(() => allThreads(view), [view]);
  const run = useChatRun(project, task?.lead.id ?? agentId, readKey);

  const deliver = useCallback(
    async (to: AgentView, text: string, threads: ReviewThread[]): Promise<string | null> => {
      setSending(true);
      try {
        const path = `/api/agents/${encodeURIComponent(to.id)}/messages`;
        await window.openfleet.agentd.call("POST", path, { message: text });
        setSent((last) => new Set([...last, ...threads.map((thread) => printOf([thread]))]));
        return null;
      } catch (failure) {
        return message(failure);
      } finally {
        setSending(false);
      }
    },
    [],
  );
  const written = (threads: ReviewThread[], to: AgentView) =>
    threadMessage(view, threads, {
      team: task?.team ?? [],
      resolve,
      repo,
      ...(task !== null && to.id !== task.lead.id && { lead: task.lead }),
    });
  const post = async (run: () => Promise<PostResult>): Promise<string | null> => {
    try {
      const result = await run();
      if (!result.ok) return result.error;
    } catch (failure) {
      return message(failure);
    }
    onPosted();
    return null;
  };
  const actions: ThreadActions = {
    send:
      task === null
        ? null
        : (thread) => {
            const to = recipientOf(thread, task.lead, task.team, repo);
            return deliver(to, written([thread], to), [thread]);
          },
    recipient: (thread) =>
      task === null
        ? ""
        : shownName(recipientOf(thread, task.lead, task.team, repo), task.lead.id),
    sent: (thread) => sent.has(printOf([thread])),
    sending,
    reply: (threadId, body) => post(() => window.openfleet.git.reply(agentId, threadId, body, repo)),
    resolve: (threadId) => post(() => window.openfleet.git.resolve(agentId, threadId, repo)),
    apply: (threadId, commentId, index) =>
      post(() => window.openfleet.git.applySuggestion(agentId, threadId, commentId, index, repo)),
  };
  const merge = useMerge(view, async () => {
    const result = await window.openfleet.git.merge(agentId, pull.headSha, repo);
    // Also after a refusal: what it was refused for shows then.
    onPosted();
    return result;
  });

  const lines = view.files.flatMap((file) => file.lines);
  const added = lines.filter((line) => line.kind === "add").length;
  const removed = lines.filter((line) => line.kind === "del").length;
  const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
  const comments = threads.reduce((sum, thread) => sum + thread.comments.length, 0);

  return (
    <Actions.Provider value={actions}>
      <div className="pr-layout">
        <div className="pr-main">
          <header className="pr-head">
            <h2>{pull.title}</h2>
            <button
              type="button"
              className="pr-chip"
              title={`Copy ${pull.url}`}
              aria-label={`Copy the link of #${pull.number}`}
              onClick={() => void navigator.clipboard?.writeText(pull.url)}
            >
              #{pull.number}
            </button>
            <span className="pr-chip" data-state={shown}>
              {STATE_LABEL[shown]}
            </span>
            <IconButton icon="reload" label="Refresh" disabled={reading} onClick={onRefresh} />
          </header>
          <p className="pr-facts">
            <code>{pull.sourceBranch}</code> → <code>{pull.targetBranch}</code>
            {pull.commits !== null && ` · ${count(pull.commits, "commit")}`}
            {` · ${count(view.files.length, "file")} `}
            <Counts added={added} removed={removed} />
            {pull.closes.length > 0 && ` · closes ${pull.closes.join(", ")}`}
          </p>
          <div className="pr-sync">
            <Synced host={view.kind === "github" ? "GitHub" : "GitLab"} />
            <span>
              {" · "}
              {view.commentsRead ? (
                count(comments, "comment")
              ) : (
                <span className="error">the comments couldn't be read</span>
              )}
              {view.unresolved !== null && view.unresolved > 0 && ` · ${view.unresolved} unresolved`}
            </span>
            {task !== null && (
              <label>
                Agents may resolve
                <input
                  type="checkbox"
                  checked={resolve}
                  onChange={(event) => setResolve(event.target.checked)}
                />
              </label>
            )}
          </div>
          {run !== null && <Approver run={run} merge={merge} />}
          {threads.map((thread) => (
            <Thread key={thread.id} thread={thread} files={view.files} />
          ))}
        </div>
        <aside className="pr-side">
          <Checks agentId={agentId} repo={repo} view={view} />
          {pull.state === "open" && (
            <section className="pr-side-card" aria-label="Merge or ask for changes">
              <MergeButton view={view} merge={merge} />
              {task !== null && project !== null && (
                <LandButton
                  project={project}
                  chatId={task.lead.id}
                  text="Land another way"
                />
              )}
              {task !== null && (
                <AskForChanges
                  // A plain comment is never done with, so it is only sent on its own.
                  unresolved={threads.filter((thread) => !thread.resolved && !thread.plain)}
                  sending={sending}
                  onSend={(text, threads) =>
                    deliver(
                      task.lead,
                      [text, threads.length > 0 && written(threads, task.lead)]
                        .filter(Boolean)
                        .join("\n\n"),
                      threads,
                    )
                  }
                />
              )}
            </section>
          )}
          {task !== null && pull.state === "merged" && (
            <CleanUp
              lead={task.lead}
              merged={async () => (repo === undefined ? pull.headSha : mergedHeads(agentId, repos))}
              onCleaned={onCleaned}
            />
          )}
          <Linked view={view} />
        </aside>
      </div>
    </Actions.Provider>
  );
}

/** Whether what is shown follows the host, or waits for its rate limit. */
function Synced({ host }: { host: string }) {
  const [sync, setSync] = useState<SyncStatus | null>(null);
  useEffect(() => {
    const stop = window.openfleet.git.onSyncStatus(setSync);
    window.openfleet.git.syncStatus().then(
      (now) => setSync((seen) => seen ?? now),
      () => {},
    );
    return stop;
  }, []);
  const late = sync?.delayed === true;
  return (
    <>
      <Dot tone={late ? "waiting" : "working"} />
      <span>{late ? `${host} is slow to sync` : `Synced with ${host}, live`}</span>
    </>
  );
}

/** What you want changed, to the lead: your words, every unresolved thread, or both. */
function AskForChanges({
  unresolved,
  sending,
  onSend,
}: {
  unresolved: ReviewThread[];
  sending: boolean;
  /** Why it failed, or null once sent. */
  onSend(text: string, threads: ReviewThread[]): Promise<string | null>;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [along, setAlong] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState<string | null>(null);
  const dictated = useDictated();
  const chosen = along ? unresolved : [];
  const people = outsidersIn(chosen);
  const inside = chosen.filter((thread) => outsidersIn([thread]) === null);
  const asking = people !== null && asked === printOf(chosen);
  const count = unresolved.length;

  const send = async (threads: ReviewThread[]) => {
    setAsked(null);
    const failed = await onSend(text.trim(), threads);
    setError(failed);
    if (failed !== null) return;
    setText("");
    setOpen(false);
  };

  if (!open) return <Button onClick={() => setOpen(true)}>Ask for changes</Button>;
  return (
    <form
      className="pr-ask-changes"
      aria-label="Ask for changes"
      onSubmit={(event) => {
        event.preventDefault();
        if (dictated.dictating) return;
        if (people === null) void send(chosen);
        else setAsked(printOf(chosen));
      }}
    >
      <textarea
        aria-label="What to change"
        placeholder={"What should the lead change?"}
        rows={3}
        autoFocus
        value={text}
        ref={dictated.box}
        disabled={sending}
        readOnly={dictated.writing}
        onChange={(event) => setText(event.target.value)}
      />
      {count > 0 && (
        <label>
          <input
            type="checkbox"
            checked={along}
            onChange={(event) => setAlong(event.target.checked)}
          />
          With {count === 1 ? "the unresolved thread" : `the ${count} unresolved threads`}
        </label>
      )}
      {asking ? (
        <AskFirst people={people}>
          <Button disabled={sending} onClick={() => void send(chosen)}>
            Send all {count}
          </Button>
          {inside.length > 0 && (
            <Button disabled={sending} onClick={() => void send(inside)}>
              Send only the {inside.length} by collaborators and bots
            </Button>
          )}
          <Button variant="ghost" onClick={() => setAsked(null)}>
            Cancel
          </Button>
        </AskFirst>
      ) : (
        <div className="pr-actions">
          <Button
            type="submit"
            variant="primary"
            disabled={
              sending || dictated.dictating || (chosen.length === 0 && text.trim() === "")
            }
          >
            Send to {LEAD}
          </Button>
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Dictation value={text} onChange={setText} {...dictated.mic} />
        </div>
      )}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

/** The head commit of each repository's merged pull request, by its name. One without is left out:
 *  the service then refuses the cleanup if the chat has work there. */
async function mergedHeads(
  agentId: string,
  repos: readonly string[],
): Promise<Record<string, string>> {
  const found = await Promise.all(
    repos.map(async (repo) => {
      const result = await window.openfleet.git.pull(agentId, repo);
      const pull = result.ok ? result.view?.pull : undefined;
      return pull?.state === "merged" ? [[repo, pull.headSha] as const] : [];
    }),
  );
  return Object.fromEntries(found.flat());
}

/** After the merge: the task's team, worktrees and branches removed, once confirmed, and its
 *  chat archived. agentd refuses, changing nothing, while any of them has work the merged head
 *  lacks. */
function CleanUp({
  lead,
  merged,
  onCleaned,
}: {
  lead: AgentView;
  /** The merged head commit, or in a folder of several repositories that of each. */
  merged(): Promise<string | Record<string, string>>;
  onCleaned(): void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const clean = async () => {
    setBusy(true);
    setError(null);
    try {
      const path = `/api/agents/${encodeURIComponent(lead.id)}/cleanup`;
      await window.openfleet.agentd.call("POST", path, { merged_head: await merged() });
      onCleaned();
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="pr-side-card" aria-label="Clean up">
      {!asking ? (
        <Button onClick={() => setAsking(true)} disabled={busy}>
          Clean up the task
        </Button>
      ) : (
        <p>
          Remove the agents under the lead, and the task's worktrees and local branches? The
          chat moves to the Archive.{" "}
          <Button onClick={() => void clean()} disabled={busy}>
            Remove
          </Button>{" "}
          <Button onClick={() => setAsking(false)} disabled={busy}>
            Cancel
          </Button>
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
