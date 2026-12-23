// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServiceStatus } from "../src/main/service";
import { WorkflowsPanel } from "../src/renderer/workflows/WorkflowsPanel";
import type { WorkflowRow } from "../src/renderer/workflows/workflows";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { agent, live } from "./fixtures/live";
import { fakePreview } from "./fixtures/preview";
import { fakeTerminal } from "./fixtures/terminal";
import { WORKFLOW_SCHEMA } from "./fixtures/workflow-schema";
import { noRelease } from "./fixtures/release";

const RUNNING: ServiceStatus = {
  state: "running",
  port: 8790,
  version: "0.1.0",
  owned: true,
  pid: 42,
  error: null,
};

const FAST = {
  name: "fast",
  description: "Few agents.",
  roles: { lead: { model: "sonnet" } },
};

function row(fields: Partial<WorkflowRow> = {}): WorkflowRow {
  return {
    name: "fast",
    description: "Few agents.",
    origin: "repo",
    file: "~/src/my-app/.agents/workflows/fast.yaml",
    text: "# quick tasks\nname: fast\n",
    data: FAST,
    ...fields,
  };
}

const DEFAULT = row({
  name: "default",
  description: "The default.",
  origin: "built-in",
  file: "agentd/workflows/default.yaml",
  text: "name: default\n",
  data: { ...FAST, name: "default", description: "The default." },
});

type Handler = (body: Record<string, unknown>) => unknown;

let call: ReturnType<typeof vi.fn>;
let checkReply: Handler;
let saveReply: Handler;

beforeEach(() => {
  checkReply = (body) =>
    body.text !== undefined
      ? { text: body.text, data: FAST, error: null }
      : { text: "name: fast\n# from the form\n", data: body.data, error: null };
  saveReply = () => ({ workflow: row() });
  call = vi.fn(async (method: string, path: string, body?: Record<string, unknown>) => {
    if (path.startsWith("/api/workflows?") || path === "/api/workflows") {
      return {
        workflows: [DEFAULT, row()],
        problems: [{ file: "~/.agents/workflows/broken.yaml", reason: "not valid YAML" }],
        targets: path.includes("project=") ? ["repo", "user"] : ["user"],
      };
    }
    if (path === "/api/workflows/schema") return WORKFLOW_SCHEMA;
    if (path === "/api/workflows/check") return checkReply(body ?? {});
    if (path === "/api/workflows/save") return saveReply(body ?? {});
    throw new Error(`unexpected ${method} ${path}`);
  });
  window.openfleet = {
    folder: fakeFolder(),
    release: noRelease(),
    dictation: fakeDictation().api,
    issues: noIssues(),
    service: { status: async () => RUNNING, onStatus: () => () => {} },
    appearance: { load: async () => null, save: async () => {}, onChanged: () => () => {} },
    layout: { load: async () => null, save: async () => {} },
    agentd: {
      watchEvents: () => () => {},
      call: call as unknown as typeof window.openfleet.agentd.call,
      current: async () => live([agent("lead-1a2b")]),
      onState: () => () => {},
    },
    terminal: fakeTerminal().api,
    git: noGit(),
    preview: fakePreview().api,
  };
});

afterEach(cleanup);

const calls = (path: string) => call.mock.calls.filter(([, called]) => called === path);

async function openFast(user: ReturnType<typeof userEvent.setup>) {
  render(<WorkflowsPanel />);
  const nav = await screen.findByRole("navigation", { name: "Workflows" });
  await user.click(await within(nav).findByRole("button", { name: "fast" }));
  return screen.getByRole("region", { name: "Workflow editor" });
}

describe("WorkflowsPanel", () => {
  it("lists the first project's workflows with their origin and the broken files", async () => {
    render(<WorkflowsPanel />);
    const nav = await screen.findByRole("navigation", { name: "Workflows" });
    expect(await within(nav).findByRole("button", { name: "default" })).toBeTruthy();
    expect(within(nav).getByText("built-in")).toBeTruthy();
    expect(within(nav).getByText("repo")).toBeTruthy();
    const problems = within(nav).getByRole("list", { name: "Workflows that could not be read" });
    expect(within(problems).getByText(/not valid YAML/)).toBeTruthy();
    expect(call).toHaveBeenCalledWith("GET", "/api/workflows?project=my-app", undefined);
  });

  it("reads the user's and built-in ones with no project", async () => {
    const user = userEvent.setup();
    render(<WorkflowsPanel />);
    await screen.findByRole("option", { name: "my-app" });
    await user.selectOptions(screen.getByLabelText("Project"), "");
    expect(call).toHaveBeenLastCalledWith("GET", "/api/workflows", undefined);
  });

  it("opens a workflow in the generated form", async () => {
    const user = userEvent.setup();
    const editor = await openFast(user);
    expect((within(editor).getByLabelText(/^name/) as HTMLInputElement).value).toBe("fast");
    expect(within(editor).getByRole("group", { name: "lead" })).toBeTruthy();
    expect(within(editor).getByRole("button", { name: "Form" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("shows the file's own text in the YAML view, without a conversion", async () => {
    const user = userEvent.setup();
    const editor = await openFast(user);
    await user.click(within(editor).getByRole("button", { name: "YAML" }));
    const yaml = within(editor).getByLabelText("YAML") as HTMLTextAreaElement;
    expect(yaml.value).toBe("# quick tasks\nname: fast\n");
    expect(calls("/api/workflows/check")).toHaveLength(0);
  });

  it("converts form edits to YAML through agentd", async () => {
    const user = userEvent.setup();
    const editor = await openFast(user);
    await user.type(within(editor).getByLabelText(/^description/), " Fast.");
    await user.click(within(editor).getByRole("button", { name: "YAML" }));
    expect(calls("/api/workflows/check").at(-1)?.[2]).toEqual({
      data: { ...FAST, description: "Few agents. Fast." },
    });
    expect((within(editor).getByLabelText("YAML") as HTMLTextAreaElement).value).toBe(
      "name: fast\n# from the form\n",
    );
  });

  it("keeps YAML that does not parse in the YAML view, with the error", async () => {
    const user = userEvent.setup();
    const editor = await openFast(user);
    await user.click(within(editor).getByRole("button", { name: "YAML" }));
    checkReply = (body) => ({
      text: body.text,
      data: null,
      error: { field: "", message: "not valid YAML (line 2)" },
    });
    await user.type(within(editor).getByLabelText("YAML"), "roles: [[");
    await user.click(within(editor).getByRole("button", { name: "Form" }));
    expect((await within(editor).findByRole("alert")).textContent).toMatch(/line 2/);
    expect(within(editor).getByLabelText("YAML")).toBeTruthy();
  });

  it("checks, and shows the error at its field", async () => {
    const user = userEvent.setup();
    const editor = await openFast(user);
    checkReply = (body) => ({
      text: "",
      data: body.data,
      error: { field: "roles.lead.model", message: "unknown model 'gpt'" },
    });
    await user.click(within(editor).getByRole("button", { name: "Check" }));
    const lead = within(editor).getByRole("group", { name: "lead" });
    expect((await within(lead).findByRole("alert")).textContent).toBe("unknown model 'gpt'");
  });

  it("saves an edited workflow back over its own file", async () => {
    const user = userEvent.setup();
    const editor = await openFast(user);
    expect((within(editor).getByLabelText("Save to") as HTMLSelectElement).value).toBe("repo");
    await user.type(within(editor).getByLabelText(/^description/), " Fast.");
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    expect(calls("/api/workflows/save")[0][2]).toEqual({
      project: "my-app",
      to: "repo",
      replace: true,
      data: { ...FAST, description: "Few agents. Fast." },
    });
    expect(await within(editor).findByText(/Saved to .*fast.yaml/)).toBeTruthy();
  });

  it("saves an untouched workflow's own text, so its comments stay", async () => {
    const user = userEvent.setup();
    const editor = await openFast(user);
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    expect(calls("/api/workflows/save")[0][2]).toMatchObject({
      text: "# quick tasks\nname: fast\n",
    });
  });

  it("saves the YAML view's text, comments and all", async () => {
    const user = userEvent.setup();
    const editor = await openFast(user);
    await user.click(within(editor).getByRole("button", { name: "YAML" }));
    await user.type(within(editor).getByLabelText("YAML"), "# more\n");
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    expect(calls("/api/workflows/save")[0][2]).toMatchObject({
      text: "# quick tasks\nname: fast\n# more\n",
    });
  });

  it("saves a built-in workflow as a copy, never over it", async () => {
    const user = userEvent.setup();
    render(<WorkflowsPanel />);
    const nav = await screen.findByRole("navigation", { name: "Workflows" });
    await user.click(await within(nav).findByRole("button", { name: "default" }));
    const editor = screen.getByRole("region", { name: "Workflow editor" });
    expect(within(editor).getByText(/saving writes a copy/)).toBeTruthy();
    await user.selectOptions(within(editor).getByLabelText("Save to"), "user");
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    expect(calls("/api/workflows/save")[0][2]).toMatchObject({ to: "user", replace: false });
  });

  it("does not save a workflow that fails the check", async () => {
    const user = userEvent.setup();
    const editor = await openFast(user);
    checkReply = (body) => ({
      text: "",
      data: body.data,
      error: { field: "", message: "unknown field 'extra'" },
    });
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    expect((await within(editor).findByRole("alert")).textContent).toMatch(/unknown field/);
    expect(calls("/api/workflows/save")).toHaveLength(0);
  });

  it("starts a new workflow and shows agentd's refusal of its save", async () => {
    const user = userEvent.setup();
    render(<WorkflowsPanel />);
    const nav = await screen.findByRole("navigation", { name: "Workflows" });
    await user.click(await within(nav).findByRole("button", { name: "New workflow" }));
    const editor = screen.getByRole("region", { name: "Workflow editor" });
    expect(within(editor).getByRole("heading", { name: "New workflow" })).toBeTruthy();
    expect(within(editor).getByRole("group", { name: "lead" })).toBeTruthy();
    await user.type(within(editor).getByLabelText(/^name/), "fast");
    saveReply = () => {
      throw new Error("a workflow 'fast' is already in the folder; choose another name");
    };
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    expect(calls("/api/workflows/save")[0][2]).toMatchObject({ replace: false, to: "repo" });
    expect((await within(editor).findByRole("alert")).textContent).toMatch(/already/);
  });
});

// The Visual view: React Flow measures its nodes with a ResizeObserver, which jsdom has not.
class NoResize {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= NoResize as unknown as typeof ResizeObserver;

const STEPPED_TEXT = `# Spec, then build.
name: stepped
description: A spec, then a builder.
steps:
  - id: spec
    agent: {role: spec-writer} # writes spec.md
    output: spec.md
  - id: build
    agent: {role: builder}
end:
  action: pull_request
`;

const STEPPED = row({
  name: "stepped",
  description: "A spec, then a builder.",
  file: "~/src/my-app/.agents/workflows/stepped.yaml",
  text: STEPPED_TEXT,
  data: {
    name: "stepped",
    description: "A spec, then a builder.",
    steps: [
      { id: "spec", agent: { role: "spec-writer" }, output: "spec.md" },
      { id: "build", agent: { role: "builder" } },
    ],
    end: { action: "pull_request" },
  },
});

describe("WorkflowsPanel's Visual view", () => {
  beforeEach(() => {
    // The routes of the suite's own fake, with a list that has a workflow with steps.
    const list = call.getMockImplementation() as ((...args: unknown[]) => unknown) | undefined;
    call.mockImplementation(
      async (method: string, path: string, body?: Record<string, unknown>) => {
        if (path.startsWith("/api/workflows?") || path === "/api/workflows") {
          return { workflows: [STEPPED, row()], problems: [], targets: ["repo", "user"] };
        }
        return list?.(method, path, body);
      },
    );
    checkReply = (body) => ({ text: body.text ?? "", data: STEPPED.data, error: null });
  });

  async function openStepped(user: ReturnType<typeof userEvent.setup>) {
    render(<WorkflowsPanel />);
    const nav = await screen.findByRole("navigation", { name: "Workflows" });
    await user.click(await within(nav).findByRole("button", { name: "stepped" }));
    const editor = screen.getByRole("region", { name: "Workflow editor" });
    await within(editor).findByRole("toolbar", { name: "Add a block" });
    return editor;
  }

  const yamlOf = async (user: ReturnType<typeof userEvent.setup>, editor: HTMLElement) => {
    await user.click(within(editor).getByRole("button", { name: "YAML" }));
    return (within(editor).getByLabelText("YAML") as HTMLTextAreaElement).value;
  };

  it("opens a workflow with steps on its canvas, and one without in the form", async () => {
    const user = userEvent.setup();
    const editor = await openStepped(user);
    expect(
      within(editor).getByRole("button", { name: "Visual" }).getAttribute("aria-pressed"),
    ).toBe("true");
    const canvas = within(editor).getByLabelText("Workflow canvas");
    for (const label of ["New chat", "spec-writer", "builder", "Open a pull request"]) {
      expect(within(canvas).getByText(label)).toBeTruthy();
    }
    const nav = screen.getByRole("navigation", { name: "Workflows" });
    await user.click(within(nav).getByRole("button", { name: "fast" }));
    expect(within(editor).getByRole("button", { name: "Form" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("adds a block from the palette into the file, keeping its comments", async () => {
    const user = userEvent.setup();
    const editor = await openStepped(user);
    const palette = within(editor).getByRole("toolbar", { name: "Add a block" });
    await user.click(within(palette).getByRole("button", { name: "+ Gate" }));
    expect(
      within(within(editor).getByLabelText("Workflow canvas")).getByText("Go on?"),
    ).toBeTruthy();
    const text = await yamlOf(user, editor);
    expect(text).toBe(
      STEPPED_TEXT.replace("end:", "  - id: gate\n    gate:\n      ask: Go on?\nend:"),
    );
  });

  it("adds sub-agents and a loop to the selected step only", async () => {
    const user = userEvent.setup();
    const editor = await openStepped(user);
    const palette = within(editor).getByRole("toolbar", { name: "Add a block" });
    expect(
      (within(palette).getByRole("button", { name: "+ Loop" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    await user.selectOptions(within(editor).getByLabelText("Block"), "step:build");
    await user.click(within(palette).getByRole("button", { name: "+ Sub-agents" }));
    await user.click(within(palette).getByRole("button", { name: "+ Loop" }));
    expect(
      within(within(editor).getByLabelText("Workflow canvas")).getByText("+ its own"),
    ).toBeTruthy();
    const text = await yamlOf(user, editor);
    expect(text).toContain(
      "agent: {role: builder, sub_agents: {from: own}}\n    loop:\n      until: checks_pass\n      max_rounds: 2\n",
    );
  });

  it("edits the selected step in the inspector, its id and every reference with it", async () => {
    const user = userEvent.setup();
    const editor = await openStepped(user);
    await user.selectOptions(within(editor).getByLabelText("Block"), "step:spec");
    const inspector = within(editor).getByRole("complementary", { name: "Inspector" });
    const output = within(inspector).getByLabelText(/^output/) as HTMLInputElement;
    await user.clear(output);
    await user.type(output, "plan.md");
    const id = within(inspector).getByLabelText(/^id/) as HTMLInputElement;
    await user.type(id, "-1");
    const text = await yamlOf(user, editor);
    expect(text).toContain(
      "  - id: spec-1\n    agent: {role: spec-writer} # writes spec.md\n    output: plan.md\n",
    );
  });

  it("removes the selected step", async () => {
    const user = userEvent.setup();
    const editor = await openStepped(user);
    await user.selectOptions(within(editor).getByLabelText("Block"), "step:spec");
    await user.click(within(editor).getByRole("button", { name: "Remove step" }));
    const text = await yamlOf(user, editor);
    expect(text).not.toContain("spec-writer");
    expect(text).toContain("# Spec, then build.");
  });

  it("shows a YAML edit on the canvas, and keeps YAML that does not parse in the YAML view", async () => {
    const user = userEvent.setup();
    const editor = await openStepped(user);
    await user.click(within(editor).getByRole("button", { name: "YAML" }));
    const yaml = within(editor).getByLabelText("YAML") as HTMLTextAreaElement;
    await user.clear(yaml);
    await user.click(yaml);
    await user.paste(STEPPED_TEXT.replace("role: builder", "role: maker"));
    await user.click(within(editor).getByRole("button", { name: "Visual" }));
    expect(
      within(within(editor).getByLabelText("Workflow canvas")).getByText("maker"),
    ).toBeTruthy();

    await user.click(within(editor).getByRole("button", { name: "YAML" }));
    await user.click(within(editor).getByLabelText("YAML"));
    await user.paste("roles: [[");
    await user.click(within(editor).getByRole("button", { name: "Visual" }));
    expect(within(editor).getByRole("alert").textContent).toMatch(/not valid YAML/);
    expect(within(editor).getByLabelText("YAML")).toBeTruthy();
  });

  it("checks as you edit, and marks the step agentd names", async () => {
    const user = userEvent.setup();
    const editor = await openStepped(user);
    checkReply = (body) => ({
      text: body.text,
      data: STEPPED.data,
      error: { field: "steps.2.gate.ask", message: "must be at most 1000 characters" },
    });
    const palette = within(editor).getByRole("toolbar", { name: "Add a block" });
    await user.click(within(palette).getByRole("button", { name: "+ Gate" }));
    const [alert, atField] = await within(editor).findAllByRole("alert", {}, { timeout: 2000 });
    expect(alert.textContent).toBe("steps.2.gate.ask: must be at most 1000 characters");
    // The new gate is selected, so the inspector shows it at its field too.
    expect(atField.textContent).toBe("must be at most 1000 characters");
    expect(calls("/api/workflows/check").at(-1)?.[2]).toEqual({
      text: expect.stringContaining("- id: gate"),
    });
    const gate = within(editor)
      .getByLabelText("Workflow canvas")
      .querySelector('[data-kind="gate"]');
    expect(gate?.getAttribute("data-invalid")).toBe("true");
  });

  it("saves the canvas's edits as text, comments and all", async () => {
    const user = userEvent.setup();
    const editor = await openStepped(user);
    const palette = within(editor).getByRole("toolbar", { name: "Add a block" });
    await user.click(within(palette).getByRole("button", { name: "+ Agent" }));
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    const saved = calls("/api/workflows/save")[0][2] as { text: string };
    expect(saved.text).toContain("# writes spec.md");
    expect(saved.text).toContain("- id: agent\n");
  });
});
