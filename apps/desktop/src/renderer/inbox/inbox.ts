// The Inbox's data: the open decisions of the live state (questions, question cards, plan
// reviews and memory cards), the chats whose results wait, and the body that answers a decision
// (`answer_decision` in services/agentd/src/agentd/web/app.py).

import type { ListedChat } from "../chats/list";
import type { DecisionView, LiveState } from "../tasks/state";

export type DecisionQuestion = NonNullable<DecisionView["questions"]>[number];

/** The results waiting on you: the chats whose agents finished (In review), neither snoozed nor
 *  archived, in the chat list's order. */
export function finishedChats(chats: readonly ListedChat[]): ListedChat[] {
  return chats.filter(
    (chat) => chat.state === "in_review" && !chat.archived && !chat.snoozed_until,
  );
}

/** The decisions waiting on you, oldest first. */
export function openDecisions(state: LiveState | null): DecisionView[] {
  if (state === null) return [];
  return state.decisions
    .filter((decision) => decision.state === undefined || decision.state === "open")
    .sort((a, b) => a.id - b.id);
}

/** Its questions: a card's, or the one question of a plain decision. */
export function questionsOf(decision: DecisionView): DecisionQuestion[] {
  if (decision.questions && decision.questions.length > 0) return decision.questions;
  return [
    {
      question: decision.question ?? "",
      options: decision.options ?? [],
      recommendation: decision.recommendation ?? null,
    },
  ];
}

export function kindOf(decision: DecisionView): "plan" | "memory" | "question" {
  return decision.kind === "plan" || decision.kind === "memory" ? decision.kind : "question";
}

/** The answer's path; agentd numbers decisions. */
export function answerPath(id: number): string {
  if (!Number.isInteger(id) || id < 0) throw new Error(`not a decision: ${id}`);
  return `/api/decisions/${id}/answer`;
}

/** The body that answers it: one `answer`, or for a card of several questions `answers`, one
 *  per question in order. Every answer must be given. */
export function answerBody(answers: string[]): { answer: string } | { answers: string[] } {
  const given = answers.map((answer) => answer.trim());
  if (given.length === 0 || given.some((answer) => answer === "")) {
    throw new Error("Answer every question first.");
  }
  return given.length === 1 ? { answer: given[0] } : { answers: given };
}
