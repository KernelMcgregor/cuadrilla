// What the lead asks about a copy that could not be set up, in its own turn (docs/design/69) rather
// than in the bar over the conversation.

import { useState } from "react";

import { problem } from "../chats/api";
import { Button } from "../design/Button";
import { Markdown } from "../design/Markdown";
import { answerPath, kindOf, questionsOf } from "../inbox/inbox";
import type { DecisionView } from "../tasks/state";

/** Whether its answers fit in a row of buttons: one question, with a few options. */
export const asksInPlace = (decision: DecisionView): boolean => {
  const questions = questionsOf(decision);
  return kindOf(decision) === "question" && questions.length === 1 && questions[0].options.length > 0;
};

export function SetupQuestion({
  decision,
  said,
}: {
  decision: DecisionView;
  /** What the lead wrote last: a question that ends it isn't shown twice. */
  said: string;
}) {
  const [{ question, options }] = questionsOf(decision);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function answer(text: string) {
    setBusy(true);
    setError(null);
    try {
      await window.openfleet.agentd.call("POST", answerPath(decision.id), { answer: text });
    } catch (failure) {
      setError(problem(failure));
      setBusy(false);
    }
  }

  return (
    <section className="setup-question" aria-label="The lead asks">
      {!said.trimEnd().endsWith(question.trim()) && <Markdown text={question} />}
      <div>
        {options.map((option, at) => (
          <Button
            key={option}
            variant={at === 0 ? "primary" : undefined}
            disabled={busy}
            onClick={() => void answer(option)}
          >
            {option}
          </Button>
        ))}
      </div>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
