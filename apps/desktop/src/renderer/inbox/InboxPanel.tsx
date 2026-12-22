// The Inbox: everything waiting on you, from the live state's open decisions, oldest first.
// Each card says who asked, the question (or a card's questions) with the recommendation, and
// what happens without an answer. A question is answered in place, with an option or in your
// own words (typed or dictated); a memory card with one of its scopes. A card leaves the
// Inbox when the next live state no longer lists it.

import { useState } from "react";

import { Button } from "../design/Button";
import { Dictation } from "../dictation/Dictation";
import { useDraft } from "../layout/drafts";
import { useReveal } from "../layout/reveal";
import { selectPlan } from "../plan/selection";
import { selectAgent } from "../session/selection";
import type { DecisionView } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import { answerBody, answerPath, kindOf, openDecisions, questionsOf } from "./inbox";

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

const clock = (ts: string | undefined) => (ts ? ts.slice(11, 16) : "");

const KINDS = { plan: "Plan review", memory: "Remember this?", question: "Question" };

export function InboxPanel() {
  const { state, running } = useLiveState();
  const open = openDecisions(state);
  return (
    <div className="inbox" data-stale={!running}>
      {!running && <p className="stale">The service is not running; this may be out of date.</p>}
      {open.length === 0 ? (
        <p className="placeholder">Nothing is waiting on you.</p>
      ) : (
        <ul className="cards" aria-label="Waiting on you">
          {open.map((decision) => (
            <Card key={decision.id} decision={decision} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** One decision; `send` answers it once, and keeps agentd's refusal on the card. */
function Card({ decision }: { decision: DecisionView }) {
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const kind = kindOf(decision);
  const who = decision.agent_name || decision.agent_id;

  async function send(body: object) {
    setSending(true);
    setError(null);
    try {
      await window.openfleet.agentd.call("POST", answerPath(decision.id), body);
      setSent(true);
    } catch (failure) {
      setError(message(failure));
    } finally {
      setSending(false);
    }
  }

  const busy = sending || sent;
  return (
    <li className="inbox-card" data-kind={kind} aria-label={`Decision #${decision.id}`}>
      <header>
        <span className="kind">{KINDS[kind]}</span>
        <span className="who">
          {who}
          {decision.project ? ` · ${decision.project}` : ""}
          {decision.created_at ? ` · ${clock(decision.created_at)}` : ""}
        </span>
        {decision.agent_state === "archived" && (
          <span className="note">archived: an answer restores it</span>
        )}
        {decision.agent_state === "gone" && <span className="note">removed</span>}
      </header>
      {kind === "question" && <Questions decision={decision} busy={busy} send={send} />}
      {kind === "memory" && <Memory decision={decision} busy={busy} send={send} />}
      {kind === "plan" && <Plan decision={decision} />}
      {decision.without_answer && (
        <p className="without">Without an answer: {decision.without_answer}</p>
      )}
      {sent && <p className="sent">Answered.</p>}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

interface Answering {
  decision: DecisionView;
  busy: boolean;
  send(body: object): Promise<void>;
}

/** A question, or each question of a card, with its own answer box; one Send for all. */
function Questions({ decision, busy, send }: Answering) {
  const questions = questionsOf(decision);
  const [answers, setAnswers] = useDraft<string[]>(
    `answers:${decision.id}`,
    questions.map(() => ""),
  );
  const [dictating, setDictating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const many = questions.length > 1;

  const set = (n: number, text: string) =>
    setAnswers((now) => now.map((answer, at) => (at === n ? text : answer)));

  function submit() {
    let body: object;
    try {
      body = answerBody(answers);
    } catch (failure) {
      setError(message(failure));
      return;
    }
    setError(null);
    void send(body);
  }

  return (
    <form
      className="questions"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {questions.map((asked, n) => {
        const label = many ? `Answer ${n + 1}` : "Answer";
        return (
          <fieldset key={n} disabled={busy}>
            <legend className="body">{asked.question}</legend>
            {asked.options.length > 0 && (
              <div
                className="options"
                role="group"
                aria-label={many ? `Options ${n + 1}` : "Options"}
              >
                {asked.options.map((option) => (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={answers[n] === option}
                    data-recommended={option === asked.recommendation}
                    onClick={() => set(n, option)}
                  >
                    {option}
                  </button>
                ))}
              </div>
            )}
            {asked.recommendation && (
              <p className="recommendation">Recommended: {asked.recommendation}</p>
            )}
            <span className="answer">
              <textarea
                aria-label={label}
                rows={2}
                value={answers[n]}
                readOnly={dictating}
                placeholder="Pick an option or write your answer"
                onChange={(event) => set(n, event.target.value)}
              />
              <Dictation
                value={answers[n]}
                onChange={(text) => set(n, text)}
                onActive={setDictating}
              />
            </span>
          </fieldset>
        );
      })}
      {error !== null && <p className="error">{error}</p>}
      <Button variant="primary" type="submit" disabled={busy || dictating}>
        Send
      </Button>
    </form>
  );
}

/** A memory card: the entry proposed, and its scopes; a scope answers it at once. */
function Memory({ decision, busy, send }: Answering) {
  const entry = decision.candidate ?? {};
  return (
    <>
      <p className="body">{decision.question}</p>
      {(entry.title || entry.body) && (
        <blockquote className="entry">
          {entry.title && <strong>{entry.title}</strong>}
          {entry.type && <span className="note">{entry.type}</span>}
          {entry.body && <p>{entry.body}</p>}
        </blockquote>
      )}
      <div className="options" role="group" aria-label="Remember where">
        {(decision.options ?? []).map((option) => (
          <button
            key={option}
            type="button"
            disabled={busy}
            data-recommended={option === decision.recommendation}
            onClick={() => void send({ answer: option })}
          >
            {option}
          </button>
        ))}
      </div>
    </>
  );
}

/** A plan review: who asks, and the way to the Plan review tab. */
function Plan({ decision }: { decision: DecisionView }) {
  const reveal = useReveal();
  return (
    <>
      <p className="body">{decision.question}</p>
      <div className="options">
        <Button
          variant="primary"
          onClick={() => {
            // The Plan tab shows the open chat's plan: open the plan's chat.
            selectAgent(decision.agent_id);
            selectPlan(decision.id, decision.agent_id);
            reveal("plan");
          }}
        >
          Review plan
        </Button>
      </div>
    </>
  );
}
