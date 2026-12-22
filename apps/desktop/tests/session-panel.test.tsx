// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServiceStatus } from "../src/main/service";
import { selectAgent } from "../src/renderer/session/selection";
import { SessionPanel } from "../src/renderer/session/SessionPanel";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { agent, live } from "./fixtures/live";
import { fakePreview } from "./fixtures/preview";
import { fakeTerminal } from "./fixtures/terminal";
import { noRelease } from "./fixtures/release";

const RUNNING: ServiceStatus = {
  state: "running",
  port: 8790,
  version: "0.1.0",
  owned: true,
  pid: 42,
  error: null,
};

const at = (s: number) => `2026-12-16T10:00:${String(s).padStart(2, "0")}+00:00`;

const SESSION = {
  agent: {
    id: "w-3f2a",
    project: "my-app",
    name: "tests",
    role: "worker",
    status: "done",
    model: "sonnet",
    skills: ["renderer-change"],
    owned_paths: ["src/api/", "docs/x.md"],
  },
  events: [
    { id: 1, run_id: 1, ts: at(1), kind: "prompt", text: "write the login tests" },
    { id: 2, run_id: 1, ts: at(2), kind: "tool", text: "Read src/login.ts" },
    { id: 3, run_id: 1, ts: at(3), kind: "tool", text: "Bash npm test" },
    { id: 4, run_id: 1, ts: at(6), kind: "text", text: "The tests pass." },
  ],
  messages: [
    {
      id: 5,
      sender_id: "w-3f2a",
      recipient_id: "lead-1a2b",
      body: "tests are in",
      mode: "blocking",
      created_at: at(4),
      delivered_at: null,
      withdrawn_at: null,
    },
  ],
  decisions: [
    {
      id: 7,
      agent_id: "w-3f2a",
      question: "Which port?",
      options: ["8790", "8791"],
      recommendation: "8790",
      state: "answered",
      answer: "8791",
      created_at: at(5),
      kind: null,
    },
  ],
};

const STATE = live([
  agent("lead-1a2b", { name: "fix-login", role: "lead" }),
  agent("w-3f2a", { name: "tests", parent_id: "lead-1a2b" }),
]);

let call: ReturnType<typeof vi.fn>;
let watchEvents: ReturnType<typeof vi.fn>;
let pushEvents: (rows: unknown[]) => void;
let stopWatch: ReturnType<typeof vi.fn>;
let pushState: (state: unknown) => void;

beforeEach(() => {
  call = vi.fn(async (method: string, path: string) => {
    if (method === "POST") return {};
    if (path.startsWith("/api/memory")) {
      return { entries: [{ scope: "project", id: "tabs", title: "tabs not spaces" }] };
    }
    if (path === "/api/agents/w-3f2a/events") return structuredClone(SESSION);
    if (path.startsWith("/api/agents/w-3f2a/events?after=")) {
      return { ...structuredClone(SESSION), events: [] };
    }
    if (path === "/api/agents/lead-1a2b/events") {
      return { agent: { id: "lead-1a2b", name: "fix-login" }, events: [], messages: [], decisions: [] };
    }
    throw new Error(`unknown agent: ${path}`);
  });
  stopWatch = vi.fn();
  watchEvents = vi.fn((_agent: string, _after: number, callback: (rows: unknown[]) => void) => {
    pushEvents = callback;
    return stopWatch;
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
      call: call as unknown as typeof window.openfleet.agentd.call,
      current: async () => STATE,
      onState: (callback) => {
        pushState = callback;
        return () => {};
      },
      watchEvents: watchEvents as unknown as typeof window.openfleet.agentd.watchEvents,
    },
    terminal: fakeTerminal().api,
    git: noGit(),
    preview: fakePreview().api,
  };
});

afterEach(cleanup);

async function open(id = "w-3f2a") {
  selectAgent(id);
  render(<SessionPanel />);
  const log = await screen.findByRole("list", { name: /^Session of / });
  // The watch starts in an effect after the session shows.
  await waitFor(() => expect(watchEvents).toHaveBeenCalled());
  return log;
}

describe("SessionPanel", () => {
  it("asks for an agent until one is opened", () => {
    // The first test: the selection outlives the panel, so later ones start with an agent.
    render(<SessionPanel />);
    expect(screen.getByText("Open an agent's session from the Tasks panel.")).toBeTruthy();
  });

  it("shows the session in time order, with the steps folded", async () => {
    const log = await open();
    const items = within(log).getAllByRole("listitem").filter((li) => li.parentElement === log);
    expect(items.map((li) => li.className)).toEqual([
      "turn you",
      "steps",
      "bus",
      "decision",
      "turn agent",
    ]);
    expect(items[0].textContent).toContain("write the login tests");
    expect(items[1].querySelector("summary")?.textContent).toContain("2 steps");
    expect(items[1].querySelector("details")?.open).toBe(false);
    expect(items[2].textContent).toContain("To fix-login");
    expect(items[2].textContent).toContain("Blocking");
    expect(items[2].textContent).toContain("tests are in");
    expect(items[3].textContent).toContain("Which port?");
    expect(items[3].textContent).toContain("Answer: 8791");
    expect(items[4].textContent).toContain("The tests pass.");
  });

  it("shows the spawn record and the memory the agent reads", async () => {
    await open();
    const record = screen.getByLabelText("Spawn record");
    expect(record.textContent).toContain("renderer-change");
    expect(record.textContent).toContain("src/api/, docs/x.md");
    expect(await within(record).findByText("1 entry")).toBeTruthy();
    expect(record.textContent).toContain("tabs not spaces");
    expect(call).toHaveBeenCalledWith("GET", "/api/memory?project=my-app");
  });

  it("says when the agent has every skill and may edit anywhere", async () => {
    call.mockImplementation(async (_method: string, path: string) =>
      path.startsWith("/api/memory")
        ? { entries: [] }
        : { ...structuredClone(SESSION), agent: { ...SESSION.agent, skills: null, owned_paths: null } },
    );
    await open();
    const record = screen.getByLabelText("Spawn record");
    expect(record.textContent).toContain("Every skill");
    expect(record.textContent).toContain("Anywhere");
  });

  it("streams the new events after the last one it read", async () => {
    const log = await open();
    expect(watchEvents).toHaveBeenCalledWith("w-3f2a", 4, expect.any(Function));
    act(() =>
      pushEvents([
        { id: 4, run_id: 1, ts: at(6), kind: "text", text: "The tests pass." },
        { id: 5, run_id: 2, ts: at(9), kind: "prompt", text: "now the logout" },
      ]),
    );
    expect(within(log).getAllByText("The tests pass.")).toHaveLength(1);
    expect(within(log).getByText("now the logout")).toBeTruthy();
  });

  it("shows each question of a card with its own answer", async () => {
    const card = {
      ...SESSION.decisions[0],
      questions: [
        { question: "Which port?", options: ["8790", "8791"], recommendation: "8790" },
        { question: "Which host?", options: [], recommendation: null },
      ],
      answers: ["8791", "localhost"],
      answer: "1. 8791\n2. localhost",
    };
    const plain = call.getMockImplementation() as (method: string, path: string) => Promise<object>;
    call.mockImplementation(async (method: string, path: string) => {
      const read = await plain(method, path);
      return path.startsWith("/api/agents/w-3f2a/events") ? { ...read, decisions: [card] } : read;
    });

    const log = await open();

    const decision = await waitFor(() => {
      const found = log.querySelector(".decision");
      expect(found?.querySelector(".questions")).toBeTruthy();
      return found!;
    });
    const questions = [...decision.querySelectorAll(".questions > li")];
    expect(questions.map((li) => li.querySelector(".body")?.textContent)).toEqual([
      "Which port?",
      "Which host?",
    ]);
    expect(questions[0].querySelector(".answer")?.textContent).toBe("Answer: 8791");
    expect(questions[1].querySelector(".answer")?.textContent).toBe("Answer: localhost");
    expect(questions[1].querySelector(".options")).toBeNull();
  });

  it("reads the messages and decisions again with a new live state", async () => {
    await open();
    const reads = () =>
      call.mock.calls.filter(([, path]) => String(path).startsWith("/api/agents/w-3f2a/events"));
    const before = reads().length;
    await act(async () => pushState(structuredClone(STATE)));
    expect(reads()).toHaveLength(before + 1);
    // Only the events after the last one shown.
    expect(reads().at(-1)?.[1]).toBe("/api/agents/w-3f2a/events?after=4");
    // The stream keeps going from where it was: a read does not restart it.
    expect(watchEvents).toHaveBeenCalledTimes(1);
  });

  it("switches to another agent and stops watching the first", async () => {
    await open();
    act(() => selectAgent("lead-1a2b"));
    expect(await screen.findByRole("heading", { name: "fix-login" })).toBeTruthy();
    // The new watch starts in an effect after the heading shows.
    await waitFor(() =>
      expect(watchEvents).toHaveBeenLastCalledWith("lead-1a2b", 0, expect.any(Function)),
    );
    expect(stopWatch).toHaveBeenCalled();
  });

  it("reads the session again after a message is queued", async () => {
    await open();
    const user = userEvent.setup();
    await user.type(screen.getByRole("textbox", { name: "Message to tests" }), "use the v2 API");
    const before = call.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Queue" }));
    expect(call.mock.calls[before]).toEqual([
      "POST",
      "/api/agents/w-3f2a/inbox",
      { message: "use the v2 API" },
    ]);
    await waitFor(() =>
      expect(call.mock.calls.slice(before + 1).map(([, path]) => path)).toContain(
        "/api/agents/w-3f2a/events?after=4",
      ),
    );
  });

  it("says why a session can't be read", async () => {
    selectAgent("gone-0000");
    render(<SessionPanel />);
    expect((await screen.findByRole("alert")).textContent).toContain("unknown agent");
  });

  it("opens the steps of a group", async () => {
    const log = await open();
    const group = within(log).getByText(/2 steps/);
    await userEvent.setup().click(group);
    expect(group.closest("details")?.open).toBe(true);
    expect(within(log).getByText("Read src/login.ts").className).toBe("step tool");
  });
});
