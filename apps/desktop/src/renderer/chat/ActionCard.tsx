// The card of what a chat's lead asks cuadrilla to do once you confirm it: a quick action on your
// checkouts, a change to an issue, or one outside the code.

import type { ReactElement } from "react";

import type { DecisionView } from "../tasks/state";
import { IssueCard, issueActionOf } from "./IssueCard";
import { OutsideChangeCard, outsideChangeOf } from "./OutsideChangeCard";
import { QuickActionCard, quickActionOf } from "./QuickActionCard";

/** Null: the decision is of another kind, or a newer service's that can't be read. */
export function actionCard(decision: DecisionView, onAnswer?: () => void): ReactElement | null {
  const quick = quickActionOf(decision);
  if (quick) return <QuickActionCard key={decision.id} decision={decision} card={quick} onAnswer={onAnswer} />;
  const change = outsideChangeOf(decision);
  if (change) return <OutsideChangeCard key={decision.id} decision={decision} card={change} onAnswer={onAnswer} />;
  const issue = issueActionOf(decision);
  return issue && <IssueCard key={decision.id} decision={decision} card={issue} onAnswer={onAnswer} />;
}
