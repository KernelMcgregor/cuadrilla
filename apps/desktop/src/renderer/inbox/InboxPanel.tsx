// The Inbox, as docs/design/24 draws it: everything waiting on you, a row each. First overnight
// mode's morning summary, until you put it away; then the live state's open decisions, oldest
// first; then the chats whose agents finished. A plan is approved in place, or opened; a question
// is answered in place, with an option or in your own words (typed or dictated), once you ask for
// its form; a memory card with one of its scopes. A finished chat has its next step, which opens
// the chat where you take it. A decision not read yet is highlighted. Mark all read takes the
// highlights off and the results out, but not a failed one; a decision stays until it is answered,
// and leaves when the next live state no longer lists it.

import { useEffect, useState, type ReactNode } from "react";

import { OutsideChangeCard, outsideChangeOf } from "../chat/OutsideChangeCard";
import { QuickActionCard, quickActionOf } from "../chat/QuickActionCard";
import { asOutcome, nextOf, useRead } from "../chat/outcome";
import { agentsOf, chatOf } from "../chat/record";
import { chatPath } from "../chats/api";
import { ago, type ListedChat } from "../chats/list";
import { pullsOf, useBranchPulls } from "../chats/pulls";
import { Dot } from "../design/Badge";
import { Button } from "../design/Button";
import { Rows } from "../design/List";
import { Markdown } from "../design/Markdown";
import { DictatedBox } from "../dictation/DictatedBox";
import { useBoxesDictated } from "../dictation/useDictated";
import { useDraft } from "../layout/drafts";
import type { TabId } from "../layout/model";
import { useReveal, useTry } from "../layout/reveal";
import { SummaryCard } from "../overnight/SummaryCard";
import { APPROVE, asPlanView, planPath } from "../plan/plan";
import { answeringPlan, isWritingPlan, selectPlan } from "../plan/selection";
import { selectAgent, writeIn } from "../session/selection";
import { childRepos, type DecisionView, memoryEntry } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import {
  answerBody,
  answerPath,
  chatMark,
  decisionMark,
  isRead,
  kindOf,
  openDecisions,
  planFacts,
  questionsOf,
  titleOf,
} from "./inbox";
import type { ReadMarks } from "./readMarks";

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

/** `finished`: the chats whose results wait and are not read; `chats`: all of them, for the
 *  titles. */
export function InboxPanel({
  chats = [],
  finished = [],
  marks = {},
  onRead = () => {},
}: {
  chats?: readonly ListedChat[];
  finished?: readonly ListedChat[];
  marks?: ReadMarks;
  onRead?(marks: ReadMarks): void;
}) {
  const { state, running } = useLiveState();
  const open = openDecisions(state);
  const morning = state?.overnight?.summary ?? null;
  const agents = agentsOf(state);
  const project = state?.projects[0];
  const pulls = useBranchPulls(
    finished.length > 0 ? (project?.name ?? null) : null,
    finished.map((chat) => chat.id).join(" "),
    childRepos(project).map((repo) => repo.name),
  );
  const unread = open.filter((decision) => !isRead(marks, decisionMark(decision)));
  const need = open.length;
  // One that failed stays until you open it: nothing else here would say so.
  const ended = finished.filter((chat) => chat.lead?.status !== "failed");
  return (
    <div className="inbox" data-stale={!running}>
      <div className="inbox-head">
        <h2>Inbox</h2>
        {need + finished.length > 0 && (
          <span>
            {[
              need > 0 && `${need} ${need === 1 ? "needs" : "need"} you`,
              finished.length > 0 && `${finished.length} finished`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        )}
      </div>
      {!running && <p className="stale">The service is not running; this may be out of date.</p>}
      {need === 0 && finished.length === 0 && morning === null && (
        <p className="placeholder">Nothing is waiting on you.</p>
      )}
      {morning !== null && (
        <ul className="cards" aria-label="Overnight">
          <SummaryCard key={morning.id} summary={morning} />
        </ul>
      )}
      {need > 0 && (
        <Rows className="cards" aria-label="Waiting on you">
          {open.map((decision) => (
            <Waiting
              key={decision.id}
              decision={decision}
              chat={
                chatOf(decision.agent_id, agents, chats)?.title ??
                // Until the chats are read: the lead's own name is a cut of the task's text.
                agents.find((agent) => agent.id === decision.agent_id)?.title ??
                null
              }
              unread={unread.includes(decision)}
              onRead={() => onRead(decisionMark(decision))}
            />
          ))}
        </Rows>
      )}
      {finished.length > 0 && (
        <Rows className="cards" aria-label="Finished">
          {finished.map((chat) => (
            <Result
              key={chat.id}
              chat={chat}
              project={project?.name ?? null}
              pulls={pullsOf(chat, pulls).map(({ number }) => number)}
              onRead={() => onRead(chatMark(chat))}
            />
          ))}
        </Rows>
      )}
      {unread.length + ended.length > 0 && (
        <div className="inbox-foot">
          <Button
            variant="ghost"
            onClick={() =>
              onRead(Object.assign({}, ...unread.map(decisionMark), ...ended.map(chatMark)))
            }
          >
            Mark all read
          </Button>
        </div>
      )}
    </div>
  );
}

/** Opens the agent's chat in the Chat tab, which shows its latest turn. */
function useOpenChat(): (agentId: string) => void {
  const reveal = useReveal();
  return (agentId) => {
    selectAgent(agentId);
    reveal("chat");
  };
}

/** A row: its dot, what it is, when, a line about it, and what can be done with it. */
function Row({
  label,
  kind,
  tone,
  title,
  when,
  unread = false,
  children,
}: {
  label: string;
  kind: string;
  tone: "waiting" | "review" | "failed";
  title: ReactNode;
  when: string | undefined;
  unread?: boolean;
  children: ReactNode;
}) {
  return (
    <li className="inbox-card" data-kind={kind} data-unread={unread || undefined} aria-label={label}>
      <Dot tone={tone} />
      <div className="card-head">
        <h3>{title}</h3>
        <time dateTime={when}>{ago(when)}</time>
      </div>
      {children}
    </li>
  );
}

/** What a finished chat's next step says, and the tab where you take it, as What happened has them
 *  (chat/OutcomeCard.tsx). Nothing lands or is marked done from here. */
const STEPS: Record<string, { text: string; tab: TabId; title: string }> = {
  test: { text: "Test it", tab: "preview", title: "Open the chat's Preview" },
  land: { text: "Land", tab: "chat", title: "Open the chat, to choose how it lands" },
  commit: { text: "Commit the changes", tab: "changes", title: "Open the chat's changes" },
  mark_done: { text: "Mark done", tab: "chat", title: "Open the chat, to look and mark it done" },
  ask: { text: "Tell the lead how to go on", tab: "chat", title: "Open the chat, to write to its lead" },
};

/** A chat whose agents finished: how it ended, the way to its result, and its next step once that
 *  is read. */
function Result({
  chat,
  project,
  pulls,
  onRead,
}: {
  chat: ListedChat;
  project: string | null;
  pulls: readonly number[];
  onRead(): void;
}) {
  const openChat = useOpenChat();
  const reveal = useReveal();
  const tryIt = useTry();
  const outcome = useRead(
    project === null ? null : `${chatPath(project, chat.id)}/outcome`,
    `${chat.state} ${chat.last_activity}`,
    asOutcome,
  );
  const next = nextOf(outcome, chat.state);
  const step = next === null ? undefined : STEPS[next];

  function take(tab: TabId) {
    onRead();
    if (tab === "preview") return tryIt(chat.id);
    selectAgent(chat.id);
    if (next === "ask") writeIn(chat.id);
    reveal(tab);
  }

  const failed = chat.lead?.status === "failed";
  const stopped = chat.lead?.status === "stopped";
  const how = failed
    ? "the last turn failed"
    : stopped
      ? "stopped"
      : `${(chat.agents ?? 1) > 1 ? "agents" : "agent"} finished`;
  const open =
    pulls.length === 0
      ? ""
      : `PR ${pulls.map((number) => `#${number}`).join(", ")} open. `;
  return (
    <Row
      label={`Chat ${chat.title}`}
      kind="result"
      tone={failed ? "failed" : "review"}
      when={chat.last_activity}
      title={
        <button
          type="button"
          onClick={() => {
            onRead();
            openChat(chat.id);
          }}
        >
          {chat.title}: {how}
        </button>
      }
    >
      <p className="body">{open}Moved to In review.</p>
      {step && (
        <div className="options">
          <Button title={step.title} onClick={() => take(step.tab)}>
            {step.text}
          </Button>
        </div>
      )}
    </Row>
  );
}

/** One decision; `send` answers it once, and keeps agentd's refusal on the row. */
function Waiting({
  decision,
  chat,
  unread,
  onRead,
}: {
  decision: DecisionView;
  /** The title of the chat it is from. */
  chat: string | null;
  unread: boolean;
  onRead(): void;
}) {
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const openChat = useOpenChat();
  const kind = kindOf(decision);
  const action = quickActionOf(decision);
  const change = outsideChangeOf(decision);

  async function send(body: object) {
    setSending(true);
    setError(null);
    onRead();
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
  const see =
    decision.agent_state === "gone" ? (
      <span className="note">Its agent was removed</span>
    ) : (
      <Button
        onClick={() => {
          onRead();
          openChat(decision.agent_id);
        }}
      >
        Open chat
      </Button>
    );
  const answering = { decision, busy, send, onRead, see };
  return (
    <Row
      label={`Decision #${decision.id}`}
      kind={kind}
      tone="waiting"
      when={decision.created_at}
      unread={unread}
      title={titleOf(decision, chat)}
    >
      {kind === "question" && <Questions {...answering} />}
      {kind === "memory" && <Memory {...answering} />}
      {kind === "plan" && <Plan {...answering} />}
      {kind === "action" &&
        (action || change ? (
          <>
            {action && <QuickActionCard decision={decision} card={action} onAnswer={onRead} />}
            {change && <OutsideChangeCard decision={decision} card={change} onAnswer={onRead} />}
            <div className="options">{see}</div>
          </>
        ) : (
          <Questions {...answering} />
        ))}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </Row>
  );
}

interface Answering {
  decision: DecisionView;
  busy: boolean;
  send(body: object): Promise<void>;
  onRead(): void;
  /** The way to its chat. */
  see: ReactNode;
}

/** A question, or each question of a card. Answer opens its form: a box for each, one Send for
 *  all. What was written there keeps it open. */
function Questions({ decision, busy, send, onRead, see }: Answering) {
  const questions = questionsOf(decision);
  const [answers, setAnswers] = useDraft<string[]>(
    `answers:${decision.id}`,
    questions.map(() => ""),
  );
  const { dictating, onDictating } = useBoxesDictated();
  const [error, setError] = useState<string | null>(null);
  const many = questions.length > 1;
  const [answering, setAnswering] = useState(answers.some((answer) => answer !== ""));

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

  if (!answering) {
    return (
      <>
        {questions.map((asked, n) => (
          <div key={n} className="body">
            <Markdown text={asked.question} />
          </div>
        ))}
        <div className="options">
          <Button
            onClick={() => {
              onRead();
              setAnswering(true);
            }}
          >
            Answer
          </Button>
          {see}
        </div>
      </>
    );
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
            <legend className="body">
              <Markdown text={asked.question} inline />
            </legend>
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
                    <Markdown text={option} inline links={false} />
                  </button>
                ))}
              </div>
            )}
            {asked.recommendation && (
              <p className="recommendation">
                Recommended: <Markdown text={asked.recommendation} inline />
              </p>
            )}
            <DictatedBox
              label={label}
              rows={2}
              value={answers[n]}
              placeholder="Pick an option or write your answer"
              onChange={(text) => set(n, text)}
              onDictating={onDictating}
            />
          </fieldset>
        );
      })}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {decision.without_answer && (
        <p className="note">
          Without an answer: <Markdown text={decision.without_answer} inline />
        </p>
      )}
      <div className="options">
        <Button variant="primary" type="submit" disabled={busy || dictating}>
          Send
        </Button>
        {see}
      </div>
    </form>
  );
}

/** A memory card: the entry proposed, and its scopes; a scope answers it at once. */
function Memory({ decision, busy, send }: Answering) {
  const entry = memoryEntry(decision) ?? {};
  return (
    <>
      {entry.title && <p className="body entry">{entry.title}</p>}
      <div className="body">
        <Markdown text={entry.body || (decision.question ?? "")} />
      </div>
      <div className="options" role="group" aria-label="Remember where">
        {(decision.options ?? []).map((option) => (
          <Button
            key={option}
            variant={option === decision.recommendation ? "primary" : undefined}
            disabled={busy}
            onClick={() => void send({ answer: option })}
          >
            {option}
          </Button>
        ))}
      </div>
    </>
  );
}

/** A plan review: what the plan holds, Approve, and the way to the Plan tab. */
function Plan({ decision, busy, send, onRead }: Answering) {
  const reveal = useReveal();
  const { id, agent_id: agentId } = decision;
  const [facts, setFacts] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    window.openfleet.agentd.call("GET", planPath(id)).then(
      (raw) => current && setFacts(planFacts(asPlanView(raw)?.text ?? "")),
      () => {}, // the Plan tab says why
    );
    return () => {
      current = false;
    };
  }, [id]);

  function open() {
    onRead();
    // The Plan tab shows the open chat's plan: open the plan's chat.
    selectAgent(agentId);
    selectPlan(id, agentId);
    reveal("plan");
  }

  function approve() {
    // What you wrote on it in the Plan tab would be lost: decide there.
    if (isWritingPlan(id)) return open();
    answeringPlan(id, agentId);
    void send({ answer: APPROVE });
  }

  return (
    <>
      <p className="body">{facts ?? "Waits for your review."}</p>
      <div className="options">
        <Button variant="primary" disabled={busy} onClick={approve}>
          Approve
        </Button>
        <Button onClick={open}>Open plan</Button>
      </div>
    </>
  );
}
