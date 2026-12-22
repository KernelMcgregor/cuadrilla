// @vitest-environment jsdom

// Panels opened while the service starts: their first read fails, and they read again by
// themselves once the service's status turns Running.

import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServiceState, ServiceStatus } from "../src/main/service";
import { LedgerPanel } from "../src/renderer/ledger/LedgerPanel";
import { MemoryPanel } from "../src/renderer/memory/MemoryPanel";
import { PlanPanel } from "../src/renderer/plan/PlanPanel";
import { selectPlan } from "../src/renderer/plan/selection";
import { PullPanel } from "../src/renderer/pr/PullPanel";
import { ChatPanel } from "../src/renderer/chat/ChatPanel";
import { selectAgent } from "../src/renderer/session/selection";
import { SkillsPanel } from "../src/renderer/skills/SkillsPanel";
import { ChatList } from "../src/renderer/chats/ChatList";
import { WorkflowsPanel } from "../src/renderer/workflows/WorkflowsPanel";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { agent, live } from "./fixtures/live";
import { inChat } from "./fixtures/openChat";
import { fakePreview } from "./fixtures/preview";
import { noRelease } from "./fixtures/release";
import { fakeTerminal } from "./fixtures/terminal";
import { WORKFLOW_SCHEMA } from "./fixtures/workflow-schema";

const status = (state: ServiceState): ServiceStatus => ({
  state,
  port: 8790,
  version: state === "running" ? "0.1.0" : null,
  owned: true,
  pid: 42,
  error: null,
});

const MEMORY = {
  scope: "user",
  id: "fonts-are-inter",
  file: "general.md",
  title: "fonts are inter",
  type: "preference",
  body: "All fonts are Inter.",
  source: "",
  origin: "",
  created: "2026-12-14",
  last_validated: "2026-12-14",
  expires: null,
  paths: null,
  status: "active",
  superseded_by: null,
  active: true,
  flags: [],
};

const FAST = {
  name: "fast",
  description: "Few agents.",
  origin: "repo",
  file: "~/src/my-app/.agents/workflows/fast.yaml",
  text: "name: fast\n",
  data: { name: "fast", description: "Few agents.", roles: { lead: { model: "sonnet" } } },
};

const REPLIES: [prefix: string, body: unknown][] = [
  ["/api/memory", { entries: [MEMORY] }],
  ["/api/workflows/schema", WORKFLOW_SCHEMA],
  ["/api/workflows", { workflows: [FAST], problems: [], targets: ["repo", "user"] }],
  ["/api/projects/my-app/chats/lead-1a2b/record", { entries: [], more: false }],
  ["/api/projects/my-app/chats/lead-1a2b/checklists", { checklists: [] }],
  [
    "/api/projects/my-app/chats",
    { chats: [{ id: "lead-1a2b", title: "fix login", state: "in_review", workflow: "default" }] },
  ],
];

let state: ServiceState;
let listeners: Set<(status: ServiceStatus) => void>;
let call: ReturnType<typeof vi.fn>;
let reviewDraft: ReturnType<typeof vi.fn>;

/** The service's status changes; its API answers only while it runs. */
const turn = (next: ServiceState) =>
  act(async () => {
    state = next;
    for (const listener of listeners) listener(status(next));
  });

const reads = (prefix: string) =>
  call.mock.calls.filter(([, path]) => (path as string).startsWith(prefix)).length;

beforeEach(() => {
  state = "setup";
  listeners = new Set();
  call = vi.fn(async (_method: string, path: string) => {
    if (state !== "running") throw new Error("agentd is not reachable");
    const reply = REPLIES.find(([prefix]) => path.startsWith(prefix));
    if (reply === undefined) throw new Error(`no reply for ${path}`);
    return structuredClone(reply[1]);
  });
  reviewDraft = vi.fn(async () => ({ ok: false, error: "agentd is not reachable" }));
  window.openfleet = {
    folder: fakeFolder(),
    release: noRelease(),
    dictation: fakeDictation().api,
    issues: noIssues(),
    service: {
      status: async () => status(state),
      onStatus: (callback) => {
        listeners.add(callback);
        return () => listeners.delete(callback);
      },
    },
    appearance: { load: async () => null, save: async () => {}, onChanged: () => () => {} },
    layout: { load: async () => null, save: async () => {} },
    agentd: {
      watchEvents: () => () => {},
      call: call as unknown as typeof window.openfleet.agentd.call,
      current: async () => live([agent("lead-1a2b"), agent("review-7", { role: "lead" })]),
      onState: () => () => {},
    },
    terminal: fakeTerminal().api,
    git: { ...noGit(), reviewDraft: reviewDraft as never },
    preview: fakePreview().api,
  };
});

afterEach(cleanup);

describe("a panel opened before the service is up", () => {
  it("Memory: shows the error, then the entries once the service runs, with no click", async () => {
    render(<MemoryPanel />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/not reachable/);
    await turn("starting");
    expect(reads("/api/memory")).toBe(1);
    await turn("running");
    expect(await screen.findByRole("article", { name: "fonts are inter" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Workflows: reads the list and the schema again", async () => {
    render(<WorkflowsPanel />);
    await screen.findByText(/not reachable/);
    await turn("running");
    expect(await screen.findByRole("button", { name: "fast" })).toBeTruthy();
    expect(screen.queryByText(/not reachable/)).toBeNull();
    expect(reads("/api/workflows/schema")).toBe(2);
  });

  it("the chat: reads the chats and its record again", async () => {
    selectAgent("lead-1a2b");
    render(<ChatPanel />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/not reachable/);
    await turn("running");
    expect(await screen.findByRole("heading", { name: "fix login" })).toBeTruthy();
    expect(await screen.findByText("Nothing yet.")).toBeTruthy();
  });

  // What these show is tested with each panel; here, that they ask again.
  it.each<[string, string, () => ReactElement]>([
    ["Token ledger", "/api/ledger", () => <LedgerPanel />],
    ["Skills", "/api/skills", () => <SkillsPanel />],
    [
      "Plan review",
      "/api/decisions/4/plan",
      () => {
        selectAgent("lead-1a2b");
        selectPlan(4, "lead-1a2b");
        return inChat(<PlanPanel />);
      },
    ],
  ])("%s: reads again", async (_name, path, panel) => {
    render(panel());
    await act(async () => {});
    const before = reads(path);
    expect(before).toBeGreaterThan(0);
    await turn("running");
    expect(reads(path)).toBe(before + 1);
  });

  it("the draft review: reads again", async () => {
    selectAgent("review-7");
    render(<PullPanel />);
    await act(async () => {});
    const before = reviewDraft.mock.calls.length;
    expect(before).toBeGreaterThan(0);
    await turn("running");
    expect(reviewDraft.mock.calls.length).toBe(before + 1);
  });
});

describe("while the service runs", () => {
  beforeEach(() => {
    state = "running";
  });

  it("reads once: a status that stays Running asks for nothing", async () => {
    render(<MemoryPanel />);
    await screen.findByRole("article", { name: "fonts are inter" });
    await turn("running");
    expect(reads("/api/memory")).toBe(1);
  });

  it("New chat: offers the workflows again after a restart", async () => {
    render(<ChatList />);
    const button = await screen.findByRole("button", { name: "New chat" });
    await screen.findByRole("list", { name: "In review" });
    // The service has just stopped; its status does not say so yet.
    call.mockRejectedValueOnce(new Error("agentd is not reachable"));
    await userEvent.setup().click(button);
    const workflow = within(screen.getByRole("dialog")).getByLabelText("Workflow");
    expect(within(workflow).queryByRole("option", { name: "fast" })).toBeNull();
    await turn("restarting");
    await turn("running");
    expect(await within(workflow).findByRole("option", { name: "fast" })).toBeTruthy();
  });

  it("keeps an open workflow draft over a restart", async () => {
    render(<WorkflowsPanel />);
    await userEvent.setup().click(await screen.findByRole("button", { name: "fast" }));
    await turn("restarting");
    await turn("running");
    expect(screen.getByRole("region", { name: "Workflow editor" })).toBeTruthy();
  });
});
