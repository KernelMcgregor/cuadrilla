// A workflow's steps as the canvas draws them (docs/design/13-workflow-editor.png), and the
// canvas's edits as plain data to plain data (yamlDoc.ts writes them back into the file). Steps run
// in the file's order, so the lines from one step to the next follow from it; a gate is a pill
// under the step it follows. The lines drawn by hand arc over the steps: a loop's `back_to` (to the
// step itself or an earlier one) and a branch's cases (to a later step or the end). Any other
// wiring is refused. The format: docs/workflows.md, "Workflows with steps".

import { titled } from "./library";
import type { Path } from "./schema";

export type StepKind = "agent" | "gate" | "parallel" | "branch";
export type Data = Record<string, unknown>;
export type Step = Data & { id: string };

/** `ask`: the end's other way out, where it waits on you. `note`: a line under the sub-agents. */
export type NodeKind = "start" | "team" | StepKind | "end" | "ask" | "sub" | "inner" | "note";

export interface GraphNode {
  /** `start`, `team`, `end`, `ask`, `step:<id>`, `sub:<id>:<n>`, `inner:<id>:<n>` or `note:<id>`. */
  id: string;
  kind: NodeKind;
  label: string;
  detail: string;
  /** Where the inspector edits it in the file's data; null for nothing to edit. */
  path: Path | null;
  /** The colour of an agent step's square (design/Avatar.tsx). */
  look?: number;
  x: number;
  y: number;
}

export type EdgeKind = "next" | "ask" | "loop" | "case" | "otherwise" | "child";

export interface GraphEdge {
  id: string;
  kind: EdgeKind;
  source: string;
  target: string;
  label?: string;
  /** The height a line over the steps runs at; none: it goes straight there. */
  over?: number;
  /** Whether deleting it changes the file (a loop, a case, a branch's `otherwise`). */
  deletable: boolean;
}

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export const isObject = (value: unknown): value is Data =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const END = "end";

/** The sizes of the design's nodes and the room between them. */
export const WIDTH: Record<NodeKind, number> = {
  start: 78,
  team: 160,
  agent: 160,
  gate: 160,
  parallel: 160,
  branch: 160,
  end: 180,
  ask: 180,
  sub: 130,
  inner: 130,
  note: 320,
};
const FIRST_X = 96;
const STEP_X = 188;
const CHILD_X = 140;
const CHILD_Y = 150;
const START_Y = 18;
const GATE_Y = 96;
const GATE_GAP = 37;
const NOTE_Y = 222;
/** The end: alone it is level with the steps; with Ask you, one is over the line and one under. */
const END_Y = 16;
const END_PAIR_Y = [-52, 88] as const;
/** The lowest line over the steps, over the end's cards too, and the room between two. */
const OVER_Y = -38;
const OVER_END_Y = -90;
const OVER_GAP = 26;

export function stepKind(step: unknown): StepKind | null {
  if (!isObject(step)) return null;
  for (const kind of ["agent", "gate", "parallel", "branch"] as const) {
    if (kind in step) return kind;
  }
  return null;
}

export function stepsOf(data: Data): Step[] {
  return Array.isArray(data.steps)
    ? (data.steps.filter((step) => isObject(step) && typeof step.id === "string") as Step[])
    : [];
}

export const nodeOf = (id: string) => (id === END ? "end" : `step:${id}`);
/** The step id a node stands for (`end` for the end); null for any other node. */
export const stepOf = (node: string) =>
  node === "end" ? END : node.startsWith("step:") ? node.slice(5) : null;

// ---- What the nodes and edges say ----

const ACTIONS: Record<string, string> = {
  merge: "Merge into base",
  pull_request: "Open a pull request",
  report: "Write a report",
  none: "Finish",
};

/** One condition in a few words: `checks pass`, `Approve says approved`. */
export function conditionText(condition: unknown): string {
  if (condition === "checks_pass") return "checks pass";
  if (condition === "no_new_dependencies") return "no new dependencies";
  if (isObject(condition)) {
    if (typeof condition.command === "string") return `${condition.command} passes`;
    if (typeof condition.max_changed_lines === "number")
      return `at most ${condition.max_changed_lines} lines`;
    if (Array.isArray(condition.allowed_paths)) return "only allowed paths";
    if (typeof condition.step === "string") return `${titled(condition.step)} says ${String(condition.result).replaceAll("_", " ")}`;
  }
  return String(condition);
}

export const conditionsText = (conditions: unknown) =>
  (Array.isArray(conditions) ? conditions : [conditions]).map(conditionText).join(", ");

/** An agent's model as people read it, "" when nothing in the file or its role's says; its role
 *  is null for an agent with none. */
export type ModelOf = (agent: Data, role: string | null) => string;

const roleOf = (agent: Data): string | null => (typeof agent.role === "string" ? agent.role : null);

function agentDetail(step: Data, modelOf: ModelOf): string {
  const agent = isObject(step.agent) ? step.agent : {};
  const does = isObject(agent.sub_agents)
    ? "splits the work, checks each slice"
    : agent.read_only === true
      ? "read-only"
      : typeof step.output === "string"
        ? step.output
        : "";
  return [modelOf(agent, roleOf(agent)), does].filter(Boolean).join(" · ");
}

/** An agent step by its role; the lead's by what the step is, as it may lead several. */
export function agentLabel(step: Data): string {
  const role = roleOf(isObject(step.agent) ? step.agent : {});
  return titled(role === null || role === "lead" ? String(step.id) : role);
}

/** What a gate asks of you: "Approve the spec?" as "You approve the spec". */
export function gateLabel(gate: Data): string {
  const ask = typeof gate.ask === "string" ? gate.ask.trim() : "";
  if (ask === "") return "You approve";
  const what = /^approve (.+?)\??$/i.exec(ask)?.[1];
  return what === undefined ? ask : `You approve ${what}`;
}

function describe(step: Step, modelOf: ModelOf): { label: string; detail: string } {
  switch (stepKind(step)) {
    case "agent":
      return { label: agentLabel(step), detail: agentDetail(step, modelOf) };
    case "gate":
      return { label: gateLabel(isObject(step.gate) ? step.gate : {}), detail: "" };
    case "parallel": {
      const parallel = isObject(step.parallel) ? step.parallel : {};
      const wait = parallel.wait === "first" ? "the first that passes" : "all of them";
      return { label: titled(step.id), detail: `side by side, waits for ${wait}` };
    }
    case "branch":
      return { label: titled(step.id), detail: "picks the next step" };
    default:
      return { label: titled(step.id), detail: "" };
  }
}

function endDescription(end: Data): { label: string; detail: string } {
  const action = typeof end.action === "string" ? end.action : "none";
  const label = ACTIONS[action] ?? titled(action);
  if (action === "merge") return { label, detail: "if the project allows it" };
  return { label, detail: end.when === undefined ? "" : `if ${conditionsText(end.when)}` };
}

/** When a loop goes back: a verdict of the step itself sends the work back. */
function loopLabel(step: Step, loop: Data): string {
  const until = isObject(loop.until) ? loop.until.step : undefined;
  const why = until === step.id ? "sends back" : `until ${conditionsText(loop.until)}`;
  if (typeof loop.max_rounds !== "number") return why;
  return `${why}, at most ${loop.max_rounds} ${loop.max_rounds === 1 ? "round" : "rounds"}`;
}

/** The colours of the agent steps' squares: the one that splits the work has the lead's, and
 *  every other role one of its own. */
const LOOKS = [3, 5, 1, 2, 4, 6];
export function stepLooks(steps: readonly { name: string; splits: boolean }[]): number[] {
  const own = new Map<string, number>();
  return steps.map(({ name, splits }) => {
    if (splits) return 0;
    if (!own.has(name)) own.set(name, LOOKS[own.size % LOOKS.length]);
    return own.get(name) as number;
  });
}

// ---- The graph ----

export function toGraph(data: Data, modelOf: ModelOf = () => ""): Graph {
  const steps = stepsOf(data);
  const nodes: GraphNode[] = [
    { id: "start", kind: "start", label: "New chat", detail: "", path: null, x: 0, y: START_Y },
  ];
  const edges: GraphEdge[] = [];
  const line = (kind: EdgeKind, from: string, to: string) =>
    edges.push({ id: `${kind}:${from}`, kind, source: from, target: to, deletable: false });

  if (steps.length === 0) {
    nodes.push(
      {
        id: "team",
        kind: "team",
        label: "One team",
        detail: "the lead and its team",
        path: null,
        x: FIRST_X,
        y: 0,
      },
      {
        id: "end",
        kind: "end",
        ...endDescription({ action: teamEnd(data) }),
        path: null,
        x: FIRST_X + STEP_X,
        y: END_Y,
      },
    );
    line("next", "start", "team");
    line("next", "team", "end");
    return { nodes, edges };
  }

  const all = data.steps as unknown[];
  const working = steps.filter((step) => stepKind(step) !== "gate");
  const agents = working.filter((step) => stepKind(step) === "agent");
  const looks = stepLooks(
    agents.map((step) => ({
      name: agentLabel(step),
      splits: isObject((step.agent as Data | null)?.sub_agents),
    })),
  );
  /** Where a line to the step goes: a gate's to what comes after it. */
  const anchor = (id: string): string => {
    const at = steps.findIndex((step) => step.id === id);
    if (at < 0) return "end";
    const next = steps.slice(at).find((step) => stepKind(step) !== "gate");
    return next ? nodeOf(next.id) : "end";
  };

  // The step before: where the next line starts, and what the gates hang under.
  let from: GraphNode = nodes[0];
  let under = GATE_Y;
  let x = FIRST_X - STEP_X;
  /** How far right the sub-agents so far reach. */
  let reach = -Infinity;
  const arcs: GraphEdge[] = [];

  for (const step of steps) {
    const index = all.indexOf(step);
    const kind = stepKind(step) ?? "agent";
    const id = nodeOf(step.id);
    const path: Path = ["steps", index];
    if (kind === "gate") {
      const middle = from.x + WIDTH[from.kind] / 2;
      nodes.push({ id, kind, ...describe(step, modelOf), path, x: middle - WIDTH.gate / 2, y: under });
      under += GATE_GAP;
      continue;
    }
    const children = childrenOf(step, index, modelOf);
    const spread = children.length === 0 ? 0 : (children.length - 1) * CHILD_X + WIDTH.sub;
    x += STEP_X;
    // Its sub-agents stay clear of those of a step before it.
    if (spread > 0) x = Math.max(x, reach + CHILD_X - WIDTH.sub + (spread - WIDTH[kind]) / 2);
    const look = kind === "agent" ? { look: looks[agents.indexOf(step)] } : {};
    const node: GraphNode = { id, kind, ...describe(step, modelOf), path, ...look, x, y: 0 };
    nodes.push(node);
    // A branch hands over through its cases and its `otherwise`.
    if (from.kind !== "branch") line("next", from.id, id);
    from = node;
    under = GATE_Y;

    const middle = x + WIDTH[kind] / 2;
    children.forEach((child, n) => {
      nodes.push({ ...child, x: middle - spread / 2 + n * CHILD_X, y: CHILD_Y });
      line("child", id, child.id);
      edges[edges.length - 1].id = `child:${child.id}`;
    });
    if (children.length > 0) {
      reach = middle + spread / 2;
      under = NOTE_Y;
      const note = noteOf(step);
      if (note !== "") {
        nodes.push({
          id: `note:${step.id}`,
          kind: "note",
          label: note,
          detail: "",
          path: null,
          x: middle - WIDTH.note / 2,
          y: NOTE_Y,
        });
        under += GATE_GAP;
      }
    }

    if (isObject(step.loop)) {
      const back = typeof step.loop.back_to === "string" ? step.loop.back_to : step.id;
      arcs.push({
        id: `loop:${step.id}`,
        kind: "loop",
        source: id,
        target: anchor(back),
        label: loopLabel(step, step.loop),
        deletable: true,
      });
    }
    if (kind === "branch") {
      const branch = isObject(step.branch) ? step.branch : {};
      const cases = Array.isArray(branch.cases) ? branch.cases : [];
      cases.forEach((each, n) => {
        if (!isObject(each) || typeof each.go_to !== "string") return;
        arcs.push({
          id: `case:${step.id}:${n}`,
          kind: "case",
          source: id,
          target: anchor(each.go_to),
          label: `if ${conditionsText(each.when)}`,
          deletable: cases.length > 1,
        });
      });
      const otherwise = typeof branch.otherwise === "string" ? branch.otherwise : null;
      const after = steps[steps.indexOf(step) + 1]?.id ?? END;
      const edge: GraphEdge = {
        id: `otherwise:${step.id}`,
        kind: "otherwise",
        source: id,
        target: anchor(otherwise ?? after),
        deletable: otherwise !== null,
      };
      // To the step right after it, it is the line that any step has.
      if (edge.target === anchor(after)) edges.push(edge);
      else arcs.push({ ...edge, label: "otherwise" });
    }
  }

  const end = isObject(data.end) ? data.end : {};
  const asks = end.otherwise === "ask";
  const last = x + STEP_X;
  nodes.push({
    id: "end",
    kind: "end",
    ...endDescription(end),
    path: ["end"],
    x: last,
    y: asks ? END_PAIR_Y[0] : END_Y,
  });
  if (from.kind !== "branch") line("next", from.id, "end");
  if (asks) {
    nodes.push({
      id: "ask",
      kind: "ask",
      label: "Ask you",
      detail: "Inbox and phone",
      path: ["end"],
      x: last,
      y: END_PAIR_Y[1],
    });
    line("ask", from.id, "ask");
  }
  return { nodes, edges: [...edges, ...raised(arcs, nodes)] };
}

/** The lines over the steps, each at a height of its own: the shortest lowest. */
function raised(arcs: GraphEdge[], nodes: readonly GraphNode[]): GraphEdge[] {
  const at = (id: string) => nodes.find((node) => node.id === id)?.x ?? 0;
  const span = (edge: GraphEdge) => Math.abs(at(edge.target) - at(edge.source));
  let next = OVER_Y;
  return [...arcs]
    .sort((one, other) => span(one) - span(other))
    .map((edge) => {
      const over = edge.target === "end" ? Math.min(next, OVER_END_Y) : next;
      next = over - OVER_GAP;
      return { ...edge, over };
    });
}

/** What a workflow without steps ends with, as its `finish` says. */
function teamEnd(data: Data): string {
  const finish = isObject(data.finish) ? data.finish : {};
  return finish.pr === true ? "pull_request" : "none";
}

/** The line under a step's sub-agents. */
function noteOf(step: Step): string {
  const agent = isObject(step.agent) ? step.agent : {};
  if (!isObject(agent.sub_agents)) return "";
  const most = agent.sub_agents.max_at_once;
  return typeof most === "number"
    ? `Sub-agents: up to ${most} at once, each on its own slice`
    : "Sub-agents, each on its own slice";
}

function childrenOf(step: Step, index: number, modelOf: ModelOf): Omit<GraphNode, "x" | "y">[] {
  if (stepKind(step) === "agent") {
    const agent = isObject(step.agent) ? step.agent : {};
    const sub = isObject(agent.sub_agents) ? agent.sub_agents : null;
    if (!sub) return [];
    const roles = sub.from !== "own" && Array.isArray(sub.roles) ? sub.roles.map(String) : [];
    const path = ["steps", index];
    const children = roles.map((role, n) => ({
      id: `sub:${step.id}:${n}`,
      kind: "sub" as const,
      label: role,
      detail: "saved role",
      path,
    }));
    if (sub.from !== "roles") {
      children.push({
        id: `sub:${step.id}:own`,
        kind: "sub",
        label: "+ its own",
        detail: `${agentLabel(step).toLowerCase()} decides`,
        path,
      });
    }
    return children;
  }
  if (stepKind(step) === "parallel") {
    const parallel = isObject(step.parallel) ? step.parallel : {};
    const inner = Array.isArray(parallel.steps) ? parallel.steps : [];
    return inner.filter(isObject).map((each, n) => ({
      id: `inner:${step.id}:${n}`,
      kind: "inner" as const,
      label: agentLabel(each),
      detail: agentDetail(each, modelOf),
      path: ["steps", index, "parallel", "steps", n],
    }));
  }
  return [];
}

// ---- Wiring: what a drawn edge means, and which are refused ----

export interface Wiring {
  kind: "loop" | "case";
  /** Why the connection is refused; null when it is allowed. */
  refused: string | null;
}

/** What a connection drawn from node `source` to node `target` would do. */
export function canConnect(data: Data, source: string, target: string): Wiring | null {
  const steps = stepsOf(data);
  const from = stepOf(source);
  const to = stepOf(target);
  if (from === null || from === END || to === null) return null;
  const fromIndex = steps.findIndex((step) => step.id === from);
  const toIndex = to === END ? steps.length : steps.findIndex((step) => step.id === to);
  if (fromIndex < 0 || toIndex < 0) return null;
  const kind = stepKind(steps[fromIndex]);
  if (kind === "branch") {
    return { kind: "case", refused: toIndex > fromIndex ? null : "a branch only goes forward" };
  }
  if (kind === "agent" || kind === "parallel") {
    if (to === END)
      return { kind: "loop", refused: "a loop goes back, to this step or an earlier one" };
    return {
      kind: "loop",
      refused:
        toIndex <= fromIndex ? null : "steps run in order; draw back to loop, or use a branch",
    };
  }
  return { kind: "loop", refused: "only an agent step, parallel steps or a branch can be wired" };
}

const DEFAULT_LOOP = { until: "checks_pass", max_rounds: 2 };
/** A new case's rule when no step before its branch gives results. A chat refuses a check or a
 *  command in a branch (steps.unsupported in agentd), so it is a rule on the diff. */
const DEFAULT_RULE = "no_new_dependencies";

/** What a new case of the branch `id` holds on, one a chat can run: the first result of the
 *  nearest step before it that gives results, else DEFAULT_RULE. */
export function defaultCase(data: Data, id: string): unknown {
  const steps = stepsOf(data);
  for (let n = steps.findIndex((step) => step.id === id) - 1; n >= 0; n -= 1) {
    const step = steps[n];
    const inner =
      isObject(step.parallel) && Array.isArray(step.parallel.steps) ? step.parallel.steps : [];
    for (const each of [...inner].reverse()) {
      const result = firstResult(each);
      if (result !== null) return result;
    }
    const result = firstResult(step);
    if (result !== null) return result;
  }
  return DEFAULT_RULE;
}

function firstResult(step: unknown): Data | null {
  if (!isObject(step) || typeof step.id !== "string" || !Array.isArray(step.results)) return null;
  const result = step.results.find((each) => typeof each === "string");
  return result === undefined ? null : { step: step.id, result };
}

/** The data for a new case on `condition`: a rule is checked in the chat's one worktree, so a
 *  workflow that says nothing of its worktrees gets `shared`. */
function withCase(data: Data, condition: unknown): Data {
  const team = isObject(data.team) ? data.team : {};
  if (isObject(condition) || "worktrees" in team) return data;
  return { ...data, team: { ...team, worktrees: "shared" } };
}

/** The data with the connection drawn; the data unchanged when it is refused. */
export function connect(data: Data, source: string, target: string): Data {
  const wiring = canConnect(data, source, target);
  if (wiring === null || wiring.refused !== null) return data;
  const from = stepOf(source) as string;
  const to = stepOf(target) as string;
  const when = wiring.kind === "case" ? defaultCase(data, from) : null;
  const drawn = updateStep(data, from, (step) => {
    if (wiring.kind === "loop") {
      const current: Data = isObject(step.loop) ? step.loop : DEFAULT_LOOP;
      const { back_to: _old, ...loop } = current;
      return { ...step, loop: to === from ? loop : { back_to: to, ...loop } };
    }
    const branch = isObject(step.branch) ? step.branch : {};
    const cases = Array.isArray(branch.cases) ? branch.cases : [];
    return { ...step, branch: { ...branch, cases: [...cases, { when, go_to: to }] } };
  });
  return wiring.kind === "case" ? withCase(drawn, when) : drawn;
}

/** The data without what a deletable edge stands for. */
export function disconnect(data: Data, edgeId: string): Data {
  const [kind, id, n] = edgeId.split(":");
  if (kind === "loop") {
    return updateStep(data, id, ({ loop: _loop, ...step }) => step as Step);
  }
  if (kind === "case" || kind === "otherwise") {
    return updateStep(data, id, (step) => {
      const branch = isObject(step.branch) ? { ...step.branch } : {};
      if (kind === "otherwise") delete branch.otherwise;
      else if (Array.isArray(branch.cases) && branch.cases.length > 1) {
        branch.cases = branch.cases.filter((_case, index) => index !== Number(n));
      }
      return { ...step, branch };
    });
  }
  return data;
}

// ---- Edits from the palette and the inspector ----

export function idsOf(data: Data): Set<string> {
  const ids = new Set<string>();
  for (const step of stepsOf(data)) {
    ids.add(step.id);
    const inner =
      isObject(step.parallel) && Array.isArray(step.parallel.steps) ? step.parallel.steps : [];
    for (const each of inner) if (isObject(each) && typeof each.id === "string") ids.add(each.id);
  }
  return ids;
}

export function freshId(data: Data, base: string): string {
  const ids = idsOf(data);
  if (!ids.has(base)) return base;
  let n = 2;
  while (ids.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

const INSTRUCTIONS = "What this agent does.";

function template(data: Data, kind: StepKind): Step {
  const id = freshId(data, kind);
  switch (kind) {
    case "agent":
      return { id, agent: { instructions: INSTRUCTIONS } };
    case "gate":
      return { id, gate: { ask: "Go on?" } };
    case "parallel": {
      const a = freshId(data, `${id}-a`);
      const b = freshId({ steps: [{ id: a }, ...stepsOf(data)] }, `${id}-b`);
      return {
        id,
        parallel: {
          steps: [
            { id: a, agent: { instructions: INSTRUCTIONS } },
            { id: b, agent: { instructions: INSTRUCTIONS } },
          ],
        },
      };
    }
    case "branch":
      return { id, branch: { cases: [] } }; // addStep gives it its case, which needs its place
  }
}

/** The data with a new step after `after` (or last), and the new step's id. A workflow without
 * steps gets its first one and an end. */
export function addStep(
  data: Data,
  kind: StepKind,
  after?: string | null,
): { data: Data; id: string } {
  const step = template(data, kind);
  const steps = Array.isArray(data.steps) ? [...data.steps] : [];
  const at = after ? steps.findIndex((each) => isObject(each) && each.id === after) : -1;
  steps.splice(at < 0 ? steps.length : at + 1, 0, step);
  let next: Data = { ...data, steps };
  if (!isObject(next.end)) next.end = { action: "pull_request" };
  if (kind === "branch") {
    const when = defaultCase(next, step.id);
    const cased = updateStep(next, step.id, (each) => ({
      ...each,
      branch: { cases: [{ when, go_to: END }] },
    }));
    next = withCase(cased, when);
  }
  return { data: next, id: step.id };
}

/** Sub-agents or a loop added to a step; null when it has them, or can't. */
export function addTo(data: Data, block: "sub_agents" | "loop", id: string): Data | null {
  const step = stepsOf(data).find((each) => each.id === id);
  const kind = stepKind(step);
  if (!step) return null;
  if (block === "sub_agents") {
    if (kind !== "agent" || !isObject(step.agent) || isObject(step.agent.sub_agents)) return null;
    return updateStep(data, id, (each) => ({
      ...each,
      agent: { ...(each.agent as Data), sub_agents: { from: "own" } },
    }));
  }
  if ((kind !== "agent" && kind !== "parallel") || isObject(step.loop)) return null;
  return updateStep(data, id, (each) => ({ ...each, loop: { ...DEFAULT_LOOP } }));
}

/** The step a palette block goes to: the picked one, else the last that can have it. */
export function takes(data: Data, block: "sub_agents" | "loop", picked: string | null): string | null {
  const kinds: (StepKind | null)[] = block === "loop" ? ["agent", "parallel"] : ["agent"];
  const able = stepsOf(data).filter((step) => kinds.includes(stepKind(step)));
  return (able.find((step) => step.id === picked) ?? able.at(-1))?.id ?? null;
}

/** The data without a step's sub-agents. */
export function withoutSubAgents(data: Data, id: string): Data {
  return updateStep(data, id, (step) => {
    const { sub_agents: _gone, ...agent } = isObject(step.agent) ? step.agent : {};
    return { ...step, agent };
  });
}

/** The data without the step, and without the loops and cases that lead to it. The last step
 * stays: a workflow with steps has at least one. */
export function removeStep(data: Data, id: string): Data {
  const steps = stepsOf(data);
  if (steps.length <= 1 || !steps.some((step) => step.id === id)) return data;
  const kept = (data.steps as unknown[]).filter((step) => !(isObject(step) && step.id === id));
  let emptied: unknown = null; // the case of a branch the removal left with none
  const removed: Data = {
    ...data,
    steps: kept.map((step) => {
      if (!isObject(step)) return step;
      let next: Data = step;
      if (isObject(next.loop) && next.loop.back_to === id) {
        const { loop: _loop, ...rest } = next;
        next = rest;
      }
      if (isObject(next.branch)) {
        const branch = { ...next.branch };
        if (Array.isArray(branch.cases)) {
          const cases = branch.cases.filter((each) => !(isObject(each) && each.go_to === id));
          if (cases.length === 0) emptied = defaultCase({ steps: kept }, String(next.id));
          branch.cases = cases.length > 0 ? cases : [{ when: emptied, go_to: END }];
        }
        if (branch.otherwise === id) delete branch.otherwise;
        next = { ...next, branch };
      }
      return next;
    }),
  };
  return emptied === null ? removed : withCase(removed, emptied);
}

/** The data with the step moved one place earlier (-1) or later (1). */
export function moveStep(data: Data, id: string, by: -1 | 1): Data {
  if (!Array.isArray(data.steps)) return data;
  const steps = [...data.steps];
  const at = steps.findIndex((step) => isObject(step) && step.id === id);
  const to = at + by;
  if (at < 0 || to < 0 || to >= steps.length) return data;
  [steps[at], steps[to]] = [steps[to], steps[at]];
  return { ...data, steps };
}

/** The data with a step's id changed, and every reference to it. */
export function renameStep(data: Data, from: string, to: string): Data {
  if (from === to) return data;
  // `ids`: whether the keys that name a step (`back_to`, a branch's `otherwise`) are read as
  // references; in the end, `otherwise: ask` names no step, and only conditions refer to one.
  const walk = (value: unknown, ids: boolean, key?: string): unknown => {
    if (Array.isArray(value)) return value.map((each) => walk(each, ids));
    if (isObject(value)) {
      const copy: Data = {};
      for (const [name, child] of Object.entries(value)) {
        copy[name] =
          name === "step" && "result" in value && child === from ? to : walk(child, ids, name);
      }
      return copy;
    }
    const reference = key === "id" || key === "back_to" || key === "go_to" || key === "otherwise";
    return ids && reference && value === from ? to : value;
  };
  const next: Data = { ...data, steps: walk(data.steps, true) };
  if (data.end !== undefined) next.end = walk(data.end, false);
  return next;
}

function updateStep(data: Data, id: string, change: (step: Step) => Step): Data {
  if (!Array.isArray(data.steps)) return data;
  return {
    ...data,
    steps: data.steps.map((step) =>
      isObject(step) && step.id === id ? change(step as Step) : step,
    ),
  };
}

/** A copy of `value` with `next` at `path`, arrays kept as arrays; `undefined` removes a key. */
export function putIn(value: unknown, path: Path, next: unknown): unknown {
  if (path.length === 0) return next;
  const [key, ...rest] = path;
  if (Array.isArray(value) && typeof key === "number") {
    const copy = [...value];
    copy[key] = putIn(copy[key], rest, next);
    return copy;
  }
  const base: Data = isObject(value) ? { ...value } : {};
  const child = putIn(base[key as string], rest, next);
  if (child === undefined) delete base[key as string];
  else base[key as string] = child;
  return base;
}

/** The schema definition the inspector edits a node with. */
export function definitionOf(node: GraphNode): string | null {
  switch (node.kind) {
    case "agent":
    case "sub":
    case "inner":
      return "agent_step";
    case "gate":
      return "gate_step";
    case "parallel":
      return "parallel_step";
    case "branch":
      return "branch_step";
    case "end":
    case "ask":
      return node.path ? "end" : null;
    default:
      return null;
  }
}
