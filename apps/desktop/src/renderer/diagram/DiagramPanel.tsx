// The Diagram tab (docs/design/ 57 and 58): what the chat's lead drew, its plan or what changed, with
// the parts that are new or change listed beside it. While the plan waits for you, the header has the
// way to approve it.

import { useState } from "react";

import { problem } from "../chats/api";
import { HeaderActions } from "../chats/HeaderActions";
import { type OpenChat, useOpenChat } from "../chats/open";
import { Button } from "../design/Button";
import { answerPath } from "../inbox/inbox";
import { useReveal } from "../layout/reveal";
import { APPROVE } from "../plan/plan";
import { answeringPlan, isWritingPlan, selectPlan } from "../plan/selection";
import { useLiveState } from "../tasks/useLiveState";
import { shownName } from "../team/team";
import { useAskedDiagram } from "./asked";
import { DiagramFrame } from "./DiagramFrame";
import { useDiagramActions } from "./DiagramActions";
import {
  aboutOf,
  basesOf,
  chatDiagramsPath,
  choicesOf,
  type Diagram,
  entriesOf,
  headingOf,
  legendOf,
  newest,
} from "./diagrams";
import { useDiagrams } from "./useDiagrams";

export function DiagramPanel() {
  const chat = useOpenChat();
  if (chat === null) return <p className="tab-empty">Pick a chat to see its diagrams.</p>;
  return <ChatDiagrams key={chat.id} chat={chat} />;
}

function ChatDiagrams({ chat }: { chat: OpenChat }) {
  const { diagrams, error, again } = useDiagrams(chatDiagramsPath(chat.id), chat.diagrams);
  const [picked, setPicked] = useState<string | null>(null);
  useAskedDiagram(chat.id, setPicked);
  const choices = choicesOf(diagrams ?? []);
  const last = newest(diagrams ?? []);
  const choice = choices.find(({ name }) => name === (picked ?? last?.name)) ?? null;
  /** Null for one that is offered before it is drawn. */
  const shown = choice === null ? last : choice.diagram;
  const ref = shown === null ? null : { kind: "chat" as const, owner: chat.id, name: shown.name };
  const actions = useDiagramActions(ref, shown?.title ?? "");

  if (diagrams === null) {
    return error === null ? (
      <p className="tab-empty">Reading the diagrams…</p>
    ) : (
      <p className="tab-empty error" role="alert">
        {error}
        <Button onClick={again}>Try again</Button>
      </p>
    );
  }
  if (last === null) return <p className="tab-empty">No diagram yet.</p>;

  const bases = new Set(chat.repos.map((repo) => repo.base));
  const lead = chat.team.find((agent) => agent.id === chat.id);
  const failed = actions.error ?? error;
  return (
    <section className="diagram" aria-label="Diagram">
      <ApprovePlan chat={chat} />
      <div className="diagram-bar">
        <div className="ui-segmented" role="group" aria-label="Diagrams">
          {choices.map(({ name, text }) => (
            <button
              key={name}
              type="button"
              aria-pressed={name === (shown ?? choice)?.name}
              onClick={() => setPicked(name)}
            >
              {text}
            </button>
          ))}
        </div>
        <p title={shown === null ? undefined : basesOf(shown)}>
          {shown !== null && aboutOf(shown, bases.size === 1 ? [...bases][0] : null)}
        </p>
        {actions.open}
        {actions.save}
      </div>
      {failed !== null && (
        <p className="error" role="alert">
          {failed}
        </p>
      )}
      {shown === null || ref === null ? (
        <p className="tab-empty">
          {choice?.name === "delta" ? "What changed isn’t drawn yet." : "The plan wasn’t drawn."}
        </p>
      ) : (
        <div className="diagram-body">
          <div className="diagram-canvas">
            <Legend diagram={shown} />
            <DiagramFrame of={ref} diagram={shown} />
          </div>
          <Changes diagram={shown} by={lead === undefined ? "Lead" : shownName(lead, chat.id)} />
        </div>
      )}
    </section>
  );
}

export function Legend({ diagram }: { diagram: Diagram }) {
  const legend = legendOf(diagram);
  return (
    <div className="diagram-legend">
      {legend.length > 0 && (
        <ul aria-label="Legend">
          {legend.map(([change, word]) => (
            <li key={change} data-change={change}>
              {word}
            </li>
          ))}
        </ul>
      )}
      <p>Click a box to trace what it calls and what calls it</p>
    </div>
  );
}

function Changes({ diagram, by }: { diagram: Diagram; by: string }) {
  const entries = entriesOf(diagram);
  return (
    <aside className="diagram-aside" aria-label={headingOf(diagram)}>
      <h3>{headingOf(diagram)}</h3>
      {entries.length === 0 ? (
        <p>Nothing in this diagram is marked as new or changed.</p>
      ) : (
        <ul>
          {entries.map(({ key, change, label, about }) => (
            <li key={key} data-change={change}>
              <strong>{label}</strong>
              {about !== "" && <span>{about}</span>}
            </li>
          ))}
        </ul>
      )}
      {/* Checked: only a description that passed is drawn. */}
      <footer>
        Drawn by {by} · checked · <code title={diagram.file}>{diagram.file}</code>
      </footer>
    </aside>
  );
}

/** Approves the plan of the chat's lead that waits for you, whatever tab shows it. */
function ApprovePlan({ chat }: { chat: OpenChat }) {
  const { state } = useLiveState();
  const reveal = useReveal();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const plan = state?.decisions.findLast(
    (each) =>
      each.kind === "plan" && each.agent_id === chat.id && (each.state === undefined || each.state === "open"),
  );
  if (plan === undefined) return null;

  async function approve(id: number) {
    // What you wrote on it in the Plan tab would be lost: decide there.
    if (isWritingPlan(id)) {
      selectPlan(id, chat.id);
      return reveal("plan");
    }
    answeringPlan(id, chat.id);
    setSending(true);
    setError(null);
    try {
      await window.openfleet.agentd.call("POST", answerPath(id), { answer: APPROVE });
    } catch (failure) {
      setError(problem(failure));
      setSending(false);
    }
  }
  return (
    <>
      <HeaderActions>
        <Button variant="primary" disabled={sending} onClick={() => void approve(plan.id)}>
          Approve the plan
        </Button>
      </HeaderActions>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
