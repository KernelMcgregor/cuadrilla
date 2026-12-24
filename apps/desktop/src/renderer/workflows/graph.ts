// A workflow's steps as the canvas draws them, and the canvas's edits as plain data to plain
// data (yamlDoc.ts writes them back into the file). Steps run in the file's order, so the edges
// from one step to the next follow from it; the edges drawn by hand are a loop's `back_to` (to
// the step itself or an earlier one) and a branch's cases (to a later step or the end). Any
// other wiring is refused. The format: docs/workflows.md, "Workflows with steps".

import type { Path } from "./schema";

export type StepKind = "agent" | "gate" | "parallel" | "branch";
export type Data = Record<string, unknown>;
export type Step = Data & { id: string };

export type NodeKind = "start" | "team" | StepKind | "end" | "sub" | "inner";

export interface GraphNode {
  /** `start`, `team`, `end`, `step:<id>`, `sub:<id>:<n>` or `inner:<id>:<n>`. */
  id: string;
  kind: NodeKind;
  label: string;
  detail: string;
  /** Where the inspector edits it in the file's data; null for nothing to edit. */
  path: Path | null;
  x: number;
  y: number;
}

export type EdgeKind = "next" | "loop" | "case" | "otherwise" | "child";

export interface GraphEdge {
  id: string;
  kind: EdgeKind;
  source: string;
  target: string;
  label?: string;
  /** Whether deleting it changes the file (a loop, a case, a branch's `otherwise`). */
  deletable: boolean;
}

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

const isObject = (value: unknown): value is Data =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const END = "end";
const GAP_X = 220;
const GAP_Y = 130;
const CHILD_X = 185;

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

/** One condition in a few words: `checks pass`, `approve: approved`. */
export function conditionText(condition: unknown): string {
  if (condition === "checks_pass") return "checks pass";
  if (condition === "no_new_dependencies") return "no new dependencies";
  if (isObject(condition)) {
    if (typeof condition.command === "string") return `${condition.command} passes`;
    if (typeof condition.max_changed_lines === "number")
      return `at most ${condition.max_changed_lines} lines`;
    if (Array.isArray(condition.allowed_paths)) return "only allowed paths";
    if (typeof condition.step === "string") return `${condition.step}: ${String(condition.result)}`;
  }
  return String(condition);
}

export const conditionsText = (conditions: unknown) =>
  (Array.isArray(conditions) ? conditions : [conditions]).map(conditionText).join(", ");

function agentDetail(step: Data): string {
  const agent = isObject(step.agent) ? step.agent : {};
  const bits = [
    agent.model,
    step.output,
    agent.read_only === true ? "read-only" : undefined,
  ].filter((bit): bit is string => typeof bit === "string");
  if (bits.length === 0 && typeof agent.instructions === "string") {
    bits.push(
      agent.instructions.length > 40 ? `${agent.instructions.slice(0, 40)}…` : agent.instructions,
    );
  }
  return bits.join(" · ");
}

function agentLabel(step: Step): string {
  const agent = isObject(step.agent) ? step.agent : {};
  return typeof agent.role === "string" ? agent.role : step.id;
}

function describe(step: Step): { label: string; detail: string } {
  switch (stepKind(step)) {
    case "agent":
      return { label: agentLabel(step), detail: agentDetail(step) };
    case "gate": {
      const gate = isObject(step.gate) ? step.gate : {};
      const ask = typeof gate.ask === "string" ? gate.ask : "You approve";
      return {
        label: ask,
        detail: typeof gate.show === "string" ? `shows ${gate.show}` : "waits for you",
      };
    }
    case "parallel": {
      const parallel = isObject(step.parallel) ? step.parallel : {};
      const count = Array.isArray(parallel.steps) ? parallel.steps.length : 0;
      const wait = parallel.wait === "first" ? "the first that passes" : "all";
      return { label: step.id, detail: `${count} side by side · waits for ${wait}` };
    }
    case "branch":
      return { label: step.id, detail: "picks the next step" };
    default:
      return { label: step.id, detail: "unknown kind of step" };
  }
}

function endDescription(data: Data): { label: string; detail: string } {
  const end = isObject(data.end) ? data.end : {};
  const action = typeof end.action === "string" ? end.action : "none";
  const when = end.when === undefined ? "" : `if ${conditionsText(end.when)}`;
  const otherwise = end.otherwise === "ask" && when ? ", else asks you" : "";
  return { label: ACTIONS[action] ?? action, detail: `${when}${otherwise}` };
}

// ---- The graph ----

export function toGraph(data: Data): Graph {
  const steps = stepsOf(data);
  const nodes: GraphNode[] = [
    { id: "start", kind: "start", label: "New chat", detail: "", path: null, x: 0, y: 0 },
  ];
  const edges: GraphEdge[] = [];
  const next = (from: string, to: string) =>
    edges.push({ id: `next:${from}`, kind: "next", source: from, target: to, deletable: false });

  if (steps.length === 0) {
    nodes.push({
      id: "team",
      kind: "team",
      label: "One team",
      detail: "the lead and its team, no steps",
      path: null,
      x: GAP_X,
      y: 0,
    });
    nodes.push({
      id: "end",
      kind: "end",
      label: "Finish",
      detail: "as `finish` says",
      path: null,
      x: 2 * GAP_X,
      y: 0,
    });
    next("start", "team");
    next("team", "end");
    return { nodes, edges };
  }

  const all = Array.isArray(data.steps) ? data.steps : [];
  steps.forEach((step, index) => {
    const x = (index + 1) * GAP_X;
    const id = nodeOf(step.id);
    const kind = stepKind(step) ?? "agent";
    nodes.push({ id, kind, ...describe(step), path: ["steps", all.indexOf(step)], x, y: 0 });
    const following = index + 1 < steps.length ? nodeOf(steps[index + 1].id) : "end";
    next(index === 0 ? "start" : nodeOf(steps[index - 1].id), id);

    const children = childrenOf(step, all.indexOf(step));
    children.forEach((child, n) => {
      const childX = x + (n - (children.length - 1) / 2) * CHILD_X;
      nodes.push({ ...child, x: childX, y: GAP_Y });
      edges.push({
        id: `child:${child.id}`,
        kind: "child",
        source: id,
        target: child.id,
        deletable: false,
      });
    });

    const loop = isObject(step.loop) ? step.loop : null;
    if (loop) {
      const back = typeof loop.back_to === "string" ? loop.back_to : step.id;
      const rounds =
        typeof loop.max_rounds === "number" ? `, at most ${loop.max_rounds} rounds` : "";
      edges.push({
        id: `loop:${step.id}`,
        kind: "loop",
        source: id,
        target: nodeOf(back),
        label: `until ${conditionsText(loop.until)}${rounds}`,
        deletable: true,
      });
    }

    if (kind === "branch") {
      const branch = isObject(step.branch) ? step.branch : {};
      const cases = Array.isArray(branch.cases) ? branch.cases : [];
      cases.forEach((each, n) => {
        if (!isObject(each) || typeof each.go_to !== "string") return;
        edges.push({
          id: `case:${step.id}:${n}`,
          kind: "case",
          source: id,
          target: nodeOf(each.go_to),
          label: `if ${conditionsText(each.when)}`,
          deletable: cases.length > 1,
        });
      });
      const otherwise = typeof branch.otherwise === "string" ? nodeOf(branch.otherwise) : following;
      edges.push({
        id: `otherwise:${step.id}`,
        kind: "otherwise",
        source: id,
        target: otherwise,
        label: "otherwise",
        deletable: typeof branch.otherwise === "string",
      });
    }
  });
  const last = nodeOf(steps[steps.length - 1].id);
  // A branch's `otherwise` edge already goes on; any other last step goes to the end.
  if (stepKind(steps[steps.length - 1]) !== "branch") next(last, "end");
  nodes.push({
    id: "end",
    kind: "end",
    ...endDescription(data),
    path: ["end"],
    x: (steps.length + 1) * GAP_X,
    y: 0,
  });
  // A branch in the middle hands over through its `otherwise` edge, not a plain one.
  const branching = new Set(
    steps.filter((step) => stepKind(step) === "branch").map((step) => nodeOf(step.id)),
  );
  return {
    nodes,
    edges: edges.filter((edge) => !(edge.kind === "next" && branching.has(edge.source))),
  };
}

function childrenOf(step: Step, index: number): Omit<GraphNode, "x" | "y">[] {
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
        detail: `${agentLabel(step)} decides`,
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
      label:
        typeof (each.agent as Data | undefined)?.role === "string"
          ? String((each.agent as Data).role)
          : String(each.id),
      detail: agentDetail(each),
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
const DEFAULT_CASE = "checks_pass";

/** The data with the connection drawn; the data unchanged when it is refused. */
export function connect(data: Data, source: string, target: string): Data {
  const wiring = canConnect(data, source, target);
  if (wiring === null || wiring.refused !== null) return data;
  const from = stepOf(source) as string;
  const to = stepOf(target) as string;
  return updateStep(data, from, (step) => {
    if (wiring.kind === "loop") {
      const current: Data = isObject(step.loop) ? step.loop : DEFAULT_LOOP;
      const { back_to: _old, ...loop } = current;
      return { ...step, loop: to === from ? loop : { back_to: to, ...loop } };
    }
    const branch = isObject(step.branch) ? step.branch : {};
    const cases = Array.isArray(branch.cases) ? branch.cases : [];
    return { ...step, branch: { ...branch, cases: [...cases, { when: DEFAULT_CASE, go_to: to }] } };
  });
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

export type Block = StepKind | "sub_agents" | "loop" | "end";

function idsOf(data: Data): Set<string> {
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
      return { id, branch: { cases: [{ when: DEFAULT_CASE, go_to: END }] } };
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
  const next: Data = { ...data, steps };
  if (!isObject(next.end)) next.end = { action: "pull_request" };
  return { data: next, id: step.id };
}

/** What a palette block does to the selected step, if anything: null when it cannot. */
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

export function addEnd(data: Data): Data {
  return isObject(data.end) ? data : { ...data, end: { action: "pull_request" } };
}

/** The data without the step, and without the loops and cases that lead to it. The last step
 * stays: a workflow with steps has at least one. */
export function removeStep(data: Data, id: string): Data {
  const steps = stepsOf(data);
  if (steps.length <= 1 || !steps.some((step) => step.id === id)) return data;
  const kept = (data.steps as unknown[]).filter((step) => !(isObject(step) && step.id === id));
  return {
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
          branch.cases = cases.length > 0 ? cases : [{ when: DEFAULT_CASE, go_to: END }];
        }
        if (branch.otherwise === id) delete branch.otherwise;
        next = { ...next, branch };
      }
      return next;
    }),
  };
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
      return node.path ? "end" : null;
    default:
      return null;
  }
}
