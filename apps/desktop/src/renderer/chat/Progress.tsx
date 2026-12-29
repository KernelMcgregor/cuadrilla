// The panel beside the conversation while the chat's agents work: the chat's workflow with its
// steps and the current one marked (when it runs one with steps), then a card per agent with its
// model, a progress bar, what it does and its checklist (`checklists.py` in services/agentd). A
// finished agent's card is only its head. Picking an agent shows its own conversation, and this
// panel then holds that agent alone (AgentPanel). A checklist step that gets done is also read out.

import { useContext, useState, type ReactNode } from "react";

import { Announce } from "../design/Announce";
import type { Tone } from "../design/Badge";
import { Counts } from "../design/Counts";
import { Icon } from "../design/Icon";
import { took, type WorkflowRun } from "../workflows/runs";
import type { Checks } from "./checks";
import { CheckList } from "./CheckList";
import { Face, the, type Who } from "./Lines";
import { ShortenContext } from "./paths";
import {
  base,
  doingText,
  FINISHED,
  PICKING,
  type Checklist,
  type ChatSummary,
  type Doing,
  type EditFile,
  type Step,
} from "./record";
import { clock, spoken } from "./words";
import { shortBranch } from "../source/shortBranch";

export const TONES: Record<string, Tone> = { running: "working", waiting: "waiting", failed: "failed" };

/** An agent as the panel shows it. */
export interface Worker {
  id: string;
  status: string;
  /** What it runs on, in words. */
  runsOn: string;
  checklist: Checklist | null;
  doing: Doing | null;
  /** The agents it waits for. */
  waits: readonly string[];
  /** When it was first and last heard of. */
  since: string | null;
  last: string | null;
}

export interface Changed {
  files: number;
  added: number;
  removed: number;
}

/** A repository the chat changed, in a folder of several. */
export interface RepoCard {
  name: string;
  branch: string;
  added: number;
  removed: number;
  /** How it stands: who is editing it, what its tests say, or that it is merged. */
  standing: { text: string; tone: "good" | "bad" | "busy" } | null;
}

export function Progress({
  chat,
  workers: everyone,
  who,
  run,
  checks = null,
  repos = [],
  changed,
  onShow,
}: {
  chat: ChatSummary;
  workers: readonly Worker[];
  who: Who;
  /** The chat's workflow run with steps; null: it runs none. */
  run: WorkflowRun | null;
  /** The latest checks of its work; null: none ran. */
  checks?: Checks | null;
  repos?: readonly RepoCard[];
  /** What the chat changed so far; null while nothing, or not known. */
  changed: Changed | null;
  /** Shows the agent's own conversation. */
  onShow(id: string): void;
}) {
  const workflow = run?.workflow ?? chat.workflow;
  const stepped = run !== null && run.steps.length > 0;
  // Beside the repositories, a lead that only waits for its workers says nothing they don't.
  const workers =
    repos.length === 0
      ? everyone
      : everyone.filter((each) => each.id !== chat.id || each.waits.length === 0);
  return (
    <aside className="progress" aria-label="Progress">
      <header>
        <h3>Progress</h3>
        <span>
          {repos.length > 0 && `${repos.length} ${repos.length === 1 ? "repo" : "repos"} · `}
          {everyone.length} {everyone.length === 1 ? "agent" : "agents"}
        </span>
      </header>
      <div className="progress-body">
        {stepped && <Stepper run={run} />}
        {/* The steps name the workflow, and each repository has its own counts. */}
        {!(stepped && repos.length > 0) && (
          <p className="workflow">
            Workflow <strong>{workflow === null ? PICKING : spoken(workflow)}</strong>
            {run && ` · ${took(run.created_at, run.ended_at)}`}
            {run?.status === "stopped" && " · stopped"}
            {changed !== null && (
              <>
                {` · ${changed.files} ${changed.files === 1 ? "file" : "files"} `}
                <Counts added={changed.added} removed={changed.removed} />
              </>
            )}
          </p>
        )}
        {repos.length > 0 && <Repos repos={repos} />}
        {checks !== null && <CheckList checks={checks} />}
        {workers.length === 0 ? (
          <p className="placeholder">No agents yet.</p>
        ) : (
          <ul className="cards">
            {workers.map((worker) => (
              <Card
                key={worker.id}
                worker={worker}
                who={who}
                listed={!FINISHED.has(worker.status)}
                others={everyone}
                onShow={() => onShow(worker.id)}
              />
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}

function Repos({ repos }: { repos: readonly RepoCard[] }) {
  return (
    <section className="in-repos" aria-label="Repositories">
      <h4>Repositories</h4>
      <ul className="cards">
        {repos.map(({ name, branch, added, removed, standing }) => (
          <li key={name} className="card" aria-label={name}>
            <div className="card-head">
              <Icon name="folder" size="sm" />
              <strong className="name">{name}</strong>
              <code title={branch}>{shortBranch(branch)}</code>
            </div>
            <p className="standing">
              <Counts added={added} removed={removed} />
              {standing !== null && (
                <>
                  {" · "}
                  <span data-tone={standing.tone}>{standing.text}</span>
                </>
              )}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

const STATES: Record<string, string> = {
  running: "running",
  waiting: "waiting on you",
  done: "done",
  stopped: "stopped",
  pending: "to come",
};

const ENDS: Record<string, string> = { pull_request: "PR", merge: "Merge" };

/** The run's steps in a row, then what its end does. A gate shows only while it waits: once
 *  passed, it is part of the step before it. */
function Stepper({ run }: { run: WorkflowRun }) {
  const steps = run.steps.filter((step) => step.kind !== "gate" || step.current);
  const end = ENDS[run.end ?? ""];
  const all = [
    ...steps.map((step) => ({ ...step, name: spoken(step.id) })),
    ...(end ? [{ id: "end", name: end, state: run.status === "done" ? "done" : "pending", current: false }] : []),
  ];
  return (
    <ol className="stepper" aria-label={`Steps of ${spoken(run.workflow)}`}>
      {all.map(({ id, name, state, current }) => (
        <li key={id} data-state={state} aria-current={current ? "step" : undefined}>
          <span className="mark">{state === "done" && <Icon name="check" size="sm" />}</span>
          <span className="name">{name}</span>
          <span className="ui-unseen">: {STATES[state] ?? state}</span>
        </li>
      ))}
    </ol>
  );
}

/** What the agent does, or how it ended and when. */
function standing({ status, doing, waits, last }: Worker, who: Who): string {
  if (waits.length > 0) return `Waiting for ${waits.map(who.name).join(" and ")}`;
  // A step is said as the agent wrote it: it may start with a name.
  if (doing !== null) return doing.verb === null && doing.what ? doing.what : capital(doingText(doing));
  const at = last === null ? "" : ` · ${clock(last)}`;
  if (status === "waiting") return "Waiting on you";
  return FINISHED.has(status) ? `${capital(status)}${at}` : "Not started";
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Under the step in progress: where the agents it waits for are, or what it does. */
function under(worker: Worker, others: readonly Worker[], who: Who): string | undefined {
  if (worker.waits.length > 0) {
    return others
      .filter((each) => each.id !== worker.id)
      .map(({ id, status, doing }) =>
        doing?.step ? `${who.name(id)} on step ${doing.step.at}` : `${who.name(id)} ${status}`,
      )
      .join(" · ");
  }
  return worker.doing !== null && worker.doing.verb !== null ? doingText(worker.doing) : undefined;
}

function Card({
  worker,
  who,
  listed,
  others = [],
  since,
  onShow,
}: {
  worker: Worker;
  who: Who;
  /** Its checklist shows. */
  listed: boolean;
  others?: readonly Worker[];
  /** How long it has been at work, in words. */
  since?: string;
  onShow?(): void;
}) {
  const shorten = useContext(ShortenContext);
  const name = who.name(worker.id);
  const total = worker.checklist?.total ?? 0;
  const done = worker.checklist?.done ?? 0;
  return (
    <li className="card" aria-label={name} data-status={worker.status}>
      <div className="card-head">
        <Face who={who} id={worker.id} size="md" />
        {onShow ? (
          <button type="button" className="name" title={`Show ${name}'s conversation`} onClick={onShow}>
            {name}
          </button>
        ) : (
          <strong className="name">{name}</strong>
        )}
        <span className="model">{worker.runsOn}</span>
        {total > 0 && (
          <span className="count">
            {done}/{total}
          </span>
        )}
      </div>
      {total > 0 && (
        <progress value={done} max={total} aria-label={`${name}: ${done} of ${total} steps done`} />
      )}
      <p className="standing">
        {shorten(standing(worker, who))}
        {since && ` · ${since}`}
      </p>
      {listed && worker.checklist !== null && total > 0 && (
        <Steps steps={worker.checklist.steps} under={under(worker, others, who)} />
      )}
    </li>
  );
}

export function Steps({ steps, under }: { steps: Step[]; under?: string }) {
  const shorten = useContext(ShortenContext);
  const current = steps.findIndex((step) => step.state === "in_progress");
  return (
    <ol className="checklist">
      {steps.map((step, n) => (
        <li key={n} data-state={step.state}>
          <span className="mark">{step.state === "done" && <Icon name="check" size="sm" />}</span>
          <span className="text">
            {shorten(step.text)}
            {n === current && under && <span className="under">{shorten(under)}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** One agent, beside its own conversation: its card, the files it changed, those it may change,
 *  and who it talked with. */
export function AgentPanel({
  worker,
  lead,
  who,
  files,
  owned,
  talks,
  more,
}: {
  worker: Worker;
  /** The chat's lead. */
  lead: string;
  who: Who;
  files: readonly EditFile[];
  /** The paths it may edit, `!` before one it may not; null: any. */
  owned: readonly string[] | null;
  talks: readonly { with: string; count: number; only: boolean }[];
  /** The conversation has earlier entries that are not read: the counts are of the rest. */
  more: boolean;
}) {
  const shorten = useContext(ShortenContext);
  const name = who.name(worker.id);
  const may = owned?.filter((path) => !path.startsWith("!")) ?? [];
  const mayNot = owned?.filter((path) => path.startsWith("!")).map((path) => path.slice(1)) ?? [];
  const since =
    worker.status === "running" && worker.since !== null && !more ? took(worker.since, null) : "";
  return (
    <aside className="progress one" aria-label={`About ${name}`}>
      <header>
        <h3>{name}</h3>
        <span>{worker.id === lead ? "lead" : "worker"}</span>
      </header>
      <div className="progress-body">
        <ul className="cards">
          <Card worker={worker} who={who} listed since={since} />
        </ul>
        {files.length > 0 && (
          <Section title="Files it changed">
            <ul className="files">
              {files.map(({ path, added, removed }) => (
                <li key={path}>
                  <code title={shorten(path)}>{base(path)}</code>
                  {(added !== null || removed !== null) && (
                    <Counts added={added ?? 0} removed={removed ?? 0} />
                  )}
                </li>
              ))}
            </ul>
          </Section>
        )}
        {may.length > 0 && (
          <Section title="It owns">
            {may.map((path) => (
              <code key={path}>{path}</code>
            ))}
            {mayNot.map((path) => (
              <code key={path}>except {within(path, may)}</code>
            ))}
          </Section>
        )}
        {talks.length > 0 && (
          <Section title="Messages">
            <p>
              {/* The other workers first: the lead's are in the conversation, as its briefs. */}
              {[...talks]
                .sort((a, b) => Number(a.with === lead) - Number(b.with === lead))
                .map(
                  (each) =>
                    `${each.count}${more ? "+" : ""} ${each.only ? "from" : "with"} ${the(who.name(each.with))}`,
                )
                .join(" · ")}
            </p>
          </Section>
        )}
      </div>
    </aside>
  );
}

/** A path as said after the folder it is in: `generated/` of `packages/core/src/**`. */
function within(path: string, folders: readonly string[]): string {
  const folder = folders.map((each) => each.replace(/\*+$/, "")).find((each) => path.startsWith(each));
  const rest = folder === undefined ? path : path.slice(folder.length);
  return rest.replace(/\*+$/, "") || path;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h4>{title}</h4>
      {children}
    </section>
  );
}

/** Reads out the steps that got done with the latest change, in words; what was done before the
 *  chat showed is no news. */
export function StepsDone({ checklists, who }: { checklists: Checklist[]; who: Who }) {
  const shorten = useContext(ShortenContext);
  const [seen, setSeen] = useState(checklists);
  const [text, setText] = useState("");
  if (seen !== checklists) {
    setSeen(checklists);
    const news = ticks(seen, checklists, who);
    if (news !== "") setText(news);
  }
  return <Announce label="Steps done" text={shorten(text)} />;
}

function ticks(before: readonly Checklist[], now: readonly Checklist[], who: Who): string {
  return now
    .flatMap(({ agent_id, steps, done, total }) => {
      const old = before.find((each) => each.agent_id === agent_id);
      if (old === undefined) return [];
      const was = new Set(old.steps.filter((step) => step.state === "done").map((step) => step.text));
      const fresh = steps.filter((step) => step.state === "done" && !was.has(step.text));
      if (fresh.length === 0) return [];
      return [`${who.name(agent_id)}: ${fresh.map((step) => step.text).join(", ")}, ${done} of ${total} steps done`];
    })
    .join(". ");
}
