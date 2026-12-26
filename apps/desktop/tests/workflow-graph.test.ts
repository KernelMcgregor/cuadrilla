import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  addStep,
  addTo,
  canConnect,
  connect,
  disconnect,
  moveStep,
  putIn,
  removeStep,
  renameStep,
  takes,
  toGraph,
  withoutSubAgents,
  type Data,
} from "../src/renderer/workflows/graph";
import { parse, patch } from "../src/renderer/workflows/yamlDoc";

// docs/workflows.md's example, with comments the canvas must not lose.
const SPEC_BUILD_APPROVE = `# A spec you approve, then a builder and an approver.
name: spec-build-approve
description: >-
  A spec you approve, a builder with sub-agents, and a separate approver that merges or asks you.
steps:
  # The spec comes first.
  - id: spec
    agent: {role: spec-writer}
    output: spec.md
  - id: approve-spec
    gate: {show: spec.md, ask: Approve the spec?}
  - id: build
    agent:
      role: builder # does the work
      sub_agents: {from: roles_and_own, roles: [frontend, backend, tests], max_at_once: 4}
  - id: approve
    agent: {role: approver, read_only: true}
    results: [approved, changes_needed]
    loop: {back_to: build, until: {step: approve, result: approved}, max_rounds: 2}
end:
  action: merge
  when: [checks_pass, {max_changed_lines: 400}, no_new_dependencies]
  otherwise: ask # the human escape hatch
`;

const data = () => parse(SPEC_BUILD_APPROVE).data as Data;

/** An edit made on the canvas, written into the file and read back. */
function roundTrip(text: string, edit: (data: Data) => Data) {
  const before = parse(text).data as Data;
  const after = edit(before);
  const written = patch(text, after);
  return { after, written, read: parse(written).data };
}

describe("yamlDoc", () => {
  it("reads a mapping, and says why text is not one", () => {
    expect(parse("name: fast\n").data).toEqual({ name: "fast" });
    expect(parse("").data).toEqual({});
    expect(parse("- a\n").error).toMatch(/mapping/);
    expect(parse("roles: [[\n").error).toMatch(/not valid YAML \(line \d\)/);
  });

  it("writes an unchanged workflow back as it was, byte for byte", () => {
    expect(patch(SPEC_BUILD_APPROVE, data())).toBe(SPEC_BUILD_APPROVE);
  });

  it("changes one value and keeps every comment and the flow style", () => {
    const { written } = roundTrip(
      SPEC_BUILD_APPROVE,
      (d) => putIn(d, ["steps", 2, "agent", "sub_agents", "max_at_once"], 6) as Data,
    );
    expect(written).toBe(SPEC_BUILD_APPROVE.replace("max_at_once: 4", "max_at_once: 6"));
  });

  it("adds and removes keys inside flow mappings in flow style", () => {
    const { written } = roundTrip(SPEC_BUILD_APPROVE, (d) => {
      const added = putIn(d, ["steps", 0, "agent", "model"], "opus") as Data;
      return putIn(added, ["steps", 3, "agent", "read_only"], undefined) as Data;
    });
    expect(written).toContain("agent: {role: spec-writer, model: opus}");
    expect(written).toContain("agent: {role: approver}");
    expect(written).toContain("# The spec comes first.");
  });

  it("leaves every built-in workflow as written, but for the line an edit changes", () => {
    const folder = resolve(__dirname, "../../../services/agentd/src/agentd/workflows");
    for (const file of readdirSync(folder).filter((name) => name.endsWith(".yaml"))) {
      const text = readFileSync(resolve(folder, file), "utf-8");
      const read = parse(text).data as Data;
      expect(patch(text, read)).toBe(text);
      const edited = patch(text, { ...read, name: "renamed" });
      expect(edited).toBe(text.replace(/^name: .*$/m, "name: renamed"));
    }
  });

  it("writes a new workflow from nothing", () => {
    const written = patch("", { name: "fast", description: "Few agents." });
    expect(written).toBe("name: fast\ndescription: Few agents.\n");
  });

  it("writes text that does not parse anew", () => {
    expect(parse(patch("roles: [[\n", { name: "fast" })).data).toEqual({ name: "fast" });
  });
});

describe("toGraph", () => {
  const at = (graph: ReturnType<typeof toGraph>, id: string) =>
    graph.nodes.find((node) => node.id === id)!;

  it("draws the steps in order from New chat to the end's two ways out, gates under them", () => {
    const graph = toGraph(data());
    const main = graph.nodes.filter((node) => node.y === 0).map((node) => node.id);
    expect(main).toEqual(["step:spec", "step:build", "step:approve"]);
    const next = graph.edges
      .filter((edge) => edge.kind === "next" || edge.kind === "ask")
      .map((e) => `${e.source}>${e.target}`);
    expect(next).toEqual([
      "start>step:spec",
      "step:spec>step:build",
      "step:build>step:approve",
      "step:approve>end",
      "step:approve>ask",
    ]);
    // The gate hangs under the step it follows.
    const [spec, gate] = [at(graph, "step:spec"), at(graph, "step:approve-spec")];
    expect(gate.x).toBe(spec.x);
    expect(gate.y).toBeGreaterThan(spec.y);
    expect(graph.edges.every((edge) => edge.kind !== "next" || !edge.deletable)).toBe(true);
  });

  it("labels the nodes as the design does", () => {
    const graph = toGraph(data(), (agent) => (agent.role === "builder" ? "Opus 5.5" : ""));
    expect(at(graph, "step:spec")).toMatchObject({ label: "Spec writer", detail: "spec.md" });
    expect(at(graph, "step:approve-spec")).toMatchObject({
      kind: "gate",
      label: "You approve the spec",
    });
    expect(at(graph, "step:build")).toMatchObject({
      label: "Builder",
      detail: "Opus 5.5 · splits the work, checks each slice",
      look: 0,
    });
    expect(at(graph, "step:approve")).toMatchObject({ label: "Approver", detail: "read-only" });
    expect(at(graph, "end")).toMatchObject({
      label: "Merge into base",
      detail: "if the project allows it",
    });
    expect(at(graph, "ask")).toMatchObject({ label: "Ask you", path: ["end"] });
    expect(at(graph, "note:build").label).toBe(
      "Sub-agents: up to 4 at once, each on its own slice",
    );
  });

  it("names the lead's steps by what they are, and a gate by its own question", () => {
    const graph = toGraph({
      steps: [
        { id: "plan-it", agent: { role: "lead" } },
        { id: "ok", gate: { ask: "Ship it today?" } },
      ],
      end: { action: "pull_request", when: [{ step: "plan-it", result: "all_good" }] },
    });
    expect(at(graph, "step:plan-it").label).toBe("Plan it");
    expect(at(graph, "step:ok").label).toBe("Ship it today?");
    expect(at(graph, "end").detail).toBe("if Plan it says all good");
    expect(graph.nodes.some((node) => node.id === "ask")).toBe(false);
  });

  it("fans a builder's sub-agents out below it", () => {
    const graph = toGraph(data());
    const subs = graph.nodes.filter((node) => node.kind === "sub").map((node) => node.label);
    expect(subs).toEqual(["frontend", "backend", "tests", "+ its own"]);
    expect(graph.edges.filter((edge) => edge.kind === "child")).toHaveLength(4);
  });

  it("keeps the sub-agents of two steps side by side clear of each other", () => {
    const roles = ["a", "b", "c"];
    const graph = toGraph({
      steps: ["one", "two"].map((id) => ({ id, agent: { sub_agents: { from: "roles", roles } } })),
    });
    const xs = graph.nodes.filter((node) => node.kind === "sub").map((node) => node.x);
    const gaps = xs.slice(1).map((x, n) => x - xs[n]);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(140);
  });

  it("draws a loop back over the steps, with why and its round cap", () => {
    const loop = toGraph(data()).edges.find((edge) => edge.kind === "loop");
    expect(loop).toMatchObject({
      source: "step:approve",
      target: "step:build",
      label: "sends back, at most 2 rounds",
      deletable: true,
    });
    expect(loop?.over).toBeLessThan(0);
    const green = connect(data(), "step:spec", "step:spec");
    expect(toGraph(green).edges.find((edge) => edge.id === "loop:spec")?.label).toBe(
      "until checks pass, at most 2 rounds",
    );
  });

  it("draws a branch's cases and its otherwise instead of a plain next edge", () => {
    const branchy = {
      ...data(),
      steps: [
        ...(data().steps as Data[]).slice(0, 1),
        {
          id: "pick",
          branch: {
            cases: [
              { when: "checks_pass", go_to: "approve" },
              { when: "no_new_dependencies", go_to: "end" },
            ],
          },
        },
        ...(data().steps as Data[]).slice(1),
      ],
    };
    const edges = toGraph(branchy).edges.filter((edge) => edge.source === "step:pick");
    // A line to a gate goes to the step after it; the plain one is straight.
    expect(edges.map((edge) => `${edge.kind}>${edge.target}`)).toEqual([
      "otherwise>step:build",
      "case>step:approve",
      "case>end",
    ]);
    expect(edges.map((edge) => edge.over === undefined)).toEqual([true, false, false]);
    expect(new Set(edges.map((edge) => edge.over)).size).toBe(3);
    expect(edges.map((edge) => edge.deletable)).toEqual([false, true, true]);
  });

  it("shows a workflow without steps as one team", () => {
    const graph = toGraph({ name: "fast", description: "x", roles: { lead: {} } });
    expect(graph.nodes.map((node) => node.kind)).toEqual(["start", "team", "end"]);
  });

  it("draws parallel steps' agents below them", () => {
    const { data: added } = addStep(data(), "parallel", "spec");
    const inner = toGraph(added).nodes.filter((node) => node.kind === "inner");
    expect(inner.map((node) => node.path)).toEqual([
      ["steps", 1, "parallel", "steps", 0],
      ["steps", 1, "parallel", "steps", 1],
    ]);
  });
});

describe("wiring", () => {
  it("makes a loop of an edge drawn back from an agent step", () => {
    expect(canConnect(data(), "step:build", "step:spec")).toEqual({ kind: "loop", refused: null });
    const looped = connect(data(), "step:build", "step:spec");
    expect((looped.steps as Data[])[2].loop).toEqual({
      back_to: "spec",
      until: "checks_pass",
      max_rounds: 2,
    });
  });

  it("loops a step on itself without a back_to", () => {
    const looped = connect(data(), "step:spec", "step:spec");
    expect((looped.steps as Data[])[0].loop).toEqual({ until: "checks_pass", max_rounds: 2 });
  });

  it("moves an existing loop's back_to and keeps its check", () => {
    const moved = connect(data(), "step:approve", "step:spec");
    expect((moved.steps as Data[])[3].loop).toEqual({
      back_to: "spec",
      until: { step: "approve", result: "approved" },
      max_rounds: 2,
    });
  });

  it("refuses wiring that the format cannot hold", () => {
    const refused = (source: string, target: string) => canConnect(data(), source, target)?.refused;
    expect(refused("step:spec", "step:build")).toMatch(/in order/);
    expect(refused("step:spec", "end")).toMatch(/goes back/);
    expect(refused("step:approve-spec", "step:spec")).toMatch(/only an agent step/);
    expect(canConnect(data(), "start", "step:spec")).toBeNull();
    expect(canConnect(data(), "sub:build:0", "step:spec")).toBeNull();
    expect(connect(data(), "step:spec", "step:build")).toEqual(data());
  });

  it("adds a branch case forward only", () => {
    const { data: branchy } = addStep(data(), "branch", "spec");
    expect(canConnect(branchy, "step:branch", "step:spec")?.refused).toMatch(/forward/);
    const wired = connect(branchy, "step:branch", "step:approve");
    expect(((wired.steps as Data[])[1].branch as Data).cases).toEqual([
      { when: "no_new_dependencies", go_to: "end" },
      { when: "no_new_dependencies", go_to: "approve" },
    ]);
    const dropped = disconnect(wired, "case:branch:0");
    expect(((dropped.steps as Data[])[1].branch as Data).cases).toEqual([
      { when: "no_new_dependencies", go_to: "approve" },
    ]);
  });

  // A chat refuses checks_pass and a command in a branch (steps.unsupported in agentd).
  it("starts a case on the result of the nearest step before that gives one", () => {
    const { data: branchy } = addStep(data(), "branch", "approve");
    const cases = () => ((branchy.steps as Data[])[4].branch as Data).cases;
    expect(cases()).toEqual([{ when: { step: "approve", result: "approved" }, go_to: "end" }]);
    expect(branchy).not.toHaveProperty("team"); // a result is checked in no worktree
    const inner = {
      id: "try",
      parallel: { steps: [{ id: "a", agent: {}, results: ["kept", "dropped"] }, { id: "b", agent: {} }] },
    };
    const fanned = addStep({ ...data(), steps: [inner] }, "branch", "try").data;
    expect(((fanned.steps as Data[])[1].branch as Data).cases).toEqual([
      { when: { step: "a", result: "kept" }, go_to: "end" },
    ]);
  });

  it("starts a case on a rule, in one shared worktree unless the workflow says otherwise", () => {
    const { data: ruled } = addStep(data(), "branch", "spec");
    expect(ruled.team).toEqual({ worktrees: "shared" });
    const own = { ...data(), team: { worktrees: "separate", max_workers: 2 } };
    expect(addStep(own, "branch", "spec").data.team).toEqual(own.team);
  });

  it("deletes a loop with its edge", () => {
    const unlooped = disconnect(data(), "loop:approve");
    expect((unlooped.steps as Data[])[3]).not.toHaveProperty("loop");
  });
});

describe("edits", () => {
  it("adds a step after the selected one, with an id of its own", () => {
    const first = addStep(data(), "agent", "spec");
    const second = addStep(first.data, "agent", "spec");
    expect([first.id, second.id]).toEqual(["agent", "agent-2"]);
    expect((second.data.steps as Data[]).map((step) => step.id)).toEqual([
      "spec",
      "agent-2",
      "agent",
      "approve-spec",
      "build",
      "approve",
    ]);
  });

  it("gives a workflow without steps its first step and an end", () => {
    const { data: stepped } = addStep(
      { name: "fast", description: "x", roles: { lead: {} } },
      "gate",
    );
    expect(stepped.steps).toEqual([{ id: "gate", gate: { ask: "Go on?" } }]);
    expect(stepped.end).toEqual({ action: "pull_request" });
  });

  it("adds sub-agents and loops only where they fit", () => {
    expect(addTo(data(), "sub_agents", "build")).toBeNull();
    expect(addTo(data(), "sub_agents", "approve-spec")).toBeNull();
    const subbed = addTo(data(), "sub_agents", "spec") as Data;
    expect(((subbed.steps as Data[])[0].agent as Data).sub_agents).toEqual({ from: "own" });
    expect(addTo(data(), "loop", "approve")).toBeNull();
    expect((addTo(data(), "loop", "spec")?.steps as Data[])[0].loop).toEqual({
      until: "checks_pass",
      max_rounds: 2,
    });
  });

  it("gives a palette block to the picked step, else the last that can have it", () => {
    expect(takes(data(), "loop", "spec")).toBe("spec");
    expect(takes(data(), "loop", null)).toBe("approve");
    expect(takes(data(), "sub_agents", "approve-spec")).toBe("approve");
    expect(takes({ roles: { lead: {} } }, "loop", null)).toBeNull();
  });

  it("takes a step's sub-agents out", () => {
    const agent = (withoutSubAgents(data(), "build").steps as Data[])[2].agent;
    expect(agent).toEqual({ role: "builder" });
  });

  it("removes a step and the loops and cases that led to it", () => {
    const removed = removeStep(data(), "build");
    expect((removed.steps as Data[]).map((step) => step.id)).toEqual([
      "spec",
      "approve-spec",
      "approve",
    ]);
    expect((removed.steps as Data[])[2]).not.toHaveProperty("loop");
    expect(removeStep({ ...data(), steps: [{ id: "only", gate: {} }] }, "only").steps).toHaveLength(
      1,
    );
  });

  it("gives a branch left without cases one a chat can run", () => {
    const route = { id: "route", branch: { cases: [{ when: "checks_pass", go_to: "approve" }] } };
    const steps = (data().steps as Data[]).toSpliced(2, 0, route);
    const removed = removeStep({ ...data(), steps }, "approve");
    expect(((removed.steps as Data[])[2].branch as Data).cases).toEqual([
      { when: "no_new_dependencies", go_to: "end" },
    ]);
    expect(removed.team).toEqual({ worktrees: "shared" });
  });

  it("renames a step and every reference to it", () => {
    const renamed = renameStep(data(), "approve", "review");
    expect((renamed.steps as Data[])[3]).toMatchObject({
      id: "review",
      loop: { until: { step: "review", result: "approved" } },
    });
  });

  it("leaves the end's `otherwise: ask` alone when a step is renamed from ask", () => {
    const asking = renameStep(data(), "approve", "ask");
    expect(renameStep(asking, "ask", "check").end).toEqual(data().end);
  });

  it("moves a step earlier or later", () => {
    const moved = moveStep(data(), "build", -1);
    expect((moved.steps as Data[]).map((step) => step.id)).toEqual([
      "spec",
      "build",
      "approve-spec",
      "approve",
    ]);
    expect(moveStep(data(), "spec", -1)).toEqual(data());
  });
});

describe("round trips between the canvas and the YAML", () => {
  it("keeps the file's comments through a canvas edit", () => {
    const { written, read, after } = roundTrip(
      SPEC_BUILD_APPROVE,
      (d) => addStep(d, "gate", "build").data,
    );
    expect(read).toEqual(after);
    for (const comment of [
      "# A spec you approve",
      "# The spec comes first.",
      "# does the work",
      "# the human escape hatch",
    ]) {
      expect(written).toContain(comment);
    }
  });

  it("keeps a moved step's own comments with it", () => {
    const { written } = roundTrip(SPEC_BUILD_APPROVE, (d) => moveStep(d, "build", -1));
    expect(written.indexOf("- id: build")).toBeLessThan(written.indexOf("- id: approve-spec"));
    expect(written).toContain("role: builder # does the work");
  });

  it("keeps a renamed step's comments and flow style", () => {
    const { written } = roundTrip(SPEC_BUILD_APPROVE, (d) => renameStep(d, "build", "make"));
    expect(written).toBe(
      SPEC_BUILD_APPROVE.replace("id: build", "id: make").replace(
        "back_to: build",
        "back_to: make",
      ),
    );
  });

  it("draws the same graph from the written file as from the edited data", () => {
    const edits: ((d: Data) => Data)[] = [
      (d) => connect(d, "step:build", "step:spec"),
      (d) => disconnect(d, "loop:approve"),
      (d) => removeStep(d, "approve-spec"),
      (d) => renameStep(d, "build", "make"),
      (d) => addStep(d, "parallel", null).data,
      (d) => addTo(d, "sub_agents", "spec") as Data,
    ];
    for (const edit of edits) {
      const { after, read } = roundTrip(SPEC_BUILD_APPROVE, edit);
      expect(toGraph(read as Data)).toEqual(toGraph(after));
    }
  });

  it("shows a YAML edit on the canvas", () => {
    const text = SPEC_BUILD_APPROVE.replace(
      "role: builder # does the work",
      "role: maker # does the work",
    );
    const node = toGraph(parse(text).data as Data).nodes.find((each) => each.id === "step:build");
    expect(node?.label).toBe("Maker");
  });
});
