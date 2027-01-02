// The Inbox's data: the open decisions of the live state (questions, question cards, plan
// reviews and memory cards), the chats whose results wait, and the body that answers a decision
// (`answer_decision` in services/agentd/src/agentd/web/app.py).

import type { ListedChat } from "../chats/list";
import { planBlocks, planLines } from "../plan/plan";
import type { DecisionView, LiveState } from "../tasks/state";
import type { ReadMarks } from "./readMarks";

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

export function kindOf(decision: DecisionView): "plan" | "memory" | "action" | "question" {
  if (["quick_action", "issue_action", "outside_change"].includes(decision.kind ?? "")) return "action";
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

/** What marks a chat's result, and a decision, as read. */
export const chatMark = (chat: ListedChat): ReadMarks => ({
  [`chat:${chat.id}`]: chat.last_activity ?? "",
});
export const decisionMark = (decision: DecisionView): ReadMarks => ({
  [`decision:${decision.id}`]: decision.created_at ?? "",
});

/** Whether what `mark` marks was read, and has not changed since. */
export const isRead = (marks: ReadMarks, mark: ReadMarks): boolean =>
  Object.entries(mark).every(([name, at]) => marks[name] === at);

const TITLES = { plan: "plan ready", memory: "remember this?", action: "needs your OK", question: "question for you" };

/** What waits, after its chat's title: "Interruption queue: plan ready". */
export function titleOf(decision: DecisionView, chat: string | null): string {
  const asked = questionsOf(decision).length;
  const what =
    kindOf(decision) === "question" && asked > 1 ? `${asked} questions for you` : TITLES[kindOf(decision)];
  return `${chat ?? decision.agent_name ?? decision.agent_id}: ${what}`;
}

/** Not the name of a worker: who does a step that is everyone's. */
const EVERYONE = new Set(["both", "all", "everyone", "lead"]);

/** What a plan holds, from its own numbered steps: "4 steps, 2 workers, about 50 minutes."; null
 *  for one without steps. */
export function planFacts(text: string): string | null {
  const steps = planBlocks(planLines(text), new Set()).flatMap(({ step }) => (step ? [step] : []));
  if (steps.length === 0) return null;
  const workers = new Set(steps.flatMap(({ who }) => (who && !EVERYONE.has(who) ? [who] : []))).size;
  const times = steps.map(({ time }) => minutesOf(time));
  // Only a plan that times every step says how long it takes.
  const total = times.every((each) => each !== null) ? times.reduce((sum, each) => sum + each!, 0) : 0;
  const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
  return `${[
    count(steps.length, "step"),
    workers > 0 && count(workers, "worker"),
    total > 0 && `about ${count(Math.round(total), "minute")}`,
  ]
    .filter(Boolean)
    .join(", ")}.`;
}

/** `10 min`, `~1.5 h` or `5-10 min` (its longer end), in minutes. */
function minutesOf(time: string | null): number | null {
  const [, amount, unit] = /(\d+(?:[.,]\d+)?) ?([a-z]+)$/i.exec(time ?? "") ?? [];
  if (amount === undefined) return null;
  return Number(amount.replace(",", ".")) * (/^h/i.test(unit) ? 60 : 1);
}
