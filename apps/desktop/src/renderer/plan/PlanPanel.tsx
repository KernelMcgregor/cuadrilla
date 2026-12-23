// The Plan review tab: the plan a plan decision is about, as Markdown titled with its heading.
// Each line takes a comment; Keep planning sends them, each quoting its line. Edit changes the
// Markdown itself, which Approve with my edits saves before it answers. Earlier versions are
// one click away, read only. It shows the open chat's plan: the Inbox opens a review here, else
// the newest of the chat's plans that waits for you, else the last one you answered (selection.ts).

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { Button, IconButton } from "../design/Button";
import { Segmented } from "../design/Segmented";
import { useOpenChat } from "../chats/open";
import { Dictation } from "../dictation/Dictation";
import { answerPath } from "../inbox/inbox";
import { useLiveState } from "../tasks/useLiveState";
import {
  APPROVE,
  APPROVE_EDITED,
  asPlanView,
  commentable,
  keepPlanningAnswer,
  planLines,
  planPath,
  titleOf,
  type PlanLine,
  type PlanView,
} from "./plan";
import { answeringPlan, chatPlan, onSelectPlan, selectPlan } from "./selection";

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

export function PlanPanel() {
  const chat = useOpenChat();
  const { state } = useLiveState();
  const [, setPicks] = useState(0);
  useEffect(() => onSelectPlan(() => setPicks((count) => count + 1)), []);
  if (chat === null) return <p className="placeholder">Open a chat to read its plan.</p>;
  const id = chatPlan(chat, state?.decisions ?? []);
  if (id === null) {
    return (
      <p className="placeholder">
        {chat.plans
          ? "The lead writes a plan for your review before it changes anything. It shows here."
          : "This chat has no plan to review."}
      </p>
    );
  }
  // A review of its own per decision: comments and edits never carry to another plan.
  return <Review key={id} id={id} />;
}

function Review({ id }: { id: number }) {
  const { state, starts } = useLiveState();
  const [view, setView] = useState<PlanView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<number | null>(null);
  const [comments, setComments] = useState<Map<number, string>>(new Map());
  const [open, setOpen] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [dictating, setDictating] = useState(false);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const latest = useRef(0);

  const read = useCallback(async () => {
    const ticket = ++latest.current;
    try {
      const next = asPlanView(await window.openfleet.agentd.call("GET", planPath(id)));
      if (ticket !== latest.current) return;
      if (next === null) throw new Error("The service sent no plan.");
      setView(next);
      setShown((now) => now ?? next.n);
      setDraft((now) => now ?? next.text);
      setError(null);
    } catch (failure) {
      if (ticket === latest.current) setError(message(failure));
    }
  }, [id]);

  useEffect(() => {
    void read();
  }, [read, starts]);

  if (view === null) {
    return error === null ? (
      <p className="placeholder">Reading the plan…</p>
    ) : (
      <p className="plan-error" role="alert">
        {error}
      </p>
    );
  }

  const current = shown === null || shown === view.n;
  const version = current ? null : view.versions.find((each) => each.n === shown);
  const text = version ? version.text : view.text;
  const lines = planLines(text);
  const edited = draft !== null && draft !== view.text;
  const commented = [...comments.values()].some((comment) => comment.trim() !== "");
  const live = view.editable && sent === null;
  // A newer plan of the same agent, waiting in the Inbox: this review has been replaced.
  const newer = state?.decisions.find(
    (each) =>
      each.kind === "plan" &&
      each.agent_id === view.agent_id &&
      each.id > id &&
      (each.state === undefined || each.state === "open"),
  );

  async function answer(given: string, save: string | null = null) {
    if (view !== null) answeringPlan(id, view.agent_id);
    setSending(true);
    setError(null);
    try {
      if (save !== null) await window.openfleet.agentd.call("POST", planPath(id), { text: save });
      await window.openfleet.agentd.call("POST", answerPath(id), { answer: given });
      setSent(given.split("\n")[0]);
      setEditing(false);
      setOpen(null);
      await read();
    } catch (failure) {
      setError(message(failure));
    } finally {
      setSending(false);
    }
  }

  function keepPlanning() {
    let given: string;
    try {
      given = keepPlanningAnswer(lines, comments);
    } catch (failure) {
      setError(message(failure));
      return;
    }
    void answer(given);
  }

  const setComment = (at: number, value: string) =>
    setComments((now) => new Map(now).set(at, value));
  const dropComment = (at: number) =>
    setComments((now) => {
      const next = new Map(now);
      next.delete(at);
      return next;
    });

  return (
    <article className="plan" aria-label="Plan">
      <header>
        <h2>{titleOf(version ? version.heading : view.heading, version ? version.n : view.n)}</h2>
        {view.versions.length > 1 && (
          <Segmented
            label="Versions"
            options={view.versions.map(
              ({ n }) => [n, n === view.n ? `Plan ${n} (under review)` : `Plan ${n}`] as const,
            )}
            value={shown ?? view.n}
            onChange={(n) => {
              setShown(n);
              setEditing(false);
            }}
          />
        )}
      </header>
      {!current && <p className="note">An earlier version, read only.</p>}
      {current && !view.editable && sent === null && (
        <p className="note">This review is closed.</p>
      )}
      {sent !== null && <p className="sent">Sent: {sent}.</p>}
      {newer !== undefined && (
        <p className="note">
          A newer plan waits for your review.{" "}
          <button type="button" onClick={() => selectPlan(newer.id, newer.agent_id)}>
            Open the newer plan
          </button>
        </p>
      )}

      {current && editing ? (
        <textarea
          className="plan-edit"
          aria-label="Plan text"
          rows={Math.min(40, Math.max(10, (draft ?? "").split("\n").length + 1))}
          value={draft ?? ""}
          onChange={(event) => setDraft(event.target.value)}
        />
      ) : (
        <ol className="plan-lines" aria-label="Plan lines">
          {lines.map((line) => {
            const comment = comments.get(line.at);
            const canComment = current && live && commentable(line);
            return (
              <li key={line.at} data-kind={line.kind} data-commented={comment !== undefined}>
                <div className="plan-line">
                  <Line line={line} />
                  {canComment && (
                    <IconButton
                      icon="add"
                      className="comment-button"
                      label={`Comment on line ${line.at + 1}`}
                      title="Comment on this line"
                      onClick={() => {
                        if (!comments.has(line.at)) setComment(line.at, "");
                        setOpen(line.at);
                      }}
                    />
                  )}
                </div>
                {comment !== undefined && (
                  <div className="plan-comment">
                    {open === line.at && live ? (
                      <>
                        <textarea
                          aria-label={`Comment on line ${line.at + 1}: ${line.raw.trim()}`}
                          rows={2}
                          autoFocus
                          value={comment}
                          readOnly={dictating}
                          onChange={(event) => setComment(line.at, event.target.value)}
                        />
                        <Dictation
                          value={comment}
                          onChange={(value) => setComment(line.at, value)}
                          onActive={setDictating}
                        />
                        <button type="button" onClick={() => setOpen(null)} disabled={dictating}>
                          Done
                        </button>
                      </>
                    ) : (
                      <>
                        <p className="body">{comment || "(empty)"}</p>
                        {live && (
                          <button type="button" onClick={() => setOpen(line.at)}>
                            Change
                          </button>
                        )}
                      </>
                    )}
                    {live && (
                      <button type="button" onClick={() => dropComment(line.at)}>
                        Delete comment
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {current && live && (
        <div className="plan-actions">
          <button type="button" onClick={() => setEditing((now) => !now)} disabled={sending}>
            {editing ? "Show the plan" : "Edit"}
          </button>
          {edited && (
            <button type="button" onClick={() => setDraft(view.text)} disabled={sending}>
              Undo my edits
            </button>
          )}
          <span className="spacer" />
          <Button
            variant="primary"
            onClick={() => void answer(APPROVE)}
            disabled={sending || edited || commented}
            title={commented || edited ? "Approve takes no comments or edits" : undefined}
          >
            {APPROVE}
          </Button>
          <button
            type="button"
            onClick={() => void answer(APPROVE_EDITED, draft)}
            disabled={sending || !edited || commented}
            title={edited ? undefined : "Edit the plan first"}
          >
            {APPROVE_EDITED}
          </button>
          <button
            type="button"
            onClick={keepPlanning}
            disabled={sending || !commented || edited || dictating}
            title={commented ? undefined : "Comment on a line first"}
          >
            Keep planning
          </button>
        </div>
      )}
      {error !== null && (
        <p className="plan-error" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}

function Line({ line }: { line: PlanLine }) {
  const content = inline(line.content);
  switch (line.kind) {
    case "heading":
      return (
        // Below the tab's title (h2), whatever the plan's own levels.
        <span
          className="md-heading"
          data-level={line.level}
          role="heading"
          aria-level={line.level + 2}
        >
          {content}
        </span>
      );
    case "bullet":
      return <span className="md-bullet">{content}</span>;
    case "code":
    case "fence":
      return <code className="md-code">{line.kind === "code" ? line.raw : line.content}</code>;
    case "blank":
      return <span className="md-blank" />;
    default:
      return <span className="md-text">{content}</span>;
  }
}

/** `code` and **bold** within a line; everything else as text (React escapes it). */
function inline(text: string): ReactNode[] {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/).map((part, n) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 1) {
      return <code key={n}>{part.slice(1, -1)}</code>;
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length > 3) {
      return <strong key={n}>{part.slice(2, -2)}</strong>;
    }
    return part;
  });
}
