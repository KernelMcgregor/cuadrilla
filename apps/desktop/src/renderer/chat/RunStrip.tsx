// The run of the chat's workflow, over its conversation (docs/design/11-workflow-run.png): a card
// per step with who runs it and how it stands, the agents it started, the checklist of the one at
// work, and what the end will do. A gate has a card only while it waits on you.

import { useContext, type ReactNode } from "react";

import { Avatar } from "../design/Avatar";
import { Markdown } from "../design/Markdown";
import { modelName } from "../chats/models";
import type { AgentView, LiveState } from "../tasks/state";
import { titled, workflowTitle } from "../workflows/library";
import { stepLooks } from "../workflows/graph";
import type { RunStep, WorkflowRun } from "../workflows/runs";
import type { Checks } from "./checks";
import { CheckList } from "./CheckList";
import type { AgentDetail } from "./DetailPane";
import { Face, type Who } from "./Lines";
import { ShortenContext } from "./paths";
import { Steps, type Changed, type Worker } from "./Progress";

const STATES: Record<string, string> = {
  running: "working",
  waiting: "waiting on you",
  done: "done",
  stopped: "stopped",
};

const ENDS: Record<string, string> = {
  merge: "Merge into base branch",
  pull_request: "Open a pull request",
  report: "Write a report",
  none: "Finish",
};

/** An agent step by its role, the lead's by what the step is. */
const nameOf = ({ id, role }: RunStep) => titled(role == null || role === "lead" ? id : role);

/** Whether the agent is the step's own, handed over by the lead: it is called as the step is. */
const isOwn = (step: RunStep, name: string) =>
  [step.id, nameOf(step)].some((each) => each.toLowerCase() === name.toLowerCase());

/** The step's own agent among those it started: called as the step is, or, when named for its job,
 *  the only one with the step's role. */
function ownOf(step: RunStep, team: readonly string[], agents: readonly AgentView[], who: Who) {
  const called = team.find((id) => isOwn(step, who.name(id)));
  if (called !== undefined || step.splits || step.role == null || step.role === "lead") return called;
  const same = agents.filter((each) => team.includes(each.id) && each.role === step.role);
  return same.length === 1 && who.job(same[0].id) !== null ? same[0].id : undefined;
}

/** Who the details of a step are about: its own agent, or the first one of a parallel step, else the
 *  lead, who runs it. */
function detailOf(step: RunStep, lead: string, agents: readonly AgentView[], who: Who): AgentDetail {
  const team = (step.agents ?? []).filter((id) => agents.some((each) => each.id === id));
  const own = ownOf(step, team, agents, who) ?? (step.kind === "parallel" ? team[0] : undefined);
  return { agent: own ?? lead, step: { id: step.id, name: nameOf(step) } };
}

/** The details of the step the run is at; at a gate, those of the step that led to it. */
export function stepAtWork(
  run: WorkflowRun,
  lead: string,
  agents: readonly AgentView[],
  who: Who,
): AgentDetail | null {
  const at = run.steps.findIndex((step) => step.current);
  const step = run.steps
    .slice(0, at + 1)
    .findLast((each) => each.kind !== "gate" && each.kind !== "branch" && each.state !== "pending");
  return step === undefined ? null : detailOf(step, lead, agents, who);
}

export function RunStrip({
  run,
  lead,
  workers,
  agents,
  who,
  changed,
  tests,
  checks = null,
  state,
  picked = null,
  onShow,
  onStep,
}: {
  run: WorkflowRun;
  /** The chat's lead, who runs the steps. */
  lead: string;
  workers: readonly Worker[];
  agents: readonly AgentView[];
  who: Who;
  /** What the chat changed so far; null while nothing, or not known. */
  changed: Changed | null;
  /** How its last test run ended; null: none did. */
  tests: boolean | null;
  /** The latest checks of its work; null: none ran. */
  checks?: Checks | null;
  state: LiveState | null;
  /** Whose details are beside the conversation. */
  picked?: AgentDetail | null;
  /** Shows the agent's details, or its own conversation where they have no room. */
  onShow(id: string): void;
  /** Shows the details of a step; absent where they have no room. */
  onStep?(detail: AgentDetail): void;
}) {
  const shorten = useContext(ShortenContext);
  const steps = run.steps.filter((step) => step.kind !== "gate" || step.current);
  const led = steps.filter((step) => step.kind === "agent");
  const looks = stepLooks(led.map((step) => ({ name: nameOf(step), splits: step.splits === true })));
  // What changed is the work of the step that splits it, once it has started.
  const builder = steps.findLast(
    (step) => step.state !== "pending" && !step.read_only && step.kind !== "gate",
  );

  return (
    <section className="run-strip" aria-label={`Run of ${workflowTitle(run.workflow)}`}>
      <ol>
        {steps.map((step) => {
          const team = (step.agents ?? []).filter((id) => agents.some((each) => each.id === id));
          const own = ownOf(step, team, agents, who);
          const runner = workers.find((each) => each.id === (own ?? lead));
          const row = run.rows.findLast((each) => each.step === step.id && each.block === null);
          const model = row?.agent?.model ?? step.model ?? null;
          const provider = state?.providers.find((each) => each.name === row?.agent?.program);
          return (
            <Card
              key={step.id}
              title={step.kind === "gate" ? "Your approval" : nameOf(step)}
              picked={picked?.step?.id === step.id}
              onPick={
                onStep && ["agent", "parallel"].includes(step.kind) && step.state !== "pending"
                  ? () => onStep(detailOf(step, lead, agents, who))
                  : undefined
              }
              face={
                step.kind !== "agent" ? null : own !== undefined ? (
                  <Face who={who} id={own} size="md" />
                ) : (
                  <Avatar name={nameOf(step)} look={looks[led.indexOf(step)]} />
                )
              }
              step={step}
              about={[model && modelName(provider, model), step.read_only && "separate, read-only"]
                .filter(Boolean)
                .join(" · ")}
            >
              {step.output != null && <p>{shorten(step.output)}</p>}
              {team.length > (own === undefined ? 0 : 1) && (
                <ul className="run-agents" aria-label="Agents it started">
                  {team
                    .filter((id) => id !== own)
                    .map((id) => {
                      const role = agents.find((each) => each.id === id)?.role ?? "";
                      const saved = (step.sub_roles ?? []).includes(role);
                      return (
                        <li key={id}>
                          <Face who={who} id={id} size="line" />
                          <button
                            type="button"
                            aria-pressed={onStep && picked?.agent === id && picked.step === undefined}
                            onClick={() => onShow(id)}
                          >
                            {who.name(id)}
                          </button>
                          <span>{saved ? `${role} role` : "its own"}</span>
                        </li>
                      );
                    })}
                </ul>
              )}
              {step === builder && changed !== null && (
                <p>
                  {changed.files} {changed.files === 1 ? "file" : "files"}
                  {tests !== null && ` · tests ${tests ? "pass" : "fail"}`}
                </p>
              )}
              {step.current && step.kind === "gate" && row?.why && (
                <p>
                  <Markdown text={row.why} inline shorten={shorten} />
                </p>
              )}
              {step.current && runner?.checklist && runner.checklist.total > 0 && (
                <Steps steps={runner.checklist.steps} />
              )}
              {step.current && step.kind === "agent" && checks !== null && <CheckList checks={checks} />}
            </Card>
          );
        })}
        <li className="run-ends">
          <Arrow />
          <div>
            <div className="run-end">
              <strong>{ENDS[run.end ?? "none"] ?? titled(run.end ?? "")}</strong>
              <span>
                {run.end === "merge"
                  ? "if every rule passes and merging is allowed"
                  : run.otherwise === "ask"
                    ? "if every rule passes"
                    : ""}
              </span>
            </div>
            {run.otherwise === "ask" && (
              <div className="run-end">
                <strong>Ask you</strong>
                <span>
                  if any rule fails{run.rounds != null && run.rounds > 1 && `, or after ${run.rounds} rounds`}
                </span>
              </div>
            )}
          </div>
        </li>
      </ol>
    </section>
  );
}

function Card({
  title,
  picked,
  onPick,
  face,
  step,
  about,
  children,
}: {
  title: string;
  /** Its details are beside the conversation. */
  picked: boolean;
  onPick?(): void;
  face: ReactNode;
  step: RunStep;
  about: string;
  children: ReactNode;
}) {
  return (
    <li className="run-step">
      <Arrow />
      <div
        className="run-card"
        role="group"
        aria-label={title}
        aria-current={step.current ? "step" : undefined}
        data-state={step.state}
      >
        <header>
          {face}
          <strong>
            {onPick ? (
              <button type="button" aria-pressed={picked} onClick={onPick}>
                {title}
              </button>
            ) : (
              title
            )}
          </strong>
          {STATES[step.state] !== undefined && <span className="run-state">{STATES[step.state]}</span>}
        </header>
        {about !== "" && <span className="run-about">{about}</span>}
        {children}
      </div>
    </li>
  );
}

/** From the step before. */
function Arrow() {
  return (
    <svg className="run-arrow" viewBox="0 0 34 12" aria-hidden="true">
      <path d="M0 6h33M26 1l7 5-7 5" />
    </svg>
  );
}
