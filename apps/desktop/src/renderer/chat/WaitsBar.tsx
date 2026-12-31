// Over the conversation of a chat that waits for your answer: what it asks, and the way to answer
// it. A change that waits for you to try it has the bar of its own (preview/ReadyBar.tsx).

import { Button } from "../design/Button";
import { kindOf, questionsOf } from "../inbox/inbox";
import { openInbox } from "../inbox/opener";
import type { TabId } from "../layout/model";
import { selectPlan } from "../plan/selection";
import type { DecisionView } from "../tasks/state";
import { short } from "./words";

const WAITS = {
  plan: { title: "Plan ready for review", step: "Read the plan" },
  question: { title: "Question for you", step: "Answer it" },
  memory: { title: "A memory waits for your OK", step: "Review it" },
  action: { title: "Waiting for your OK", step: "Review it" },
};

export function WaitsBar({ decision, onShow }: { decision: DecisionView; onShow(tab: TabId): void }) {
  const kind = kindOf(decision);
  const { title, step } = WAITS[kind];
  function next() {
    if (kind !== "plan") return openInbox();
    selectPlan(decision.id, decision.agent_id);
    onShow("plan");
  }
  return (
    <section className="ready-bar" data-waits aria-label="Waiting on you">
      <div className="ready-line">
        <strong>{title}</strong>
        <span className="about">
          {kind === "question" && short(questionsOf(decision)[0].question, 120)}
        </span>
        <Button variant="primary" onClick={next}>
          {step}
        </Button>
      </div>
    </section>
  );
}
