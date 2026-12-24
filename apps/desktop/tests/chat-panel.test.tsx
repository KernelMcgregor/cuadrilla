// @vitest-environment jsdom

import { act, cleanup, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChatPush } from "../src/main/agentd";
import type { ServiceStatus } from "../src/main/service";
import { usePicked } from "../src/renderer/changes/selection";
import { ChatPanel } from "../src/renderer/chat/ChatPanel";
import type { RecordEntry } from "../src/renderer/chat/record";
import { offerAttachment } from "../src/renderer/session/offered";
import { RevealContext } from "../src/renderer/layout/reveal";
import { selectAgent, selectedAgent } from "../src/renderer/session/selection";
import type { LiveState } from "../src/renderer/tasks/state";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { agent, live } from "./fixtures/live";
import { fakePreview } from "./fixtures/preview";
import { entry, ran, said } from "./fixtures/record";
import { noRelease } from "./fixtures/release";
import { noForge } from "./fixtures/signIn";
import { workflowRun } from "./fixtures/run";
import { fakeTerminal } from "./fixtures/terminal";

const RUNNING: ServiceStatus = {
  state: "running",
  port: 8790,
  version: "0.1.0",
  owned: true,
  pid: 42,
  error: null,
};

const CHAT = "/api/projects/my-app/chats/lead-1a2b";
const CORE = { agent_id: "core-3f2a" };

const DIFF = "@@ -1,2 +1,3 @@\n import { a } from './a';\n-export const b = 1;\n+export const b = 2;\n+export const c = 3;";

const RECORD: RecordEntry[] = [
  entry(1, "message", { text: "fix the login" }),
  said(2, "lead-1a2b", "core-3f2a", "take the API"),
  said(3, "core-3f2a", "lead-1a2b", "agreed on the event shape"),
  entry(4, "tool", { ...CORE, tool: "Read", text: '{"path": "src/api.ts"}', ok: true, duration_ms: 3 }),
  entry(5, "tool", { ...CORE, tool: "Grep", text: '{"pattern": "login"}', ok: true, duration_ms: 3 }),
  entry(6, "edit", {
    ...CORE,
    tool: "Edit",
    ok: true,
    duration_ms: 5,
    edits: [
      {
        path: "src/api/events.ts",
        change: "update",
        old_path: null,
        added: 2,
        removed: 1,
        diff: DIFF,
        truncated: false,
      },
    ],
  }),
  entry(7, "commands", {
    ...CORE,
    ok: true,
    commands: [ran(7, "npm run lint"), { ...ran(8, "npm test"), kind: "test" }],
  }),
  entry(9, "commands", {
    ...CORE,
    ok: false,
    commands: [{ ...ran(9, "npm test", { ok: false, exit_code: 1, output: "1 failed" }), kind: "test" }],
  }),
  entry(10, "error", { author: "system", text: "The turn hit its time limit." }),
  entry(11, "reply", { text: "The login is fixed." }),
];

const CHECKLISTS = [
  {
    agent_id: "lead-1a2b",
    name: "fix-login",
    status: "done",
    steps: [{ text: "Plan the fix", state: "done" }],
    done: 1,
    total: 1,
    source: "plan",
  },
  {
    agent_id: "core-3f2a",
    name: "core",
    status: "running",
    steps: [
      { text: "Change the event", state: "done" },
      { text: "Run the tests", state: "in_progress" },
    ],
    done: 1,
    total: 2,
    source: "agent",
  },
];

const STATE = live([
  agent("lead-1a2b", { name: "fix-login", role: "lead", model: "opus" }),
  agent("core-3f2a", { name: "core", parent_id: "lead-1a2b", status: "running" }),
]);

let call: ReturnType<typeof vi.fn>;
let record: { entries: RecordEntry[]; more: boolean };
/** The chat's run view; undefined: an older agentd, which has no such route. */
let steps: unknown;
/** The chat's workflow in the chat list; null: its lead is still picking it. */
let workflow: string | null;
let pushState: (state: unknown) => void;
/** What the panel watches: the chats, and those it stopped watching. */
let watched: string[];
let unwatched: string[];
let pushChat: (event: ChatPush["event"], data: Record<string, unknown>) => void;

beforeEach(() => {
  record = { entries: structuredClone(RECORD), more: false };
  steps = undefined;
  workflow = "default";
  watched = [];
  unwatched = [];
  call = vi.fn(async (method: string, path: string) => {
    if (method === "POST") return {};
    if (path === "/api/projects/my-app/chats") {
      return {
        chats: [{ id: "lead-1a2b", title: "Fix the login", state: "working", workflow }],
      };
    }
    if (path.startsWith("/api/projects/my-app/chats?")) return { chats: [] };
    if (path === `${CHAT}/record`) return structuredClone(record);
    if (path === `${CHAT}/checklists`) return { checklists: structuredClone(CHECKLISTS) };
    if (path === `${CHAT}/steps` && steps !== undefined) return structuredClone(steps);
    throw new Error(`no reply for ${path}`);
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
      call: call as unknown as typeof window.openfleet.agentd.call,
      current: async () => STATE,
      onState: (callback) => {
        pushState = callback;
        return () => {};
      },
      watchEvents: () => () => {},
      watchChat: (chatId, callback) => {
        watched.push(chatId);
        pushChat = (event, data) => callback({ event, data: { chat_id: chatId, ...data } });
        return () => void unwatched.push(chatId);
      },
    },
    terminal: fakeTerminal().api,
    git: noGit(),
    preview: fakePreview().api,
  };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function open(id = "lead-1a2b", shows = "The login is fixed.") {
  selectAgent(id);
  render(<ChatPanel />);
  const log = await screen.findByRole("list", { name: "Conversation" });
  await within(log).findByText(shows);
  return log;
}

const reads = (path: string) => call.mock.calls.filter(([, p]) => p === path).length;
const line = (log: HTMLElement, text: string) =>
  within(log).getByText(text, { exact: false }).closest("li.line") as HTMLElement;
const isOpen = (li: HTMLElement) => li.querySelector("details")?.open;

describe("ChatPanel", () => {
  it("asks for a chat until one is opened", () => {
    // The first test: the selection outlives the panel, so later ones start with an agent.
    render(<ChatPanel />);
    expect(screen.getByText("Open a chat from the list.")).toBeTruthy();
  });

  it("shows your messages and the lead's replies as a conversation", async () => {
    const log = await open();
    expect(screen.getByRole("heading", { name: "Fix the login" })).toBeTruthy();
    expect(within(log).getByRole("listitem", { name: "You" }).textContent).toContain(
      "fix the login",
    );
    const reply = within(log).getByRole("listitem", { name: "fix-login" });
    expect(reply.className).toBe("line agent");
    expect(reply.textContent).toContain("The login is fixed.");
  });

  it("shows an edit as a card with its changed lines, open while it is the newest", async () => {
    const log = await open();
    const card = line(log, "edited");
    expect(card.className).toBe("line edit");
    expect(card.querySelector("summary")?.textContent).toContain("core edited events.ts");
    expect(card.querySelector(".counts")?.textContent).toBe("+2 −1");
    expect(isOpen(card)).toBe(true);
    const diff = within(card).getByLabelText("Changes to src/api/events.ts");
    const kinds = [...diff.querySelectorAll("span")].map((span) => span.dataset.line);
    expect(kinds).toEqual(["hunk", "context", "removed", "added", "added"]);

    // A newer edit comes: this one folds.
    record.entries.push(entry(12, "edit", { ...CORE, edits: [] }));
    act(() => pushState(structuredClone(STATE)));
    await waitFor(() => expect(isOpen(card)).toBe(false));
  });

  it("folds a batch of commands to one line, and opens one that failed", async () => {
    const log = await open();
    const [passed, failed] = within(log)
      .getAllByText(/^core ran \d/)
      .map((each) => each.closest("li.line") as HTMLElement);
    expect(passed.querySelector("summary")?.textContent).toContain(
      "core ran 2 commands (1 test run)npm run lint, npm testpassed",
    );
    expect(isOpen(passed)).toBe(false);
    expect(failed.querySelector("summary")?.textContent).toContain("failed");
    expect(isOpen(failed)).toBe(true);
    expect(failed.textContent).toContain("exit 1");
    expect(failed.textContent).toContain("1 failed");
  });

  it("gives team messages and other tool uses quiet lines, folded", async () => {
    const log = await open();
    const team = line(log, "fix-login and core · 2 messages");
    expect(team.className).toBe("line quiet team");
    expect(isOpen(team)).toBe(false);
    expect(team.textContent).toContain("agreed on the event shape");
    const tools = line(log, "core used Read, Grep");
    expect(tools.className).toBe("line quiet tools");
    expect(tools.textContent).toContain("· 2 times");
  });

  it("links team messages to the Team tab, of this chat", async () => {
    const reveal = vi.fn();
    selectAgent("other-9c9c");
    render(
      <RevealContext.Provider value={reveal}>
        <ChatPanel agent="lead-1a2b" />
      </RevealContext.Provider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Show in Team" }));
    expect(reveal).toHaveBeenCalledWith("team");
    expect(selectedAgent()).toBe("lead-1a2b");
  });

  it("opens an edited file in the Changes tab, of this chat", async () => {
    const reveal = vi.fn();
    selectAgent("other-9c9c");
    render(
      <RevealContext.Provider value={reveal}>
        <ChatPanel agent="lead-1a2b" />
      </RevealContext.Provider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Show in Changes" }));
    expect(reveal).toHaveBeenCalledWith("changes");
    expect(selectedAgent()).toBe("lead-1a2b");
    const { result } = renderHook(() => usePicked("lead-1a2b"));
    expect(result.current).toEqual({ path: "src/api/events.ts", agent: "core-3f2a" });
  });

  it("names each file of an edit to several, but none outside the worktree", async () => {
    const edits = ["src/a.ts", "src/b.ts", "/tmp/note.md"].map((path) => ({
      path,
      change: "update",
      old_path: null,
      added: 1,
      removed: 0,
      diff: null,
      truncated: false,
    }));
    record.entries.push(entry(12, "edit", { ...CORE, edits }));
    const card = line(await open(), "3 files");
    const links = within(card).getAllByRole("button");
    expect(links.map((each) => each.textContent)).toEqual([
      "Show a.ts in Changes",
      "Show b.ts in Changes",
    ]);
  });

  it("shows an error as a note", async () => {
    const log = await open();
    const note = line(log, "The turn hit its time limit.");
    expect(note.className).toBe("line note error");
    expect(note.textContent).toContain("Failed");
  });

  it("shows one agent's own conversation, and a worker's chat opens showing it", async () => {
    const log = await open("core-3f2a", "core used Read, Grep · 2 times");
    const showing = screen.getByRole("combobox", { name: "Showing" }) as HTMLSelectElement;
    expect(showing.value).toBe("core-3f2a");
    expect(within(log).queryByText("fix the login")).toBeNull();
    expect(within(log).getByText("core used Read, Grep · 2 times")).toBeTruthy();

    await userEvent.selectOptions(showing, "Everyone");
    expect(within(log).getByText("fix the login")).toBeTruthy();
    // The composer still writes to the lead.
    expect(screen.getByRole("textbox", { name: "Message to fix-login" })).toBeTruthy();
  });

  it("shows each agent's progress, with a finished agent's card folded", async () => {
    await open();
    const progress = screen.getByRole("complementary", { name: "Progress" });
    expect(progress.textContent).toContain("Workflow default");
    const core = within(progress).getByRole("listitem", { name: "core" });
    expect(isOpen(core)).toBe(true);
    expect(within(core).getByLabelText("core: 1 of 2 steps done")).toBeTruthy();
    expect(core.textContent).toContain("sonnet");
    const steps = [...core.querySelectorAll(".checklist li")].map((li) => [
      li.textContent,
      (li as HTMLElement).dataset.state,
    ]);
    expect(steps).toEqual([
      ["Change the event", "done"],
      ["Run the tests", "in_progress"],
    ]);
    expect(isOpen(within(progress).getByRole("listitem", { name: "fix-login" }))).toBe(false);
  });

  it("says what a working agent does now", async () => {
    await open();
    const live = document.querySelector(".live")!;
    expect(live.textContent).toBe("core Run the tests");
    // Read out too, but not each change of it (design/Announce.tsx).
    const said = screen.getByRole("status", { name: "What agents are doing" });
    await waitFor(() => expect(said.textContent).toBe("core Run the tests"));

    record.entries.push(
      entry(12, "commands", { ...CORE, commands: [ran(12, "npm test", { ok: null, duration_ms: null })] }),
    );
    act(() => pushState(structuredClone(STATE)));
    await waitFor(() => expect(live.textContent).toBe("core running npm test"));
    expect(said.textContent).toBe("core Run the tests");
  });

  it("reads out a step when it gets done, and none that was done before", async () => {
    await open();
    const said = screen.getByRole("status", { name: "Steps done" });
    expect(said.textContent).toBe("");

    const plain = call.getMockImplementation() as (method: string, path: string) => unknown;
    call.mockImplementation(async (method: string, path: string) => {
      if (path !== `${CHAT}/checklists`) return plain(method, path);
      const lists = structuredClone(CHECKLISTS);
      lists[1].steps[1].state = "done";
      return { checklists: [lists[0], { ...lists[1], done: 2 }] };
    });
    act(() => pushState(structuredClone(STATE)));
    await waitFor(() =>
      expect(said.textContent).toBe("core: Run the tests, 2 of 2 steps done"),
    );
  });

  it("stops the chat's working agents, the workers before the lead", async () => {
    const both: LiveState = structuredClone(STATE);
    both.projects[0].agents[0].status = "running";
    window.openfleet.agentd.current = async () => both;
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    const stops = call.mock.calls.filter(([method]) => method === "POST").map(([, path]) => path);
    expect(stops).toEqual(["/api/agents/core-3f2a/stop", "/api/agents/lead-1a2b/stop"]);
  });

  it("still stops the lead when a worker won't stop, and says why", async () => {
    const both: LiveState = structuredClone(STATE);
    both.projects[0].agents[0].status = "running";
    window.openfleet.agentd.current = async () => both;
    const plain = call.getMockImplementation() as (method: string, path: string) => unknown;
    call.mockImplementation(async (method: string, path: string) => {
      if (path === "/api/agents/core-3f2a/stop") throw new Error("no such run");
      return plain(method, path);
    });
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/agents/lead-1a2b/stop", {});
    expect((await screen.findByRole("alert")).textContent).toBe("core: no such run");
  });

  it("has no Stop while no agent works", async () => {
    const idle: LiveState = structuredClone(STATE);
    idle.projects[0].agents[1].status = "done";
    window.openfleet.agentd.current = async () => idle;
    await open();
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    expect(document.querySelector(".live")!.textContent).toBe("");
  });

  it("sends a follow-up to the lead and reads the record again", async () => {
    await open();
    const before = reads(`${CHAT}/record`);
    await userEvent.type(screen.getByRole("textbox", { name: "Message to fix-login" }), "and logout");
    await userEvent.click(screen.getByRole("button", { name: "Send now" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/agents/lead-1a2b/messages", {
      message: "and logout",
    });
    await waitFor(() => expect(reads(`${CHAT}/record`)).toBeGreaterThan(before));
  });

  it("attaches what was offered to any agent of the chat, for the lead", async () => {
    offerAttachment("core-3f2a", {
      kind: "element",
      url: "http://localhost:3000/",
      tag: "button",
      selector: "main > button",
      text: "",
      html: "<button></button>",
      styles: {},
      box: { x: 0, y: 0, width: 10, height: 10 },
      source: null,
      components: [],
      screenshot: null,
    });
    await open();
    const attachments = await screen.findByRole("list", { name: "Attachments" });
    expect(attachments.textContent).toContain("<button> main > button");
  });

  it("follows the pushed entries and checklists, with no timer and no more reads", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const log = await open();
    expect(watched).toEqual(["lead-1a2b"]);
    act(() => pushChat("record", structuredClone(record)));
    act(() => pushChat("checklists", { checklists: structuredClone(CHECKLISTS) }));
    const before = [reads(`${CHAT}/record`), reads(`${CHAT}/checklists`)];
    const live = document.querySelector(".live")!;

    // A new entry, then the same one changed: a command that runs, and ends.
    const batch = (fields: Partial<RecordEntry>) =>
      entry(12, "commands", { ...CORE, commands: [ran(12, "npm run build", fields)] });
    act(() => pushChat("record", { entries: [batch({ ok: null, duration_ms: null })] }));
    expect(live.textContent).toBe("core running npm run build");
    act(() => pushChat("record", { entries: [{ ...batch({}), ok: true }] }));
    expect(live.textContent).toBe("core Run the tests");
    const runs = within(log).getAllByText("npm run build", { exact: false, selector: "summary *" });
    expect(runs).toHaveLength(1);
    expect(within(log).getByText("The login is fixed.")).toBeTruthy();

    const lists = structuredClone(CHECKLISTS);
    lists[1].steps[1] = { text: "Write the docs", state: "in_progress" };
    act(() => pushChat("checklists", { checklists: lists }));
    expect(live.textContent).toBe("core Write the docs");

    await act(() => vi.advanceTimersByTimeAsync(60_000));
    act(() => pushState(structuredClone(STATE)));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect([reads(`${CHAT}/record`), reads(`${CHAT}/checklists`)]).toEqual(before);
    expect(live.textContent).toBe("core Write the docs");
    expect(watched).toEqual(["lead-1a2b"]); // still the one stream
  });

  it("keeps what was pushed when a read that began before answers after it", async () => {
    const plain = call.getMockImplementation() as (method: string, path: string) => unknown;
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    call.mockImplementation(async (method: string, path: string) => {
      if (path === `${CHAT}/record`) await held;
      return plain(method, path);
    });
    selectAgent("lead-1a2b");
    render(<ChatPanel />);
    await waitFor(() => expect(watched).toEqual(["lead-1a2b"]));
    const entries = [...structuredClone(RECORD), entry(12, "reply", { text: "And logout." })];
    act(() => pushChat("record", { entries, more: false }));
    await act(async () => answer());
    expect(screen.getByText("And logout.")).toBeTruthy();
  });

  it("stops watching the chat when it closes", async () => {
    await open();
    expect(unwatched).toEqual([]);
    cleanup();
    expect(unwatched).toEqual(["lead-1a2b"]);
  });

  it("reads earlier entries on asking", async () => {
    record = { entries: structuredClone(RECORD).slice(5), more: true };
    const plain = call.getMockImplementation() as (method: string, path: string) => unknown;
    call.mockImplementation(async (method: string, path: string) =>
      path === `${CHAT}/record?before=6`
        ? { entries: structuredClone(RECORD).slice(0, 5), more: false }
        : plain(method, path),
    );
    const log = await open();
    expect(within(log).queryByText("fix the login")).toBeNull();
    await userEvent.click(within(log).getByRole("button", { name: "Show earlier" }));
    expect(await within(log).findByText("fix the login")).toBeTruthy();
    expect(within(log).queryByRole("button", { name: "Show earlier" })).toBeNull();
  });

  it("opens an archived chat, whose agents the live state leaves out", async () => {
    window.openfleet.agentd.current = async () => live([agent("other-1c1c", { role: "lead" })]);
    const plain = call.getMockImplementation() as (method: string, path: string) => unknown;
    call.mockImplementation(async (method: string, path: string) => {
      const listed = await plain(method, "/api/projects/my-app/chats");
      if (path === "/api/projects/my-app/chats") return { chats: [] };
      return path === "/api/projects/my-app/chats?archived=1" ? listed : plain(method, path);
    });
    await open();
    expect(screen.getByRole("heading", { name: "Fix the login" })).toBeTruthy();
  });

  it("shows an agent in no chat as its card, with those below it and their actions", async () => {
    window.openfleet.agentd.current = async () =>
      live([
        ...STATE.projects[0].agents,
        agent("loose-0e0e", { name: "loose" }),
        agent("helper-1f1f", { name: "helper", parent_id: "loose-0e0e" }),
      ]);
    selectAgent("loose-0e0e");
    render(<ChatPanel />);
    expect(await screen.findByText("This agent is in no chat.")).toBeTruthy();
    const cards = within(screen.getByRole("list", { name: "Agents outside chats" }));
    expect(cards.getAllByRole("listitem").map((each) => each.getAttribute("aria-label"))).toEqual([
      "loose",
      "helper",
    ]);
    await userEvent.click(cards.getByRole("button", { name: "Actions for helper" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Compact" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/agents/helper-1f1f/compact", {});
  });

  it("has the actions of a chat's only agent in its header", async () => {
    const [lead] = STATE.projects[0].agents;
    window.openfleet.agentd.current = async () => live([{ ...lead, paused_by_user: true }]);
    const plain = call.getMockImplementation() as (method: string, path: string) => unknown;
    call.mockImplementation(async (method: string, path: string) => {
      if (path === `${CHAT}/checklists`) return { checklists: [structuredClone(CHECKLISTS[0])] };
      if (path === "/api/agents/lead-1a2b/archive") return { confirm: "2 commits not merged" };
      return plain(method, path);
    });
    await open();
    expect(screen.getByText("Taken over")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Actions for fix-login" }));
    const items = screen.getAllByRole("menuitem").map((each) => each.textContent);
    expect(items).toEqual([
      "Stop",
      "Compact",
      "Archive",
      "Change model",
      "Open terminal",
      "Take over",
    ]);
    await userEvent.click(screen.getByRole("menuitem", { name: "Archive" }));
    expect(await screen.findByRole("alertdialog", { name: "Archive fix-login?" })).toBeTruthy();
  });

  it("leaves the actions of a chat with more agents to the Team tab", async () => {
    await open();
    expect(screen.queryByRole("button", { name: /^Actions for/ })).toBeNull();
  });
});

describe("the chat's workflow steps", () => {
  const stepsOf = (list: HTMLElement) =>
    within(list)
      .getAllByRole("listitem")
      .map((li) => [li.querySelector(".name")?.textContent, li.dataset.state, li.getAttribute("aria-current")]);

  it("says that a chat on Auto is picking its workflow, until it has one", async () => {
    workflow = null;
    const log = await open();
    const header = log.closest(".chat")?.querySelector("header") as HTMLElement;
    const progress = screen.getByRole("complementary", { name: "Progress" });
    expect(within(header).getByText("Auto (picking)")).toBeTruthy();
    expect(within(progress).getByText("Auto (picking)")).toBeTruthy();

    workflow = "solo";
    act(() => pushState(structuredClone(STATE)));
    expect(await within(progress).findByText("solo")).toBeTruthy();
    expect(screen.queryByText("Auto (picking)")).toBeNull();
  });

  it("shows where the chat is in its workflow, over the conversation and in Progress", async () => {
    steps = { run: workflowRun() };
    await open();
    const [strip, panel] = await screen.findAllByRole("list", { name: "Steps of three" });
    expect(strip.closest(".step-strip")).toBeTruthy();
    expect(stepsOf(strip)).toEqual([
      ["spec", "done", null],
      ["build", "done", null],
      ["review", "waiting", "step"],
    ]);
    expect(strip.closest(".step-strip")?.textContent).toContain("3 of 3");
    // A screen reader hears each step's state too.
    expect(within(strip).getByText(": waiting on you")).toBeTruthy();

    const progress = screen.getByRole("complementary", { name: "Progress" });
    expect(progress.contains(panel)).toBe(true);
    expect(progress.textContent).toContain("Workflow three");
    expect(within(panel).getByRole("listitem", { current: "step" }).textContent).toBe(
      "reviewgatewaiting on you",
    );
  });

  it("says when the run ended", async () => {
    const run = workflowRun({ status: "stopped" });
    run.steps = run.steps.map((step) => ({ ...step, current: false }));
    steps = { run };
    await open();
    const [strip] = await screen.findAllByRole("list", { name: "Steps of three" });
    expect(strip.closest(".step-strip")?.textContent).toContain("3 steps, stopped");
  });

  it("shows no steps for a chat without a run, or from an agentd without the run view", async () => {
    steps = { run: null };
    await open();
    expect(screen.queryByRole("list", { name: /^Steps of/ })).toBeNull();
    expect(screen.getByRole("complementary", { name: "Progress" }).textContent).toContain(
      "Workflow default",
    );
    cleanup();
    steps = undefined; // the route fails: the conversation still shows
    await open();
    expect(screen.queryByRole("list", { name: /^Steps of/ })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reads the steps again with each live state", async () => {
    steps = { run: workflowRun() };
    await open();
    await screen.findAllByRole("list", { name: "Steps of three" });
    const run = workflowRun();
    run.steps[2] = { ...run.steps[2], state: "done" };
    steps = { run };
    act(() => pushState(structuredClone(STATE)));
    await waitFor(() => {
      const [strip] = screen.getAllByRole("list", { name: "Steps of three" });
      expect(within(strip).getByRole("listitem", { current: "step" }).dataset.state).toBe("done");
    });
  });
});
