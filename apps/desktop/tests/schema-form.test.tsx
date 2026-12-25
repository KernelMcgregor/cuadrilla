// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { SchemaFields, type FieldError } from "../src/renderer/workflows/SchemaForm";
import { applied, errorAt, getIn, kindOf, resolve, setIn } from "../src/renderer/workflows/schema";
import { WORKFLOW_SCHEMA } from "./fixtures/workflow-schema";

afterEach(cleanup);

const START = {
  name: "mine",
  description: "A test workflow.",
  roles: { lead: { model: "opus" }, worker: { model: "sonnet", tools: ["Read", "Edit"] } },
};

let latest: Record<string, unknown> = START;

function Harness({ error = null }: { error?: FieldError | null }) {
  const [value, setValue] = useState<Record<string, unknown>>(START);
  latest = value;
  return (
    <SchemaFields
      root={WORKFLOW_SCHEMA}
      schema={WORKFLOW_SCHEMA}
      path={[]}
      value={value}
      error={error}
      onChange={(next) => {
        latest = next;
        setValue(next);
      }}
    />
  );
}

const section = (name: string) =>
  screen.getByRole("group", { name }) as HTMLFieldSetElement;

describe("schema helpers", () => {
  it("resolves a $ref and tells the kind of each field", () => {
    const role = resolve(WORKFLOW_SCHEMA, { $ref: "#/$defs/role" });
    expect(Object.keys(role.properties ?? {})).toContain("advisor");
    const props = WORKFLOW_SCHEMA.properties ?? {};
    expect(kindOf(props.roles)).toBe("map");
    expect(kindOf(props.team)).toBe("object");
    expect(kindOf(props.allow_weaker_lead)).toBe("boolean");
    expect(kindOf(resolve(WORKFLOW_SCHEMA, props.gates).properties?.questions ?? {})).toBe("enum");
    expect(kindOf(role.properties?.tools ?? {})).toBe("list");
  });

  it("sets and removes a value at a path without changing the original", () => {
    const next = setIn(START, ["team", "max_subagents"], 4);
    expect(getIn(next, ["team", "max_subagents"])).toBe(4);
    expect(START).not.toHaveProperty("team");
    expect(setIn(next, ["team", "max_subagents"], undefined)).toEqual({ ...START, team: {} });
  });

  it("needs roles and their lead only in a workflow without steps", () => {
    const without = applied(WORKFLOW_SCHEMA, { name: "mine" });
    expect(without.required).toContain("roles");
    expect(without.properties?.roles.required).toEqual(["lead"]);
    const stepped = applied(WORKFLOW_SCHEMA, { name: "mine", steps: [] });
    expect(stepped.required).not.toContain("roles");
    expect(stepped.required).toContain("end");
    expect(stepped.properties?.roles.required).toBeUndefined();
  });

  it("places an error at its field, or inside it", () => {
    expect(errorAt("roles.lead.model", ["roles", "lead", "model"])).toBe(true);
    expect(errorAt("roles.worker.tools.0", ["roles", "worker", "tools"])).toBe(true);
    expect(errorAt("roles.lead", ["roles"], true)).toBe(false);
    expect(errorAt("", ["name"])).toBe(false);
  });
});

describe("SchemaFields", () => {
  it("has a field per property, required ones marked", () => {
    render(<Harness />);
    expect((screen.getByLabelText(/^name/) as HTMLInputElement).value).toBe("mine");
    expect(screen.getByTitle(/^When to use it, shown in the workflow picker\./)).toBeTruthy();
    for (const name of ["roles", "team", "messaging", "gates", "review", "finish"]) {
      expect(section(name)).toBeTruthy();
    }
    // The long description is a text area.
    expect(screen.getByLabelText(/^description/).tagName).toBe("TEXTAREA");
  });

  it("chooses an enum value, and goes back to the default", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const questions = within(section("gates")).getByLabelText("questions");
    expect([...(questions as HTMLSelectElement).options].map((option) => option.value)).toEqual([
      "",
      "wait",
      "assume",
    ]);
    await user.selectOptions(questions, "assume");
    expect(latest.gates).toEqual({ questions: "assume" });
    await user.selectOptions(questions, "");
    // An optional section left empty leaves the file.
    expect(latest).not.toHaveProperty("gates");
  });

  it("sets an optional boolean to yes, no or the default", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const weaker = screen.getByLabelText("allow_weaker_lead");
    await user.selectOptions(weaker, "false");
    expect(latest.allow_weaker_lead).toBe(false);
    await user.selectOptions(weaker, "");
    expect(latest).not.toHaveProperty("allow_weaker_lead");
  });

  it("takes an integer within its bounds", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const max = within(section("team")).getByLabelText("max_subagents") as HTMLInputElement;
    expect([max.min, max.max]).toEqual(["1", "32"]);
    await user.type(max, "6");
    expect(latest.team).toEqual({ max_subagents: 6 });
  });

  it("edits a role, and a list of strings", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const worker = screen.getByRole("group", { name: "worker" });
    const tools = within(worker).getByLabelText("tools") as HTMLInputElement;
    expect(tools.value).toBe("Read, Edit");
    await user.clear(tools);
    await user.type(tools, "Read, Grep,");
    expect(getIn(latest, ["roles", "worker", "tools"])).toEqual(["Read", "Grep"]);
    await user.selectOptions(within(worker).getByLabelText("effort"), "low");
    expect(getIn(latest, ["roles", "worker", "effort"])).toBe("low");
  });

  it("adds and removes a role, but never the lead", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const roles = section("roles");
    const name = within(roles).getByLabelText("New roles name");
    const add = within(roles).getByRole("button", { name: "Add" });
    await user.type(name, "Bad Name");
    expect((add as HTMLButtonElement).disabled).toBe(true); // the schema's name pattern
    await user.clear(name);
    await user.type(name, "worker");
    expect((add as HTMLButtonElement).disabled).toBe(true); // already there
    await user.clear(name);
    await user.type(name, "reviewer");
    await user.click(add);
    expect(getIn(latest, ["roles", "reviewer"])).toEqual({});
    expect(screen.getByRole("group", { name: "reviewer" })).toBeTruthy();
    expect(within(roles).queryByRole("button", { name: "Remove lead" })).toBeNull();
    await user.click(within(roles).getByRole("button", { name: "Remove worker" }));
    expect(Object.keys(getIn(latest, ["roles"]) as object)).toEqual(["lead", "reviewer"]);
  });

  it("shows agentd's error at the field it names", () => {
    render(
      <Harness
        error={{ field: "roles.lead.model", message: "unknown model 'gpt'" }}
      />,
    );
    const lead = screen.getByRole("group", { name: "lead" });
    expect(within(lead).getByRole("alert").textContent).toBe("unknown model 'gpt'");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("shows an error about a section at the section", () => {
    render(<Harness error={{ field: "roles", message: "a workflow needs a lead role" }} />);
    expect(within(section("roles")).getAllByRole("alert")).toHaveLength(1);
  });
});
