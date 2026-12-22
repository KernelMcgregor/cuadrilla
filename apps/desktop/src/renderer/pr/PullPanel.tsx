// The Pull request panel: the pull or merge request of the selected agent's task (its own
// branch, or its lead's), from the main process (src/main/pullView.ts). Its checks, with the
// log of a failed one on demand, then its diff by file with the review threads under the lines
// they point at. Host text is shown as text, never as markup; a bot's comments (CodeRabbit's
// among them) carry a badge, from the author's account. An unresolved thread, or all of them
// at once, can be sent to the task's lead, naming the agent that owns each file (./review.ts).
// It is read again when the selection changes, when an agent of the project changes status,
// and on Refresh. Above it, the pull requests that wait for the user's review (./ReviewRequests);
// for a review task, its draft review instead of a pull request (./ReviewDraft).

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type { Check, ReviewThread } from "@openfleet/forge";

import type { DiffLine, PullFile, PullView, PullViewResult } from "../../main/pullView";
import { reviewNumber } from "../../main/task";
import { CHECKS_TONE } from "../graph/GraphPanel";
import { Badge, Dot, type Tone } from "../design/Badge";
import { onSelectAgent, selectedAgent } from "../session/selection";
import type { AgentView, LiveState } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import { members, taskLead, threadMessage } from "./review";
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
  const [agentId, setAgentId] = useState(selectedAgent);
  useEffect(() => onSelectAgent(setAgentId), []);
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
          Open an agent's session from the Tasks panel to see its task's pull request.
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
  const [cleaned, setCleaned] = useState<string | null>(null);
  const latest = useRef(0);

  const project = state?.projects.find((p) => p.agents.some((a) => a.id === agentId));
  const lead = project ? taskLead(project, agentId) : null;
  const team = useMemo(
    () => (project && lead ? members(project, lead) : []),
    [project, lead],
  );
  const task = useMemo(() => (lead ? { lead, team } : null), [lead, team]);
  // Commits land when an agent's turn ends: a change of status is worth a new read.
  const key =
    state === null
      ? null
      : (project?.agents.map((a) => `${a.id}:${a.branch}:${a.status}`).join("\n") ?? "");

  const read = useCallback(async () => {
    const ticket = ++latest.current;
    setReading(true);
    try {
      const next = await window.openfleet.git.pull(agentId);
      if (ticket === latest.current) setResult(next);
    } catch (failure) {
      if (ticket === latest.current) setResult({ ok: false, error: message(failure) });
    } finally {
      if (ticket === latest.current) setReading(false);
    }
  }, [agentId]);

  useEffect(() => {
    // Not before the live state: its first arrival would only read it all again.
    if (key !== null) void read();
  }, [read, key]);

  if (state === null) return <p className="placeholder">Waiting for the service…</p>;

  return (
    <div className="pr" aria-busy={reading}>
      <div className="pr-bar">
        <button type="button" onClick={() => void read()} disabled={reading}>
          Refresh
        </button>
      </div>
      {cleaned !== null ? (
        <p className="sent" role="status">
          {cleaned}
        </p>
      ) : result === null ? (
        <p className="placeholder">Reading the pull request…</p>
      ) : !result.ok ? (
        <p className="error">{result.error}</p>
      ) : result.view === null ? (
        <p className="placeholder">
          No pull request from <code>{result.branch}</code> yet.
        </p>
      ) : (
        <Pull agentId={agentId} view={result.view} task={task} onCleaned={setCleaned} />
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

/** Sends threads to the task's lead; null when the panel has no lead to send them to. */
const SendThreads = createContext<((threads: ReviewThread[]) => void) | null>(null);

function Pull({
  agentId,
  view,
  task,
  onCleaned,
}: {
  agentId: string;
  view: PullView;
  task: { lead: AgentView; team: AgentView[] } | null;
  onCleaned(text: string): void;
}) {
  const { pull } = view;
  const shown = pull.draft && pull.state === "open" ? "draft" : pull.state;
  const [resolve, setResolve] = useState(false);
  const [sent, setSent] = useState<{ text: string; error: boolean } | null>(null);
  const [sending, setSending] = useState(false);
  const unresolved = allThreads(view).filter((thread) => !thread.resolved);

  const send = useCallback(
    async (threads: ReviewThread[]) => {
      if (task === null || threads.length === 0) return;
      setSending(true);
      setSent(null);
      try {
        const path = `/api/agents/${encodeURIComponent(task.lead.id)}/messages`;
        const body = threadMessage(view, threads, { team: task.team, resolve });
        await window.openfleet.agentd.call("POST", path, { message: body });
        const what = threads.length === 1 ? "a thread" : `${threads.length} threads`;
        setSent({ text: `Sent ${what} to ${task.lead.name}.`, error: false });
      } catch (failure) {
        setSent({ text: message(failure), error: true });
      } finally {
        setSending(false);
      }
    },
    [task, view, resolve],
  );
  const sendOne = task === null || sending ? null : (threads: ReviewThread[]) => void send(threads);

  return (
    <SendThreads.Provider value={sendOne}>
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
            onClick={() => void send(unresolved)}
          >
            Send all unresolved ({unresolved.length})
          </button>
          <label>
            <input
              type="checkbox"
              checked={resolve}
              onChange={(event) => setResolve(event.target.checked)}
            />{" "}
            Let {task.lead.name} resolve threads once their fix is pushed
          </label>
          {sent && (
            <p className={sent.error ? "error" : "sent"} role="status">
              {sent.text}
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
    </SendThreads.Provider>
  );
}

/** After the merge: the task's agents, worktrees and branches removed, once confirmed. agentd
 *  refuses, changing nothing, while any of them has work the merged head lacks. */
function CleanUp({
  lead,
  headSha,
  onCleaned,
}: {
  lead: AgentView;
  headSha: string;
  onCleaned(text: string): void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const clean = async () => {
    setBusy(true);
    setError(null);
    try {
      const path = `/api/agents/${encodeURIComponent(lead.id)}/cleanup`;
      const done = (await window.openfleet.agentd.call("POST", path, {
        merged_head: headSha,
      })) as { removed?: string[] };
      const removed = done.removed ?? [];
      const what = removed.length === 1 ? "1 agent" : `${removed.length} agents`;
      const text = `Cleaned up: removed ${what} with their worktrees and branches.`;
      onCleaned(text);
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="pr-cleanup" aria-label="Clean up">
      <p>Merged: the task's worktree and branch are no longer needed.</p>
      {!asking ? (
        <button type="button" onClick={() => setAsking(true)} disabled={busy}>
          Clean up the task
        </button>
      ) : (
        <p>
          Remove {lead.name} and its agents, with their worktrees and local branches?{" "}
          <button type="button" onClick={() => void clean()} disabled={busy}>
            Remove
          </button>{" "}
          <button type="button" onClick={() => setAsking(false)} disabled={busy}>
            Cancel
          </button>
        </p>
      )}
      {error && (
        <p className="error" role="status">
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

const SIGN = { context: " ", add: "+", del: "-", hunk: "" } as const;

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
        <table className="pr-diff">
          <tbody>
            {file.lines.map((line, index) => (
              <DiffRow key={index} line={line} />
            ))}
          </tbody>
        </table>
      )}
    </details>
  );
}

function DiffRow({ line }: { line: DiffLine }) {
  return (
    <>
      <tr className="line" data-kind={line.kind}>
        <td className="old">{line.oldLine ?? ""}</td>
        <td className="new">{line.newLine ?? ""}</td>
        <td className="text">
          {SIGN[line.kind]}
          {line.text}
        </td>
      </tr>
      {line.threads && (
        <tr className="threads">
          <td colSpan={3}>
            {line.threads.map((thread) => (
              <Thread key={thread.id} thread={thread} />
            ))}
          </td>
        </tr>
      )}
    </>
  );
}

function Thread({ thread, showPath = false }: { thread: ReviewThread; showPath?: boolean }) {
  const position = thread.position;
  const line = position?.newLine ?? position?.oldLine;
  const send = useContext(SendThreads);
  return (
    <article className="pr-thread" data-resolved={thread.resolved} aria-label="Review thread">
      {(showPath || thread.resolved || !thread.current) && (
        <p className="pr-thread-tags">
          {showPath && position && (
            <code>
              {position.path}
              {line !== undefined && `:${line}`}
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
            <time dateTime={comment.createdAt}>
              {comment.createdAt.slice(0, 16).replace("T", " ")}
            </time>
          </p>
          <div className="pr-comment-body">{comment.body}</div>
        </div>
      ))}
      {send && !thread.resolved && (
        <button type="button" className="pr-send-one" onClick={() => send([thread])}>
          Send to agent
        </button>
      )}
    </article>
  );
}

function Author({ login, bot }: { login: string; bot: boolean }) {
  return (
    <span className="author">
      {login}
      {bot && <Badge>bot</Badge>}
    </span>
  );
}
