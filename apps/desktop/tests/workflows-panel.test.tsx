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
import { runRow, workflowRun } from "./fixtures/run";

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
let runsReply: () => unknown;

beforeEach(() => {
  checkReply = (body) =>
    body.text !== undefined
      ? { text: body.text, data: FAST, error: null }
      : { text: "name: fast\n# from the form\n", data: body.data, error: null };
  saveReply = () => ({ workflow: row() });
  runsReply = () => ({ runs: [] });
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
    if (path.endsWith("/runs")) return runsReply();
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

describe("a workflow's runs", () => {
  it("lists the project's runs under the editor, each step with its agent, time, cost and result", async () => {
    const older = workflowRun({
      id: 3,
      status: "done",
      chat: { id: "lead-0c0c", title: "Add the logout" },
      ended_at: "2026-12-20T10:30:00+00:00",
      rows: [
        runRow(),
        runRow({ id: 4, step: "both", position: 1, agent: null, cost_usd: 1.2 }),
        runRow({ id: 5, step: "api", position: 1, block: 4, result: "passed", cost_usd: 0.7 }),
      ],
    });
    runsReply = () => ({ runs: [workflowRun(), older] });
    const user = userEvent.setup();
    const editor = await openFast(user);
    const runs = within(editor).getByRole("region", { name: "Runs" });
    expect(call).toHaveBeenCalledWith("GET", "/api/projects/my-app/workflows/fast/runs");
    expect(within(runs).getByRole("heading").textContent).toBe("Runs in my-app");

    const latest = await within(runs).findByRole("listitem", { name: "Fix the login" });
    expect(latest.textContent).toContain("running");
    expect(latest.textContent).toContain("$0.75");
    expect(latest.querySelector("details")?.open).toBe(true);
    const cells = within(latest)
      .getAllByRole("row")
      .slice(1)
      .map((tr) => [...tr.children].map((cell) => cell.textContent));
    expect(cells).toEqual([
      ["spec", "lead · claude opus", "4 min", "$0.50", "done"],
      ["build", "lead · claude haiku", "12 min", "$0.25", "done"],
      ["review", "", expect.any(String), "$0.00", "waiting (your approval)"],
    ]);

    const done = within(runs).getByRole("listitem", { name: "Add the logout" });
    expect(done.querySelector("details")?.open).toBe(false);
    expect(done.textContent).toContain("30 min");
    const inner = within(done).getByRole("rowheader", { name: "api" }).closest("tr")!;
    expect(inner.dataset.inner).toBe("true");
    expect(inner.textContent).toContain("done: passed");
  });

  it("says when no chat ran it, and shows no runs without a project or for a new workflow", async () => {
    const user = userEvent.setup();
    const editor = await openFast(user);
    expect(await within(editor).findByText("No chat in my-app has run this workflow yet.")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "New workflow" }));
    expect(screen.queryByRole("region", { name: "Runs" })).toBeNull();

    await user.selectOptions(screen.getByLabelText("Project"), "");
    const nav = screen.getByRole("navigation", { name: "Workflows" });
    await user.click(await within(nav).findByRole("button", { name: "fast" }));
    expect(screen.queryByRole("region", { name: "Runs" })).toBeNull();
  });

  it("says when the runs cannot be read", async () => {
    runsReply = () => {
      throw new Error("agentd is gone");
    };
    const user = userEvent.setup();
    const editor = await openFast(user);
    const runs = within(editor).getByRole("region", { name: "Runs" });
    expect((await within(runs).findByRole("alert")).textContent).toBe("agentd is gone");
  });
});
