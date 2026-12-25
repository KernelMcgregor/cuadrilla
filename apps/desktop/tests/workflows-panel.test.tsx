// @vitest-environment jsdom

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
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
import { noForge } from "./fixtures/signIn";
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

const MINE = row({
  name: "loop-green",
  description: "Until the tests pass.",
  origin: "user",
  file: "~/.agents/workflows/loop-green.yaml",
  text: "name: loop-green\n",
  data: {
    name: "loop-green",
    description: "Until the tests pass.",
    steps: [
      {
        id: "build",
        agent: { instructions: "Make the tests pass." },
        loop: { until: "checks_pass", max_rounds: 8 },
      },
    ],
    end: { action: "pull_request" },
  },
});

const RUNNING_NOW = [
  {
    chat: "lead-1a2b",
    title: "Fix the login",
    workflow: "loop-green",
    step: "build",
    place: "1 of 1",
    waiting: false,
  },
  {
    chat: "lead-3c4d",
    title: "Add a page",
    workflow: "fast",
    step: "approve-spec",
    place: null,
    waiting: true,
  },
];

type Handler = (body: Record<string, unknown>) => unknown;

let call: ReturnType<typeof vi.fn>;
let checkReply: Handler;
let saveReply: Handler;
let convertReply: Handler;
let runsReply: () => unknown;

beforeEach(() => {
  checkReply = (body) =>
    body.text !== undefined
      ? { text: body.text, data: FAST, error: null }
      : { text: "name: fast\n# from the form\n", data: body.data, error: null };
  convertReply = (body) => ({ notes: [], ...(checkReply(body) as object) });
  saveReply = () => ({ workflow: row() });
  runsReply = () => ({ runs: [] });
  call = vi.fn(async (method: string, path: string, body?: Record<string, unknown>) => {
    if (path.startsWith("/api/workflows?") || path === "/api/workflows") {
      const project = path.includes("project=");
      return {
        workflows: [DEFAULT, row(), MINE],
        problems: [{ file: "~/.agents/workflows/broken.yaml", reason: "not valid YAML" }],
        targets: project ? ["repo", "user"] : ["user"],
        uses: project ? { default: 41, fast: 1 } : {},
        running: project ? RUNNING_NOW : [],
        default: project ? "fast" : null,
      };
    }
    if (path === "/api/workflows/schema") return WORKFLOW_SCHEMA;
    if (path === "/api/workflows/check") return checkReply(body ?? {});
    if (path === "/api/workflows/convert") return convertReply(body ?? {});
    if (path === "/api/workflows/copy") return { name: "fast", files: [], notes: ["role 'a': kept"] };
    if (path === "/api/workflows/save") return saveReply(body ?? {});
    if (path.endsWith("/runs")) return runsReply();
    throw new Error(`unexpected ${method} ${path}`);
  });
  window.openfleet = {
    folder: fakeFolder(),
    release: noRelease(),
    forge: noForge(),
    dictation: fakeDictation().api,
    issues: noIssues(),
    service: { status: async () => RUNNING, onStatus: () => () => {} },
    appearance: { load: async () => null, save: async () => {}, onChanged: () => () => {} },
    layout: { load: async () => null, save: async () => {} },
    agentd: {
      watchEvents: () => () => {},
      watchChat: () => () => {},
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

const library = () => screen.findByRole("region", { name: "Workflow library" });
const cards = async () => within(await library()).findByRole("list", { name: "Workflows" });
const card = async (name: string) => within(await cards()).getByRole("article", { name });

/** Picks an item of a card's menu. */
async function pick(user: ReturnType<typeof userEvent.setup>, name: string, item: string) {
  const menu = within(await card(name));
  await user.click(menu.getByRole("button", { name: `More for ${name}` }));
  await user.click(menu.getByRole("menuitem", { name: item }));
}

/** No folder's project: only yours and the built-in ones. */
function withoutProject() {
  window.openfleet.agentd.current = async () => live([], { projects: [] });
}

async function openFast(user: ReturnType<typeof userEvent.setup>) {
  render(<WorkflowsPanel />);
  await user.click(await within(await cards()).findByRole("button", { name: "Fast" }));
  return screen.getByRole("region", { name: "Workflow editor" });
}

describe("WorkflowsPanel", () => {
  it("lists the first project's workflows with their origin and the broken files", async () => {
    render(<WorkflowsPanel />);
    expect(within(await card("default")).getByText("Built in")).toBeTruthy();
    expect(within(await card("fast")).getByText("This repo")).toBeTruthy();
    expect(within(await card("loop-green")).getByText("Mine")).toBeTruthy();
    const problems = within(await library()).getByRole("list", {
      name: "Workflows that could not be read",
    });
    expect(within(problems).getByText(/not valid YAML/)).toBeTruthy();
    expect(call).toHaveBeenCalledWith("GET", "/api/workflows?project=my-app", undefined);
  });

  it("reads the user's and built-in ones with no project", async () => {
    withoutProject();
    render(<WorkflowsPanel />);
    await cards();
    expect(call).toHaveBeenCalledWith("GET", "/api/workflows", undefined);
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

  it("writes form edits into the file's own text, comments and all", async () => {
    const user = userEvent.setup();
    const editor = await openFast(user);
    await user.type(within(editor).getByLabelText(/^description/), " Fast.");
    await user.click(within(editor).getByRole("button", { name: "YAML" }));
    const text = (within(editor).getByLabelText("YAML") as HTMLTextAreaElement).value;
    expect(text).toContain("# quick tasks\nname: fast\n");
    expect(text).toMatch(/^description: "?Few agents\. Fast\."?$/m);
  });

  it("converts a new workflow's form to YAML through agentd", async () => {
    const user = userEvent.setup();
    render(<WorkflowsPanel />);
    await cards();
    await user.click(screen.getByRole("button", { name: "New workflow" }));
    const editor = screen.getByRole("region", { name: "Workflow editor" });
    await user.click(within(editor).getByRole("button", { name: "Form" }));
    await user.type(within(editor).getByLabelText(/^description/), "Fast.");
    await user.click(within(editor).getByRole("button", { name: "YAML" }));
    expect(calls("/api/workflows/check").at(-1)?.[2]).toMatchObject({
      data: { description: "Fast." },
    });
    expect((within(editor).getByLabelText("YAML") as HTMLTextAreaElement).value).toContain(
      "# from the form\n",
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
    const saved = calls("/api/workflows/save")[0][2] as { text: string };
    expect(saved).toMatchObject({ project: "my-app", to: "repo", replace: true });
    expect(saved.text).toContain("# quick tasks\nname: fast\n");
    expect(saved.text).toMatch(/^description: "?Few agents\. Fast\."?$/m);
    expect(within(editor).queryByText(/Saved/)).toBeNull();
  });

  it("saves an untouched workflow's own text, so its comments stay", async () => {
    const user = userEvent.setup();
    const editor = await openFast(user);
    // Its own file holds it already; another place doesn't.
    expect(within(editor).getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);
    await user.selectOptions(within(editor).getByLabelText("Save to"), "user");
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    expect(calls("/api/workflows/save")[0][2]).toMatchObject({
      text: "# quick tasks\nname: fast\n",
    });
  });

  it("marks a draft without mistakes as checked, until it is edited", async () => {
    const user = userEvent.setup();
    const editor = await openFast(user);
    await user.click(within(editor).getByRole("button", { name: "Check" }));
    expect(await within(editor).findByRole("button", { name: "Checked" })).toHaveProperty(
      "disabled",
      true,
    );
    await user.type(within(editor).getByLabelText(/^description/), " Fast.");
    expect(within(editor).getByRole("button", { name: "Check" })).toHaveProperty("disabled", false);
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
    await user.click(within(await card("default")).getByRole("button", { name: "Default" }));
    const editor = screen.getByRole("region", { name: "Workflow editor" });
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
    await user.type(within(editor).getByLabelText(/^description/), " Fast.");
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    expect((await within(editor).findByRole("alert")).textContent).toMatch(/unknown field/);
    expect(calls("/api/workflows/save")).toHaveLength(0);
  });

  it("starts a new workflow and shows agentd's refusal of its save", async () => {
    const user = userEvent.setup();
    render(<WorkflowsPanel />);
    await user.click(within(await library()).getByRole("button", { name: "New workflow" }));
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

describe("the library", () => {
  it("shows each workflow's steps, its use, the default and what runs it now", async () => {
    render(<WorkflowsPanel />);
    // The list with no project comes first and runs nothing: wait for the project's.
    await screen.findByRole("list", { name: "Running now" });
    const loop = await card("loop-green");
    const steps = within(loop).getByRole("list", { name: "Steps" });
    expect(within(steps).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Build",
      "repeat",
      "PR",
    ]);
    expect(within(loop).getByText("Not used yet")).toBeTruthy();
    const fast = await card("fast");
    expect(within(fast).getByText("Used in 1 chat")).toBeTruthy();
    expect(within(fast).getByText("default for this repo")).toBeTruthy();
    expect(within(await card("default")).getByText("Used in 41 chats")).toBeTruthy();
    expect(within(await card("default")).queryByText("default for this repo")).toBeNull();

    const running = screen.getByRole("list", { name: "Running now" });
    const rows = within(running).getAllByRole("listitem").map((item) => item.textContent);
    expect(rows).toEqual([
      "Fix the loginBuild",
      "Add a pageApprove spec, waiting on you",
    ]);
  });

  it("filters by where a workflow comes from, with the counts", async () => {
    const user = userEvent.setup();
    render(<WorkflowsPanel />);
    await cards();
    const sources = screen.getByRole("list", { name: "Sources" });
    const mine = within(sources).getByRole("button", { name: /^Mine/ });
    expect(mine.textContent).toBe("Mine1");
    expect(within(sources).getByRole("button", { name: /^All/ }).textContent).toBe("All3");
    await user.click(mine);
    const names = within(await cards())
      .getAllByRole("article")
      .map((each) => each.getAttribute("aria-label"));
    expect(names).toEqual(["loop-green"]);
  });

  it("counts no chats and shows none running with no project", async () => {
    withoutProject();
    render(<WorkflowsPanel />);
    expect(within(await card("default")).queryByText(/Used in/)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Running now" })).toBeNull();
  });

  it("says when the list cannot be read, and reads it again", async () => {
    const user = userEvent.setup();
    const answer = call.getMockImplementation() as (...args: unknown[]) => Promise<object>;
    call.mockImplementation(async (method: string, path: string) => {
      if (path.startsWith("/api/workflows?")) throw new Error("no answer");
      return answer(method, path);
    });
    render(<WorkflowsPanel />);
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.getByRole("alert").textContent).toContain("no answer");
    call.mockImplementation(answer);
    await user.click(retry);
    expect(await card("fast")).toBeTruthy();
  });

  it("says what an empty source would hold, with a way to fill it", async () => {
    const user = userEvent.setup();
    const answer = call.getMockImplementation() as (...args: unknown[]) => Promise<object>;
    call.mockImplementation(async (method: string, path: string, body?: object) => {
      const reply = await answer(method, path, body);
      return path.startsWith("/api/workflows?") ? { ...reply, workflows: [DEFAULT] } : reply;
    });
    render(<WorkflowsPanel />);
    await screen.findByRole("list", { name: "Running now" });
    await user.click(screen.getByRole("button", { name: /^Mine/ }));
    expect(screen.getByText("Workflows you save for all your folders show here.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Make a workflow" }));
    expect(screen.getByRole("region", { name: "Workflow editor" })).toBeTruthy();
  });

  it("duplicates a workflow as a new one under a free name", async () => {
    const user = userEvent.setup();
    render(<WorkflowsPanel />);
    await screen.findByRole("list", { name: "Running now" });
    await pick(user, "default", "Duplicate");
    const editor = screen.getByRole("region", { name: "Workflow editor" });
    expect(within(editor).getByText("Copy of default")).toBeTruthy();
    expect((within(editor).getByLabelText(/^name/) as HTMLInputElement).value).toBe(
      "default-copy",
    );
    expect((within(editor).getByLabelText("Save to") as HTMLSelectElement).value).toBe("repo");
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    expect(calls("/api/workflows/save")[0][2]).toEqual({
      project: "my-app",
      to: "repo",
      replace: false,
      data: { ...FAST, name: "default-copy", description: "The default." },
    });
  });

  it("imports a YAML file into the YAML view, checked, and saves its text", async () => {
    const user = userEvent.setup();
    render(<WorkflowsPanel />);
    const text = "# from another repo\nname: fast\n";
    const file = new File([text], "fast.yaml", { type: "application/yaml" });
    await user.upload(within(await library()).getByLabelText("Workflow file to import"), file);
    const editor = await screen.findByRole("region", { name: "Workflow editor" });
    expect(within(editor).getByText("Imported from fast.yaml")).toBeTruthy();
    await waitFor(() => expect(calls("/api/workflows/convert")).toHaveLength(1));
    expect(calls("/api/workflows/convert")[0][2]).toEqual({ text });
    expect((within(editor).getByLabelText("YAML") as HTMLTextAreaElement).value).toBe(text);
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    expect(calls("/api/workflows/save")[0][2]).toMatchObject({ text, replace: false });
  });

  it("opens an Archon file as agentd converted it, with what did not carry over", async () => {
    const user = userEvent.setup();
    const text = "name: fast\ndescription: Few agents.\nsteps: []\n";
    checkReply = () => ({ text, data: FAST, error: null, notes: ["left out `hooks`"] });
    render(<WorkflowsPanel />);
    const file = new File(["name: fast\nnodes: []\n"], "fast.yaml");
    await user.upload(within(await library()).getByLabelText("Workflow file to import"), file);
    const editor = await screen.findByRole("region", { name: "Workflow editor" });
    expect(await within(editor).findByText("left out `hooks`")).toBeTruthy();
    expect((within(editor).getByLabelText("YAML") as HTMLTextAreaElement).value).toBe(text);
  });

  it("drops the conversion's reply once the text was edited", async () => {
    const user = userEvent.setup();
    let reply: (value: unknown) => void = () => {};
    const slow = new Promise((resolve) => (reply = resolve));
    convertReply = () => slow;
    render(<WorkflowsPanel />);
    const file = new File(["nodes: []"], "flow.yaml");
    await user.upload(within(await library()).getByLabelText("Workflow file to import"), file);
    const editor = await screen.findByRole("region", { name: "Workflow editor" });
    await user.type(within(editor).getByLabelText("YAML"), " # mine");
    reply({ text: "x", data: null, error: { field: "", message: "no nodes" }, notes: ["gone"] });
    await slow;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(within(editor).queryByRole("alert")).toBeNull();
    expect((within(editor).getByLabelText("YAML") as HTMLTextAreaElement).value).toBe(
      "nodes: [] # mine",
    );
  });

  it("copies a repo's workflow to your folder, and says what to check", async () => {
    const user = userEvent.setup();
    render(<WorkflowsPanel />);
    await screen.findByRole("list", { name: "Running now" });
    await pick(user, "fast", "Copy to your folder");
    expect(await screen.findByText("role 'a': kept")).toBeTruthy();
    const sent = { name: "fast", project: "my-app", to: null };
    expect(calls("/api/workflows/copy")[0][2]).toEqual(sent);
    // A built-in workflow is everywhere already.
    const builtIn = within(await card("default"));
    await user.click(builtIn.getByRole("button", { name: "More for default" }));
    expect(builtIn.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Open",
      "Duplicate",
    ]);
  });

  it("copies one of yours to the repo", async () => {
    const user = userEvent.setup();
    render(<WorkflowsPanel />);
    await screen.findByRole("list", { name: "Running now" });
    await pick(user, "loop-green", "Copy to this repo");
    expect(calls("/api/workflows/copy")[0][2]).toEqual({
      name: "loop-green",
      project: "my-app",
      to: "my-app",
    });
  });

  it("shows the check's mistake in an imported file", async () => {
    const user = userEvent.setup();
    checkReply = (body) => ({
      text: body.text,
      data: null,
      error: { field: "", message: "not valid YAML (line 1)" },
    });
    render(<WorkflowsPanel />);
    const file = new File(["name: [\n"], "broken.yaml");
    await user.upload(within(await library()).getByLabelText("Workflow file to import"), file);
    const editor = await screen.findByRole("region", { name: "Workflow editor" });
    expect((await within(editor).findByRole("alert")).textContent).toMatch(/line 1/);
  });

  it("goes back from the editor to the library", async () => {
    const user = userEvent.setup();
    const editor = await openFast(user);
    await user.click(within(editor).getByRole("button", { name: "← All workflows" }));
    expect(await cards()).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Workflow editor" })).toBeNull();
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

    await user.click(within(editor).getByRole("button", { name: "← All workflows" }));
    await user.click(within(await library()).getByRole("button", { name: "New workflow" }));
    expect(screen.queryByRole("region", { name: "Runs" })).toBeNull();

    cleanup();
    withoutProject();
    render(<WorkflowsPanel />);
    await user.click(await within(await cards()).findByRole("button", { name: "Fast" }));
    expect(screen.getByRole("region", { name: "Workflow editor" })).toBeTruthy();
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

describe("trying a workflow on an issue", () => {
  const ISSUE = {
    key: "12",
    title: "Login fails",
    body: "It says no.",
    state: "open",
    status: null,
    labels: [],
    assignees: [],
    milestone: null,
    parent: null,
    subIssues: null,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-12T00:00:00Z",
    url: "https://github.com/my-org/my-app/issues/12",
    source: "github",
    pending: false,
  };
  let link: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    link = vi.fn(async () => null);
    window.openfleet.issues = {
      state: async () => ({
        sources: [],
        issues: [ISSUE, { ...ISSUE, key: "13", title: "Closed one", state: "closed" }],
        links: [],
        problem: null,
        columns: [],
        moves: [],
      }),
      onChange: () => () => {},
      link,
    } as unknown as typeof window.openfleet.issues;
    const replies = call.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
    call.mockImplementation(async (method: string, path: string, body?: unknown) =>
      method === "POST" && path === "/api/projects/my-app/chats"
        ? { chat: { id: "trial-fix-3f2a" } }
        : replies(method, path, body),
    );
  });

  async function openLoop(user: ReturnType<typeof userEvent.setup>) {
    render(<WorkflowsPanel />);
    await user.click(await within(await cards()).findByRole("button", { name: "Loop green" }));
    return screen.getByRole("region", { name: "Try on an issue" });
  }

  it("starts a trial chat of the saved workflow on an open issue, and links no issue to it", async () => {
    const user = userEvent.setup();
    const trial = await openLoop(user);
    const pick = within(trial).getByLabelText("Issue") as HTMLSelectElement;
    await waitFor(() => expect(pick.options.length).toBe(2)); // the closed one is left out
    expect(pick.options[1].textContent).toBe("#12 Login fails");
    const go = within(trial).getByRole("button", { name: "Try" }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);

    await user.selectOptions(pick, "github:12");
    await user.click(go);

    const [[, , body]] = calls("/api/projects/my-app/chats");
    const sent = body as { message: string; workflow: string; trial: boolean };
    expect(sent.workflow).toBe("loop-green");
    expect(sent.trial).toBe(true);
    expect(sent.message).toContain("Work on issue #12.");
    expect(sent.message).toContain("Login fails");
    expect(await within(trial).findByRole("button", { name: "Open the chat" })).toBeTruthy();
    expect(link).not.toHaveBeenCalled();
  });

  it("tries only a saved workflow with steps", async () => {
    const user = userEvent.setup();
    const editor = await openFast(user);
    const trial = within(editor).getByRole("region", { name: "Try on an issue" });
    expect(within(trial).getByTitle("Only a workflow with steps can be tried.")).toBeTruthy();

    await user.click(within(editor).getByRole("button", { name: "← All workflows" }));
    await user.click(await within(await cards()).findByRole("button", { name: "Loop green" }));
    await user.click(screen.getByRole("button", { name: "YAML" }));
    await user.type(screen.getByLabelText("YAML"), "# more");
    const region = screen.getByRole("region", { name: "Try on an issue" });
    expect(within(region).getByTitle("Save your changes to try them.")).toBeTruthy();
    const go = within(region).getByRole("button", { name: "Try" }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
  });

  it("marks a trial's run in the history, with what its end would have done", async () => {
    runsReply = () => ({
      runs: [
        workflowRun({
          trial: true,
          status: "done",
          chat: { id: "trial-fix-3f2a", title: "Trial: Work on issue #12." },
          rows: [
            runRow({
              id: 9,
              step: "end",
              position: 1,
              agent: null,
              note: "a run that is not a trial would have opened a pull request",
            }),
          ],
        }),
      ],
    });
    const user = userEvent.setup();
    await openLoop(user);
    const run = await screen.findByRole("listitem", { name: "Trial: Work on issue #12." });
    expect(run.textContent).toContain("trial");
    expect(run.textContent).toContain("would have opened a pull request");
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
    await user.click(await within(await cards()).findByRole("button", { name: "Stepped" }));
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
    let editor = await openStepped(user);
    expect(
      within(editor).getByRole("button", { name: "Visual" }).getAttribute("aria-pressed"),
    ).toBe("true");
    const canvas = within(editor).getByLabelText("Workflow canvas");
    for (const label of ["New chat", "spec-writer", "builder", "Open a pull request"]) {
      expect(within(canvas).getByText(label)).toBeTruthy();
    }
    await user.click(within(editor).getByRole("button", { name: "← All workflows" }));
    await user.click(within(await cards()).getByRole("button", { name: "Fast" }));
    editor = screen.getByRole("region", { name: "Workflow editor" });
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
    // The canvas draws its nodes from its own state, so the mark can come a render after the alerts.
    await waitFor(() => {
      const gate = within(editor)
        .getByLabelText("Workflow canvas")
        .querySelector('[data-kind="gate"]');
      expect(gate?.getAttribute("data-invalid")).toBe("true");
    });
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
