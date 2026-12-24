// The open chat's Pull request tab: the pull or merge request of the chat's task (its lead's
// branch), from the main process (src/main/pullView.ts). Its checks, with the
// log of a failed one on demand, then its diff by file with the review threads under the lines
// they point at, after the comments on the pull request as a whole. Host text is shown as text,
// never as markup; a bot's comments (CodeRabbit's among them) carry a badge, from the author's
// account. You can reply, as yourself on the host, and resolve a thread, and apply a suggested
// change to the task's worktree, uncommitted (the main process refuses while an agent works there
// or when the lines changed since the head). A comment can be sent to
// the agent that owns its file, else to the task's lead, and every unresolved thread at once to
// the lead (./review.ts); what someone outside the repo's collaborators wrote asks for your OK
// first. It is read again when another chat opens, when an agent of the project changes
// status, when the main process finds the pull request changed on the host
// (src/main/pullSync.ts), and on Refresh. Above it, the pull requests that wait for the user's
// review (./ReviewRequests); for a review task, its draft review instead of a pull request
// (./ReviewDraft).

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import type { Check, ReviewThread } from "@openfleet/forge";

import type {
  PostResult,
  PullFile,
  PullView,
  PullViewResult,
} from "../../main/pullView";
import { bodyParts } from "../../main/suggestion";
import { reviewNumber } from "../../main/task";
import { CHECKS_TONE } from "../graph/GraphPanel";
import { Badge, Dot, type Tone } from "../design/Badge";
import { DiffTable } from "../design/DiffTable";
import { ForgeProblem } from "../forge/SignIn";
import { useOpenChat } from "../chats/open";
import { useSelectedAgent } from "../session/selection";
import type { AgentView, LiveState } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import {
  members,
  type Outsiders,
  outsidersIn,
  recipientOf,
  taskLead,
  threadMessage,
} from "./review";
import { ReviewDraftPanel } from "./ReviewDraft";
import { ReviewRequests } from "./ReviewRequests";

const STATE_LABEL = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" } as const;

const STATE_TONE = {
  open: "passed",
  draft: undefined,
  merged: "merged",
  closed: "failed",
} as const satisfies Record<keyof typeof STATE_LABEL, Tone | undefined>;

const FAILED = new Set(["failure", "cancelled", "timed_out", "action_required"]);

/** A check's state as the Graph panel's dots name them. */
function checkState(check: Check): "passed" | "failed" | "pending" | "none" {
  if (check.conclusion !== undefined && FAILED.has(check.conclusion)) return "failed";
  if (check.status !== "completed") return "pending";
  return check.conclusion === "success" ? "passed" : "none";
}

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
  const reviewing = lead !== null && reviewNumber(lead.name) !== null;
  const statuses = project?.agents.map((a) => `${a.id}:${a.status}`).join("\n") ?? "";
  return (
    <>
      {state !== null && (
        <ReviewRequests
          projects={projects}
          archived={state.archived}
          current={current}
          open={agentId === null}
        />
      )}
      {agentId === null ? (
        <p className="placeholder">
          Open a chat to see its pull request.
        </p>
      ) : reviewing && lead !== null ? (
        // Keyed by the lead: selecting another agent of the same review keeps the edits.
        <ReviewDraftPanel key={lead.id} agentId={lead.id} readKey={`${starts}\n${statuses}`} />
      ) : (
        <TaskPull key={agentId} agentId={agentId} state={state} />
      )}
    </>
  );
}

function TaskPull({ agentId, state }: { agentId: string; state: LiveState | null }) {
  const [result, setResult] = useState<PullViewResult | null>(null);
  const [reading, setReading] = useState(false);
  // Kept here: once cleaned up, the task leaves the live state and the pull request with it.
  const [cleaned, setCleaned] = useState(false);
  const latest = useRef(0);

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
          setResult((last) => (quiet && !next.ok && last?.ok ? last : next));
        }
      };
      try {
        show(await window.openfleet.git.pull(agentId));
      } catch (failure) {
        show({ ok: false, error: message(failure) });
      } finally {
        if (ticket === latest.current) setReading(false);
      }
    },
    [agentId],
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

  if (state === null) return <p className="placeholder">Waiting for the service…</p>;

  return (
    <div className="pr" aria-busy={reading}>
      <div className="pr-bar">
        <button type="button" onClick={() => void read()} disabled={reading}>
          Refresh
        </button>
      </div>
      {cleaned ? (
        <p className="placeholder">This chat is in the Archive.</p>
      ) : result === null ? (
        <p className="placeholder">Reading the pull request…</p>
      ) : !result.ok ? (
        <ForgeProblem className="error" message={result.error} onSignedIn={() => void read()} />
      ) : result.view === null ? (
        <p className="placeholder">
          No pull request from <code>{result.branch}</code> yet.
        </p>
      ) : (
        <Pull
          agentId={agentId}
          view={result.view}
          task={task}
          onPosted={() => void read(true)}
          onCleaned={() => setCleaned(true)}
        />
      )}
    </div>
  );
}

/** Every review thread of the view: general ones, on files and their lines, and elsewhere. */
function allThreads(view: PullView): ReviewThread[] {
  return [
    ...view.general,
    ...view.files.flatMap((f) => [...f.threads, ...f.lines.flatMap((l) => l.threads ?? [])]),
    ...view.elsewhere,
  ];
}

/** What a thread offers. */
interface ThreadActions {
  /** Sends it to its file's owner or the lead: why it failed, or null. No function when the
   *  panel has no lead. */
  send: ((thread: ReviewThread) => Promise<string | null>) | null;
  /** Whether it was sent as it reads now. */
  sent(thread: ReviewThread): boolean;
  sending: boolean;
  /** Why it failed, or null once posted. */
  reply(threadId: string, body: string): Promise<string | null>;
  resolve(threadId: string): Promise<string | null>;
  /** Writes the comment's `index`th suggestion into the worktree; why not, or null. */
  apply(threadId: string, commentId: string, index: number): Promise<string | null>;
}

const Actions = createContext<ThreadActions | null>(null);

/** What was asked about: an OK given to one text isn't one for what it became meanwhile. */
const printOf = (threads: ReviewThread[]) =>
  JSON.stringify(threads.map((t) => [t.id, t.comments.map((c) => [c.id, c.body])]));

/** Asks for the user's OK before an agent gets what these people wrote (spec item 19). */
function AskFirst({ people, children }: { people: Outsiders; children: ReactNode }) {
  const { logins, certain } = people;
  const names = logins.join(", ");
  const who = logins.length === 1 ? "a collaborator" : "collaborators";
  return (
    <div className="pr-ask" role="alert">
      <p>
        {certain
          ? `Written by ${names}, not ${who} on this repository.`
          : `The host doesn't say whether ${names} may work on this repository.`}{" "}
        Read it before an agent gets it.
      </p>
      {children}
    </div>
  );
}

function Pull({
  agentId,
  view,
  task,
  onPosted,
  onCleaned,
}: {
  agentId: string;
  view: PullView;
  task: { lead: AgentView; team: AgentView[] } | null;
  /** The host has something new from here: read it again. */
  onPosted(): void;
  onCleaned(): void;
}) {
  const { pull } = view;
  const shown = pull.draft && pull.state === "open" ? "draft" : pull.state;
  const [resolve, setResolve] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The threads sent from here, as they read then: a new comment makes one unsent again.
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set());
  const wasSent = (thread: ReviewThread) => sent.has(printOf([thread]));
  const [sending, setSending] = useState(false);
  // A plain comment is never done with, so it is only sent on its own.
  const unresolved = allThreads(view).filter((thread) => !thread.resolved && !thread.plain);
  const people = outsidersIn(unresolved);
  const inside = unresolved.filter((thread) => outsidersIn([thread]) === null);
  const [asked, setAsked] = useState<string | null>(null);
  const asking = people !== null && asked === printOf(unresolved);

  const send = useCallback(
    async (threads: ReviewThread[], to: AgentView): Promise<string | null> => {
      if (task === null || threads.length === 0) return null;
      setSending(true);
      setAsked(null);
      try {
        const path = `/api/agents/${encodeURIComponent(to.id)}/messages`;
        const body = threadMessage(view, threads, {
          team: task.team,
          resolve,
          ...(to.id !== task.lead.id && { lead: task.lead }),
        });
        await window.openfleet.agentd.call("POST", path, { message: body });
        setSent((last) => new Set([...last, ...threads.map((thread) => printOf([thread]))]));
        return null;
      } catch (failure) {
        return message(failure);
      } finally {
        setSending(false);
      }
    },
    [task, view, resolve],
  );
  const sendToLead = async (threads: ReviewThread[], lead: AgentView) => {
    setError(null);
    setError(await send(threads, lead));
  };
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
        : (thread) => send([thread], recipientOf(thread, task.lead, task.team)),
    sent: wasSent,
    sending,
    reply: (threadId, body) =>
      post(() => window.openfleet.git.reply(agentId, threadId, body)),
    resolve: (threadId) => post(() => window.openfleet.git.resolve(agentId, threadId)),
    apply: (threadId, commentId, index) =>
      post(() => window.openfleet.git.applySuggestion(agentId, threadId, commentId, index)),
  };

  return (
    <Actions.Provider value={actions}>
      <header className="pr-head">
        <h3>
          <span className="number">#{pull.number}</span> {pull.title}
        </h3>
        <p className="pr-meta">
          <Badge tone={STATE_TONE[shown]}>{STATE_LABEL[shown]}</Badge>{" "}
          <code>{pull.sourceBranch}</code> into <code>{pull.targetBranch}</code> by{" "}
          <Author login={pull.author.login} bot={pull.author.isBot} /> on {view.host}
          {view.unresolved !== null && view.unresolved > 0 && (
            <span className="unresolved"> · {view.unresolved} unresolved</span>
          )}
        </p>
        <p className="pr-url">{pull.url}</p>
      </header>

      {task !== null && pull.state === "merged" && (
        <CleanUp lead={task.lead} headSha={pull.headSha} onCleaned={onCleaned} />
      )}

      {task !== null && (
        <section className="pr-send" aria-label="Send to the lead">
          <button
            type="button"
            disabled={sending || unresolved.length === 0}
            onClick={() =>
              people === null ? void sendToLead(unresolved, task.lead) : setAsked(printOf(unresolved))
            }
          >
            {unresolved.length > 0 && unresolved.every(wasSent)
              ? "Send all again"
              : "Send all unresolved"}{" "}
            ({unresolved.length})
          </button>
          <label>
            <input
              type="checkbox"
              checked={resolve}
              onChange={(event) => setResolve(event.target.checked)}
            />{" "}
            Let agents resolve threads once their fix is pushed
          </label>
          {asking && (
            <AskFirst people={people}>
              <button
                type="button"
                disabled={sending}
                onClick={() => void sendToLead(unresolved, task.lead)}
              >
                Send all {unresolved.length}
              </button>{" "}
              {inside.length > 0 && (
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => void sendToLead(inside, task.lead)}
                >
                  Send only the {inside.length} by collaborators and bots
                </button>
              )}{" "}
              <button type="button" onClick={() => setAsked(null)}>
                Cancel
              </button>
            </AskFirst>
          )}
          {error !== null && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </section>
      )}

      <section className="pr-checks" aria-label="Checks">
        <h4>Checks</h4>
        {view.checks === null ? (
          <p className="error">The checks couldn't be read.</p>
        ) : view.checks.length === 0 ? (
          <p className="placeholder">No checks.</p>
        ) : (
          <ul>
            {view.checks.map((check) => (
              // A new head is a new row: a log read for an earlier commit is not kept.
              <CheckRow key={`${pull.headSha}:${check.id}`} agentId={agentId} check={check} />
            ))}
          </ul>
        )}
      </section>

      {!view.commentsRead && (
        <p className="error">The comments on the pull request couldn't be read.</p>
      )}
      {view.general.length > 0 && (
        <section className="pr-general" aria-label="Conversation">
          <h4>On the pull request</h4>
          {view.general.map((thread) => (
            <Thread key={thread.id} thread={thread} />
          ))}
        </section>
      )}

      <section className="pr-files" aria-label="Files">
        <h4>
          {view.files.length} {view.files.length === 1 ? "file" : "files"} changed
        </h4>
        {view.files.map((file) => (
          <FileDiff key={`${file.oldPath ?? ""}:${file.path}`} file={file} />
        ))}
      </section>

      {view.elsewhere.length > 0 && (
        <section className="pr-elsewhere" aria-label="Threads on other files">
          <h4>On files no longer in the diff</h4>
          {view.elsewhere.map((thread) => (
            <Thread key={thread.id} thread={thread} showPath />
          ))}
        </section>
      )}
    </Actions.Provider>
  );
}

/** After the merge: the task's team, worktrees and branches removed, once confirmed, and its
 *  chat archived. agentd refuses, changing nothing, while any of them has work the merged head
 *  lacks. */
function CleanUp({
  lead,
  headSha,
  onCleaned,
}: {
  lead: AgentView;
  headSha: string;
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
      await window.openfleet.agentd.call("POST", path, { merged_head: headSha });
      onCleaned();
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="pr-cleanup" aria-label="Clean up">
      {!asking ? (
        <button type="button" onClick={() => setAsking(true)} disabled={busy}>
          Clean up the task
        </button>
      ) : (
        <p>
          Remove the agents under {lead.name}, and the task's worktrees and local branches? The
          chat moves to the Archive.{" "}
          <button type="button" onClick={() => void clean()} disabled={busy}>
            Remove
          </button>{" "}
          <button type="button" onClick={() => setAsking(false)} disabled={busy}>
            Cancel
          </button>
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

function CheckRow({ agentId, check }: { agentId: string; check: Check }) {
  const [log, setLog] = useState<{ text: string; error: boolean } | null>(null);
  const [open, setOpen] = useState(false);
  const state = checkState(check);

  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (!next || log !== null) return;
    try {
      const result = await window.openfleet.git.checkLog(agentId, check.id);
      setLog(result.ok ? { text: result.log, error: false } : { text: result.error, error: true });
    } catch (failure) {
      setLog({ text: message(failure), error: true });
    }
  };

  return (
    <li className="pr-check">
      <Dot tone={CHECKS_TONE[state]} />
      <span className="name">{check.name}</span>
      <span className="conclusion">{check.conclusion ?? check.status.replace("_", " ")}</span>
      {state === "failed" && (
        <button type="button" onClick={() => void toggle()} aria-expanded={open}>
          {open ? "Hide log" : "Show log"}
        </button>
      )}
      {open &&
        (log === null ? (
          <p className="placeholder">Reading the log…</p>
        ) : log.error ? (
          <p className="error">
            {log.text}
            {check.url && <span className="pr-url"> {check.url}</span>}
          </p>
        ) : (
          <pre className="pr-log" aria-label={`Log of ${check.name}`}>
            {log.text}
          </pre>
        ))}
    </li>
  );
}

function FileDiff({ file }: { file: PullFile }) {
  return (
    <details className="pr-file" open>
      <summary>
        <span className="path">
          {file.oldPath !== undefined && `${file.oldPath} → `}
          {file.path}
        </span>
        <span className="status" data-status={file.status}>
          {file.status}
        </span>
      </summary>
      {file.threads.map((thread) => (
        <Thread key={thread.id} thread={thread} />
      ))}
      {file.binary ? (
        <p className="placeholder">A binary file.</p>
      ) : file.lines.length === 0 ? (
        <p className="placeholder">No changes to its lines.</p>
      ) : (
        <DiffTable
          lines={file.lines}
          under={(line) =>
            line.threads?.map((thread) => <Thread key={thread.id} thread={thread} />)
          }
        />
      )}
    </details>
  );
}

const suggestionKey = (comment: ReviewThread["comments"][number], block: number) =>
  JSON.stringify([comment.id, block, comment.body]);

function Thread({ thread, showPath = false }: { thread: ReviewThread; showPath?: boolean }) {
  const position = thread.position;
  const line = position?.newLine ?? position?.oldLine;
  const actions = useContext(Actions);
  const people = outsidersIn([thread]);
  const [asked, setAsked] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The suggestions applied from here, by `suggestionKey`: an edited comment is a new one.
  const [applied, setApplied] = useState<ReadonlySet<string>>(new Set());
  const asking = people !== null && asked === printOf([thread]);
  // Only a current thread on lines of the head has lines to replace.
  const applicable =
    actions !== null && thread.current && !thread.plain && position?.newLine !== undefined;

  const post = async (run: () => Promise<string | null>) => {
    setBusy(true);
    const failed = await run();
    setError(failed);
    setBusy(false);
    return failed === null;
  };
  const sendIt = () => {
    setAsked(null);
    const send = actions?.send;
    if (send) void post(() => send(thread));
  };

  return (
    <article
      className="pr-thread"
      data-resolved={thread.resolved}
      aria-label={thread.plain ? "Comment" : "Review thread"}
    >
      {(showPath || thread.resolved || !thread.current) && (
        <p className="pr-thread-tags">
          {showPath && position && (
            <code>
              {position.path}
              {line !== undefined &&
                `:${position.startLine === undefined ? "" : `${position.startLine}-`}${line}`}
            </code>
          )}
          {thread.resolved && <Badge>resolved</Badge>}
          {!thread.current && <Badge>outdated</Badge>}
        </p>
      )}
      {thread.comments.map((comment) => (
        <div className="pr-comment" key={comment.id}>
          <p className="pr-comment-head">
            <Author login={comment.author.login} bot={comment.author.isBot} />{" "}
            {comment.association === "outside" && !comment.author.isBot && (
              <Badge>not a collaborator</Badge>
            )}{" "}
            <time dateTime={comment.createdAt}>
              {comment.createdAt.slice(0, 16).replace("T", " ")}
            </time>
          </p>
          <div className="pr-comment-body">
            {suggestionsNumbered(comment.body).map(({ part, block }, index) =>
              part.kind === "text" ? (
                <div key={index}>{part.text}</div>
              ) : (
                <figure key={index} className="pr-suggestion" aria-label="Suggested change">
                  <figcaption>
                    Suggested change
                    {applicable && actions && (
                      <button
                        type="button"
                        disabled={busy || applied.has(suggestionKey(comment, block))}
                        onClick={() =>
                          void post(() => actions.apply(thread.id, comment.id, block)).then(
                            (done) => {
                              if (!done) return;
                              setApplied((last) => new Set([...last, suggestionKey(comment, block)]));
                            },
                          )
                        }
                      >
                        {applied.has(suggestionKey(comment, block)) ? "Applied" : "Apply suggestion"}
                      </button>
                    )}
                  </figcaption>
                  <pre>{part.text === "" ? "(remove these lines)" : part.text}</pre>
                </figure>
              ),
            )}
          </div>
        </div>
      ))}
      {actions && (
        <div className="pr-thread-actions">
          {actions.send && !thread.resolved && (
            <button
              type="button"
              disabled={actions.sending}
              onClick={() => (people === null ? sendIt() : setAsked(printOf([thread])))}
            >
              {actions.sent(thread) ? "Send again" : "Send to agent"}
            </button>
          )}
          <button
            type="button"
            aria-expanded={draft !== null}
            onClick={() => setDraft((last) => (last === null ? "" : last))}
          >
            Reply
          </button>
          {!thread.resolved && !thread.plain && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void post(() => actions.resolve(thread.id))}
            >
              Resolve
            </button>
          )}
        </div>
      )}
      {asking && (
        <AskFirst people={people}>
          <button type="button" disabled={actions?.sending} onClick={sendIt}>
            Send it anyway
          </button>{" "}
          <button type="button" onClick={() => setAsked(null)}>
            Cancel
          </button>
        </AskFirst>
      )}
      {actions && draft !== null && (
        <form
          className="pr-reply"
          onSubmit={(event) => {
            event.preventDefault();
            void post(() => actions.reply(thread.id, draft)).then((posted) => {
              if (posted) setDraft(null);
            });
          }}
        >
          <textarea
            aria-label="Your reply"
            rows={3}
            value={draft}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
          />
          <button type="submit" disabled={busy || draft.trim() === ""}>
            Post as you
          </button>{" "}
          <button type="button" disabled={busy} onClick={() => setDraft(null)}>
            Cancel
          </button>
        </form>
      )}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}

/** A comment's parts, each suggestion with its place among the comment's suggestions: the
 *  main process finds the block it applies by it. */
function suggestionsNumbered(body: string) {
  let block = -1;
  return bodyParts(body).map((part) => ({
    part,
    block: part.kind === "suggestion" ? ++block : -1,
  }));
}

function Author({ login, bot }: { login: string; bot: boolean }) {
  return (
    <span className="author">
      {login}
      {bot && <Badge>bot</Badge>}
    </span>
  );
}
