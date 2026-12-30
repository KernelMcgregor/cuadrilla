// The draft review of a review task, in the Pull request panel: the `review-<N>` lead's answer
// as a review to edit (src/main/reviewDraft.ts). The verdict, the text and each line comment can
// be changed, and a comment removed. Submit only asks: the review is posted when the user then
// chooses Post review, and never otherwise. Read again when an agent of the task changes status
// and on Refresh; a read never replaces what the user has edited. A review already posted
// (the main process remembers it) shows as posted, with its link and no Submit.

import { useCallback, useEffect, useRef, useState } from "react";

import type { ReviewEvent } from "@openfleet/forge";

import { Badge } from "../design/Badge";
import { DictatedBox } from "../dictation/DictatedBox";
import { useBoxesDictated } from "../dictation/useDictated";
import type { DraftComment, ReviewDraft, ReviewDraftResult } from "../../main/reviewDraft";

const VERDICTS: { value: ReviewEvent; label: string }[] = [
  { value: "COMMENT", label: "Comment" },
  { value: "APPROVE", label: "Approve" },
  { value: "REQUEST_CHANGES", label: "Request changes" },
];

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

interface Edits {
  event: ReviewEvent;
  body: string;
  comments: DraftComment[];
}

const editsOf = (draft: ReviewDraft): Edits => ({
  event: draft.event,
  body: draft.body,
  comments: draft.comments,
});

const same = (a: ReviewDraft, b: ReviewDraft) => JSON.stringify(a) === JSON.stringify(b);

export function ReviewDraftPanel({ agentId, readKey }: { agentId: string; readKey: string }) {
  const [result, setResult] = useState<ReviewDraftResult | null>(null);
  const [draft, setDraft] = useState<ReviewDraft | null>(null);
  const [edits, setEdits] = useState<Edits | null>(null);
  const [reading, setReading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [posting, setPosting] = useState(false);
  const [posted, setPosted] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The draft as last read, when it differs from the one being edited.
  const [newer, setNewer] = useState<ReviewDraft | null>(null);
  const { dictating, onDictating } = useBoxesDictated();
  const latest = useRef(0);

  const read = useCallback(async () => {
    const ticket = ++latest.current;
    setReading(true);
    try {
      const next = await window.openfleet.git.reviewDraft(agentId);
      if (ticket !== latest.current) return;
      setResult(next);
      if (next.ok && next.draft !== null) {
        const found = next.draft;
        if (found.posted !== null) {
          // What was posted replaces any edits: there is nothing left to edit.
          setDraft(found);
          setEdits(editsOf(found));
          setPosted(found.posted);
        } else {
          // The first draft is the one edited; a different one later waits to be loaded.
          setDraft((kept) => kept ?? found);
          setEdits((kept) => kept ?? editsOf(found));
        }
        setNewer(found);
      }
    } catch (failure) {
      if (ticket === latest.current) setResult({ ok: false, error: message(failure) });
    } finally {
      if (ticket === latest.current) setReading(false);
    }
  }, [agentId]);

  useEffect(() => {
    void read();
  }, [read, readKey]);

  const post = async () => {
    if (draft === null || edits === null) return;
    setPosting(true);
    setError(null);
    try {
      const done = await window.openfleet.git.submitReview(agentId, {
        ...edits,
        commitSha: draft.headSha,
      });
      if (done.ok) setPosted(done.url);
      else setError(done.error);
    } catch (failure) {
      setError(message(failure));
    } finally {
      setPosting(false);
      setConfirming(false);
    }
  };

  const bar = (
    <div className="pr-bar">
      <button type="button" onClick={() => void read()} disabled={reading}>
        Refresh
      </button>
    </div>
  );

  if (draft === null || edits === null) {
    return (
      <div className="pr" aria-busy={reading}>
        {bar}
        {result === null ? (
          <p className="placeholder">Reading the draft review…</p>
        ) : !result.ok ? (
          <p className="error">{result.error}</p>
        ) : (
          <p className="placeholder">{result.draft === null ? result.reason : ""}</p>
        )}
      </div>
    );
  }

  const where = `#${draft.number} on ${draft.host}`;
  const verdict = VERDICTS.find((v) => v.value === edits.event)?.label ?? edits.event;
  const locked = posted !== null || posting;
  const setComment = (index: number, body: string) =>
    setEdits({ ...edits, comments: edits.comments.map((c, i) => (i === index ? { ...c, body } : c)) });

  return (
    <div className="pr review-draft" aria-busy={reading}>
      {bar}
      <div className="pr-head">
        <h3>
          Draft review of <span className="number">#{draft.number}</span> {draft.title}
        </h3>
        <p className="pr-url">{draft.url}</p>
      </div>
      {draft.moved !== null && <p className="error">{draft.moved}</p>}
      {newer !== null && !same(newer, draft) && posted === null && (
        <section aria-label="Newer draft">
          <p>
            {newer.headSha !== draft.headSha || newer.moved !== draft.moved
              ? "The pull request or the review has changed since this draft was read."
              : "The review lead has answered again since this draft was read."}
          </p>
          <button
            type="button"
            disabled={posting}
            onClick={() => {
              setDraft(newer);
              setEdits(editsOf(newer));
              setConfirming(false);
              setError(null);
            }}
          >
            Discard edits and load it
          </button>
        </section>
      )}
      <label>
        Verdict{" "}
        <select
          value={edits.event}
          disabled={locked}
          onChange={(event) => setEdits({ ...edits, event: event.target.value as ReviewEvent })}
        >
          {VERDICTS.map((v) => (
            <option
              key={v.value}
              value={v.value}
              // GitLab has no request for changes.
              disabled={draft.kind === "gitlab" && v.value === "REQUEST_CHANGES"}
            >
              {v.label}
            </option>
          ))}
        </select>
      </label>
      <DictatedBox
        label="Review"
        rows={8}
        value={edits.body}
        locked={locked}
        onChange={(body) => setEdits((now) => now && { ...now, body })}
        onDictating={onDictating}
      />
      <section aria-label="Line comments">
        <h4>Line comments ({edits.comments.length})</h4>
        {edits.comments.map((comment, index) => {
          const at = `${comment.path}:${comment.line}`;
          return (
            <div className="review-comment" key={`${at}-${index}`}>
              <code>{at}</code>
              <DictatedBox
                label={`Comment on ${at}`}
                rows={3}
                value={comment.body}
                locked={locked}
                onChange={(body) => setComment(index, body)}
                onDictating={onDictating}
              />
              <button
                type="button"
                disabled={locked || dictating}
                onClick={() =>
                  setEdits({ ...edits, comments: edits.comments.filter((_, i) => i !== index) })
                }
              >
                Remove
              </button>
            </div>
          );
        })}
      </section>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {posted !== null ? (
        <p className="pr-meta">
          <Badge tone="passed">Posted</Badge> <span className="pr-url">{posted}</span>
        </p>
      ) : confirming ? (
        <section className="confirm" aria-label="Confirm">
          <p>
            Post this review to {where} as <strong>{verdict}</strong>, with{" "}
            {edits.comments.length} line comment{edits.comments.length === 1 ? "" : "s"}? Everyone
            on the pull request will see it.
          </p>
          <button type="button" onClick={() => void post()} disabled={posting || dictating}>
            {posting ? "Posting…" : "Post review"}
          </button>
          <button type="button" onClick={() => setConfirming(false)} disabled={posting}>
            Cancel
          </button>
        </section>
      ) : (
        <button
          type="button"
          // The host would refuse it too: the pull request has moved on since the review.
          disabled={dictating || draft.moved !== null || (newer?.moved ?? null) !== null}
          onClick={() => setConfirming(true)}
        >
          Submit review
        </button>
      )}
    </div>
  );
}
