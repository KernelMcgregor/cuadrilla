// What an agent asks to change outside the code, in a service behind a connection, before anything
// changes (docs/design/64): which service and whether it's production, the value now and after, and
// the exact call, which is what runs once you confirm. The name of the setting, the value now and what
// it affects are the agent's words; the rest is the call's
// (services/agentd/src/agentd/outside_changes.py). The card leaves with its decision.

import { useState } from "react";

import { Badge } from "../design/Badge";
import { Button } from "../design/Button";
import { Icon, type IconName } from "../design/Icon";
import { answerPath } from "../inbox/inbox";
import type { DecisionView, OutsideChange } from "../tasks/state";

const SHORT = 40; // characters of a value that stands in a box
const LINE = 60; // characters of a longer one before "Show all"

/** The decision's card; null: it is of another kind, or a newer service's that can't be read. */
export function outsideChangeOf(decision: DecisionView): OutsideChange | null {
  const card = decision.kind === "outside_change" ? (decision.candidate as OutsideChange | null) : null;
  return typeof card?.connection === "string" && typeof card.arguments === "string" ? card : null;
}

/** What a connection is for, as far as its name tells. */
export function connectionIcon(name: string): IconName {
  if (/workos|auth|sign-?in|login/i.test(name)) return "secure";
  return /foundry|assistant|openai|\bai\b/i.test(name) ? "happened" : "outside";
}

export function OutsideChangeCard({
  decision,
  card,
  onAnswer = () => {},
}: {
  decision: DecisionView;
  card: OutsideChange;
  onAnswer?(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [answered, setAnswered] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function answer(text: string) {
    setBusy(true);
    setError(null);
    onAnswer();
    try {
      await window.openfleet.agentd.call("POST", answerPath(decision.id), { answer: text, version: card.version });
      setAnswered(true);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }
  const off = busy || answered;
  const production = card.environment !== "test";
  const { setting, before, after, affects, others = 0 } = card;
  const boxes = before !== null && after !== null && before.length <= SHORT && after.length <= SHORT;

  return (
    <section className="quick-action outside-change" aria-label={card.heading}>
      <header>
        <Icon name={connectionIcon(card.connection)} size="sm" />
        <strong>{card.heading}</strong>
        <Badge tone={production ? "failed" : undefined}>{production ? "production" : "test"}</Badge>
        <Badge tone="waiting">needs your OK</Badge>
      </header>
      <div className="quick-action-body">
        {setting !== null && (
          <dl>
            <dt>Setting</dt>
            <dd>{named(setting)}</dd>
            {boxes ? (
              <div className="outside-change-values">
                <div>
                  <span>Now</span>
                  <strong>{before === "" ? "empty" : before}</strong>
                </div>
                <Icon name="forward" size="sm" />
                <div data-after>
                  <span>After</span>
                  <strong>{after === "" ? "empty" : after}</strong>
                </div>
              </div>
            ) : (
              <>
                {before !== null && <Value name="Now" text={before} />}
                {after !== null && <Value name="After" text={after} />}
              </>
            )}
            {affects !== null && (
              <>
                <dt>Affects</dt>
                <dd>{affects}</dd>
              </>
            )}
          </dl>
        )}
        {before === null && (
          <p className="outside-change-unknown">
            <Icon name="warning" size="sm" />
            {setting === null
              ? "The agent didn’t say what this changes: look at the call."
              : `The old ${(after?.length ?? 0) > SHORT ? "text" : "value"} couldn’t be read, so this can’t be put back for you.`}
          </p>
        )}
        <details open={setting === null || after === null || undefined}>
          <summary>
            The exact call
            {others > 0 && `: sets ${card.argument} and ${others} more ${others === 1 ? "value" : "values"}`}
          </summary>
          <pre className="quick-action-commands">{`${card.tool}\n${card.arguments}`}</pre>
          {card.hidden && <p className="about">What looks like a secret is hidden here.</p>}
        </details>
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer>
        <span className="about">{card.asks}</span>
        <Button disabled={off} onClick={() => void answer("Cancel")}>
          Cancel
        </Button>
        <Button variant="primary" disabled={off} onClick={() => void answer(card.confirm)}>
          {card.confirm}
        </Button>
      </footer>
    </section>
  );
}

/** `**support-assistant**` in bold, as agents write a name. */
const named = (text: string) =>
  text.split(/\*\*(.+?)\*\*/).map((part, n) => (n % 2 === 1 ? <strong key={n}>{part}</strong> : part));

/** The first words of a long text. */
const start = (text: string) => text.slice(0, LINE).replace(/\s+\S*$/, "");

/** A value too long for a box: its start, and all of it once you ask. */
function Value({ name, text }: { name: string; text: string }) {
  const [all, setAll] = useState(false);
  const long = text.length > LINE;
  return (
    <>
      <dt>{name}</dt>
      <dd>
        {text === "" ? "empty" : long && !all ? `“${start(text)}…”` : `“${text}”`}{" "}
        {long && (
          <button type="button" aria-label={`Show ${all ? "less" : "all"} of ${name}`} onClick={() => setAll(!all)}>
            {all ? "Show less" : "Show all"}
          </button>
        )}
      </dd>
    </>
  );
}
