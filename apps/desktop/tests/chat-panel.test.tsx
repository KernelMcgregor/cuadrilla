// @vitest-environment jsdom

import { act, cleanup, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChatPush } from "../src/main/agentd";
import type { ServiceStatus } from "../src/main/service";
import { asChangeList, ChangesContext } from "../src/renderer/changes/changes";
import type { ChatRepo } from "../src/renderer/chats/list";
import { closeNewChat, newChatShown } from "../src/renderer/chats/newChatStore";
import { usePicked } from "../src/renderer/changes/selection";
import { ChatPanel } from "../src/renderer/chat/ChatPanel";
import type { RecordEntry } from "../src/renderer/chat/record";
import { onOpenInbox } from "../src/renderer/inbox/opener";
import { selectedPlan } from "../src/renderer/plan/selection";
import { offerAttachment } from "../src/renderer/session/offered";
import { OpenCommitContext, RevealContext, TryContext } from "../src/renderer/layout/reveal";
import { selectAgent, selectedAgent, takeWriting, writeIn } from "../src/renderer/session/selection";
import { fakeDiagram } from "./fixtures/diagram";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { agent, live } from "./fixtures/live";
import { fakePreview } from "./fixtures/preview";
import { graph } from "./fixtures/graph";
import { entry, ran, said } from "./fixtures/record";
import { noRelease } from "./fixtures/release";
import { noForge } from "./fixtures/signIn";
import { runRow, workflowRun } from "./fixtures/run";
import { fakeTerminal } from "./fixtures/terminal";
import { whole, windowOf } from "./fixtures/width";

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
/** The chat is in review, its last turn an hour ago. */
let review: boolean;
/** The repositories the chat changed, in a folder of several. */
let repos: ChatRepo[];
/** What happened in the chat, and what its team did; undefined: an older agentd. */
let outcome: Record<string, unknown> | undefined;
let did: Record<string, unknown> | undefined;
let pushState: (state: unknown) => void;
/** What the panel watches: the chats, and those it stopped watching. */
let watched: string[];
let unwatched: string[];
let pushChat: (event: ChatPush["event"], data: Record<string, unknown>) => void;

beforeEach(() => {
  windowOf(1440);
  record = { entries: structuredClone(RECORD), more: false };
  steps = undefined;
  workflow = "default";
  review = false;
  repos = [];
  outcome = undefined;
  did = undefined;
  watched = [];
  unwatched = [];
  call = vi.fn(async (method: string, path: string) => {
    if (method === "POST") return {};
    if (path === "/api/projects/my-app/chats") {
      return {
        chats: [
          {
            id: "lead-1a2b",
            title: "Fix the login",
            state: review ? "in_review" : "working",
            workflow,
            branch: "chat/login",
            repos,
            agents: 2,
            last_activity: new Date(Date.now() - 3_700_000).toISOString(),
          },
        ],
      };
    }
    if (path.startsWith("/api/projects/my-app/chats?")) return { chats: [] };
    if (path === `${CHAT}/record`) return structuredClone(record);
    if (path === `${CHAT}/checklists`) return { checklists: structuredClone(CHECKLISTS) };
    if (path === `${CHAT}/outcome` && outcome) return structuredClone(outcome);
    if (path === `${CHAT}/team` && did) return structuredClone(did);
    if (path === `${CHAT}/steps` && steps !== undefined) return structuredClone(steps);
    if (path === `${CHAT}/steps/approve-spec/file`) return { name: "spec.md", text: "Refresh the token" };
    if (path === `${CHAT}/steps/approve-plan/file`) return { name: "plan.md", text: "1. Fix the token" };
    throw new Error(`no reply for ${path}`);
  });
  window.openfleet = {
    folder: fakeFolder(),
    release: noRelease(),
    forge: noForge(),
    dictation: fakeDictation().api,
    diagram: fakeDiagram(),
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

afterEach(whole);
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function open(id = "lead-1a2b", shows = "The login is fixed.", how = { exact: true }) {
  selectAgent(id);
  render(<ChatPanel />);
  const log = await screen.findByRole("list", { name: "Conversation" });
  await within(log).findByText(shows, how);
  return log;
}

/** Opens a turn that is folded. */
const unfold = async (log: HTMLElement, name = "Lead", nth = 0) => {
  const heads = within(log).getAllByRole("button", { name: `What ${name} did`, expanded: false });
  await userEvent.click(heads[nth]);
};

const reads = (path: string) => call.mock.calls.filter(([, p]) => p === path).length;
const line = (log: HTMLElement, text: string) =>
  within(log).getByText(text, { exact: false }).closest("li.line") as HTMLElement;
const isOpen = (li: HTMLElement) => li.querySelector(".fold-body") !== null;
const progress = () => screen.getByRole("complementary", { name: "Progress" });
const doing = () => [...document.querySelectorAll(".line.live .body")].map((each) => each.textContent);

describe("ChatPanel", () => {
  it("offers to start a chat until one is opened", async () => {
    // The first test: the selection outlives the panel, so later ones start with an agent.
    render(<ChatPanel />);
    expect(await screen.findByText("Chats you start in my-app show here.")).toBeTruthy();
    const start = screen.getByRole("button", { name: "Start a chat" });
    await waitFor(() => expect(start).toHaveProperty("disabled", false));
    await userEvent.click(start);
    expect(newChatShown()).not.toBeNull();
    act(closeNewChat);
  });

  it("says what the lead did with cuadrilla's tools, in words", async () => {
    record.entries = [
      entry(1, "tool", { tool: "mcp__orch__step_result", ok: true, duration_ms: 3 }),
      entry(2, "tool", { ...CORE, tool: "mcp__orch__read_inbox" }),
    ];
    const log = await open("lead-1a2b", "Reading its messages");
    await unfold(log);
    expect(within(log).getByText("Reported the step's result")).toBeTruthy();
    expect(log.textContent).not.toContain("mcp__");
  });

  it("shows your messages and the lead's replies as a conversation", async () => {
    const log = await open();
    expect(within(log).getByRole("listitem", { name: "You" }).textContent).toContain(
      "fix the login",
    );
    const reply = within(log).getByRole("listitem", { name: "Lead" });
    const turn = within(log).getByRole("listitem", { name: "Lead's turn" });
    expect(turn.querySelector('.ui-avatar [data-icon="lead"]')).toBeTruthy();
    expect(reply.className).toBe("line agent");
    expect(reply.textContent).toContain("The login is fixed.");
  });

  it("shows an edit as a card that unfolds its changed lines, from the first change", async () => {
    const log = await open();
    const card = within(log).getByRole("listitem", { name: "core edited events.ts" });
    expect(card.textContent).toContain("core editedsrc/api/events.ts+2 −1");
    expect(isOpen(card)).toBe(false);
    await userEvent.click(within(card).getByRole("button", { name: "Changed lines of events.ts" }));
    const diff = within(card).getByLabelText("Changes to src/api/events.ts");
    const rows = [...diff.querySelectorAll<HTMLElement>("[data-line]")].map((row) => [
      row.dataset.line,
      row.querySelector(".number")?.textContent,
    ]);
    expect(rows).toEqual([
      ["context", "1"],
      ["del", "2"],
      ["add", "2"],
      ["add", "3"],
    ]);
    await userEvent.click(within(card).getByRole("button", { name: "Changed lines of events.ts" }));
    expect(isOpen(card)).toBe(false);
  });

  it("folds a batch of commands to one line, and opens one that failed", async () => {
    record.entries[6].commands![1].output = "Tests  12 passed (12)";
    const log = await open();
    const [passed, failed] = within(log).getAllByRole("listitem", { name: /^core ran \d/ });
    expect(passed.textContent).toBe("Ran 2 commands·npm run lint, npm test (12)passed");
    expect(isOpen(passed)).toBe(false);
    expect(failed.textContent).toContain("failed");
    expect(isOpen(failed)).toBe(true);
    expect(failed.textContent).toContain("exit 1");
    expect(failed.textContent).toContain("1 failed");
  });

  it("writes paths short everywhere but in a command's details and a block of code", async () => {
    const tree = "/Users/dev/.orchestrator/worktrees/my-app/core-3f2a";
    const state = live([
      agent("lead-1a2b", { name: "fix-login", role: "lead", cwd: "/Users/dev/src/my-app" }),
      agent("core-3f2a", { name: "core", parent_id: "lead-1a2b", status: "running", cwd: tree }),
    ]);
    const command = `cd ${tree} && grep -rn login src | head`;
    record.entries = [
      entry(1, "message", { text: "look in /Users/dev/Downloads/my-app" }),
      entry(2, "commands", { ...CORE, ok: true, commands: [ran(2, command)] }),
      entry(3, "tool", { ...CORE, tool: "Read", text: `{"path": "${tree}/src/a.ts"}`, ok: true }),
      entry(4, "error", { author: "system", text: `No file ${tree}/src/b.ts` }),
      entry(5, "reply", { text: `See \`${tree}/src/c.ts\` in ${tree}.\n\n\`\`\`\ncd ${tree}\n\`\`\`` }),
    ];
    const log = await open("lead-1a2b", "src/c.ts", { exact: false });
    const named = (name: string) => within(log).getByRole("listitem", { name });
    act(() => pushState(state));
    await waitFor(() => expect(named("You").textContent).toBe("look in ~/Downloads/my-app"));
    const batch = named("core ran 1 command");
    expect(batch.textContent).toBe("Ran 1 command·greppassed");
    await userEvent.click(within(batch).getByRole("button", { name: "Output of 1 command" }));
    expect(batch.textContent).toContain(command);
    await unfold(log);
    const tools = named("core used Read");
    await userEvent.click(within(tools).getByRole("button"));
    expect(tools.querySelector("code")?.textContent).toBe('Read {"path": "src/a.ts"}');
    expect(log.textContent).toContain("Failed: No file src/b.ts");
    expect(log.textContent).toContain("See src/c.ts in my-app.");
    expect(log.querySelector("pre code")?.textContent).toBe(`cd ${tree}\n`);
  });

  it("gives talks between workers and other tool uses quiet lines", async () => {
    record.entries.push(said(12, "core-3f2a", "ui-4b4b", "agreed?"), said(13, "ui-4b4b", "core-3f2a", "yes"));
    const log = await open();
    expect(line(log, "talked · 2 messages").textContent).toContain("core and ui-4b4b talked");
    // What the lead and a worker tell each other is in the worker's conversation.
    expect(log.querySelectorAll(".line.team")).toHaveLength(1);
    const tools = line(log, "Used Read, Grep");
    expect(isOpen(tools)).toBe(false);
    expect(tools.textContent).toContain("· 2 times");
  });

  it("links team messages to the Team tab, of this chat", async () => {
    record.entries.push(said(12, "core-3f2a", "ui-4b4b", "agreed?"));
    const reveal = vi.fn();
    selectAgent("other-9c9c");
    render(
      <RevealContext.Provider value={reveal}>
        <ChatPanel agent="lead-1a2b" />
      </RevealContext.Provider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Team" }));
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
    await userEvent.click(await screen.findByRole("button", { name: "src/api/events.ts" }));
    expect(reveal).toHaveBeenCalledWith("changes");
    expect(selectedAgent()).toBe("lead-1a2b");
    const { result } = renderHook(() => usePicked("lead-1a2b"));
    expect(result.current).toEqual({ path: "src/api/events.ts", agent: "core-3f2a", repo: null });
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
    record.entries.push(entry(12, "edit", { ...CORE, ok: true, edits }));
    const card = line(await open(), "3 files");
    await userEvent.click(within(card).getByRole("button", { name: "Changed lines of 3 files" }));
    const links = within(card).getAllByTitle("Show in Changes");
    expect(links.map((each) => each.textContent)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(card.textContent).toContain("/tmp/note.md");
  });

  it("shows an error as a note", async () => {
    const log = await open();
    await unfold(log);
    const note = line(log, "The turn hit its time limit.");
    expect(note.className).toBe("line note error");
    expect(note.textContent).toContain("Failed: The turn");
  });

  it("cuts what cuadrilla tells an agent to its first words", async () => {
    const text = `Review the changes of this chat. ${"Judge them only against what was asked. ".repeat(9)}\nEnd.`;
    record.entries.push(entry(12, "notification", { author: "system", text }));
    const log = await open();
    const note = line(log, "Review the changes of this chat.");
    expect(note.textContent).not.toContain("End.");
    await userEvent.click(within(note).getByRole("button", { name: "Show all" }));
    expect(note.textContent).toContain("End.");
  });

  it("shows one agent's own conversation, and a worker's chat opens showing it", async () => {
    const log = await open("core-3f2a", "core used Read, Grep · 2 times");
    // One agent's conversation is no list of turns.
    expect(log.querySelector(".turn")).toBeNull();
    const bar = screen.getByRole("group", { name: "Showing" });
    const pill = (name: RegExp) => within(bar).getByRole("button", { name });
    expect(pill(/^core/).getAttribute("aria-pressed")).toBe("true");
    expect(pill(/^core/).textContent).toContain("2/2");
    expect(bar.textContent).toContain("core runs on claude · Sonnet");
    expect(within(log).queryByText("fix the login")).toBeNull();
    // Its brief first, and its edits unfolded.
    expect(within(log).getByText(/^Brief from the lead/)).toBeTruthy();
    expect(within(log).getByLabelText("Changes to src/api/events.ts")).toBeTruthy();
    // Beside it, the agent alone.
    const about = screen.getByRole("complementary", { name: "About core" });
    expect(about.textContent).toContain("events.ts+2 −1");
    expect(about.textContent).toContain("2 with the lead");
    // The composer is the lead's, so it is not here.
    expect(screen.queryByRole("textbox")).toBeNull();

    await userEvent.click(pill(/^Everyone/));
    expect(within(log).getByText("fix the login")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Showing" })).toBeNull();
    expect(screen.getByRole("textbox", { name: "Message to Lead" })).toBeTruthy();
    await userEvent.click(within(progress()).getByRole("button", { name: "core" }));
    expect(within(log).queryByText("fix the login")).toBeNull();
  });

  it("fades in the lines of an edit that comes while it shows, and of none it had before", async () => {
    const faded: string[] = [];
    HTMLElement.prototype.animate = function (this: HTMLElement, frames) {
      if ((frames as Keyframe[])[0].color === "transparent") faded.push(this.textContent!.trim());
      return {} as Animation;
    };
    try {
      const log = await open("core-3f2a", "core used Read, Grep · 2 times");
      const edit = (id: number, done: boolean) =>
        entry(id, "edit", {
          ...{ ...CORE, ok: done || null, duration_ms: done ? 5 : null },
          edits: [{ ...RECORD[5].edits![0], path: "src/new.ts", diff: "@@ -1 +1,2 @@\n a\n+b" }],
        });
      // While it is written there is no card, so the lines are new only once it is done.
      act(() => pushChat("record", { entries: [edit(12, false)] }));
      act(() => pushChat("record", { entries: [edit(12, true)] }));
      await within(log).findByLabelText("Changes to src/new.ts");
      expect(faded).toEqual(["2", "+", "b"]);
      act(() => pushChat("record", { entries: [edit(12, true)] }));
      expect(faded).toHaveLength(3);
      // Everyone's conversation and back shows the same edits again.
      const bar = screen.getByRole("group", { name: "Showing" });
      await userEvent.click(within(bar).getByRole("button", { name: /^Everyone/ }));
      await userEvent.click(within(progress()).getByRole("button", { name: "core" }));
      expect(faded).toHaveLength(3);
    } finally {
      delete (HTMLElement.prototype as { animate?: unknown }).animate;
    }
  });

  it("says a worker's role and purpose beside its name, where it has one", async () => {
    const purpose = "Show the live odds on the home page again";
    const named = structuredClone(STATE);
    Object.assign(named.projects[0].agents[1], { purpose });
    window.openfleet.agentd.current = async () => named;
    record.entries.push(entry(12, "reply", { ...CORE, text: "The odds are back." }));
    const log = await open("core-3f2a", "The odds are back.");
    const bar = screen.getByRole("group", { name: "Showing" });
    expect(await within(bar).findByText(purpose)).toBeTruthy();
    expect(within(bar).getByRole("button", { name: /^core/ }).textContent).toContain("Worker");
    expect(within(bar).getByRole("button", { name: /^Lead/ }).querySelector(".ui-badge")).toBeNull();
    const reply = within(log).getByRole("listitem", { name: "core" });
    expect(within(reply).getByText("Worker").className).toBe("ui-badge");
    expect(within(reply).getByText(purpose)).toBeTruthy();
  });

  it("shows everyone while the agent picked is not among the chat's", async () => {
    const plain = call.getMockImplementation() as (method: string, path: string) => unknown;
    call.mockImplementation(async (method: string, path: string) =>
      path === `${CHAT}/checklists` ? { checklists: [] } : plain(method, path),
    );
    const log = await open("core-3f2a");
    expect(within(log).getByText("fix the login")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Showing" })).toBeNull();
  });

  it("shows each agent's progress, a finished one's without its steps", async () => {
    await open();
    expect(progress().textContent).toContain("Workflow Default");
    expect(progress().textContent).toContain("2 agents");
    const core = within(progress()).getByRole("listitem", { name: "core" });
    expect(within(core).getByLabelText("core: 1 of 2 steps done")).toBeTruthy();
    expect(core.textContent).toContain("Sonnet1/2Run the tests");
    const steps = [...core.querySelectorAll<HTMLElement>(".checklist li")].map((li) => [
      li.textContent,
      li.dataset.state,
    ]);
    expect(steps).toEqual([
      ["Change the event", "done"],
      ["Run the tests", "in_progress"],
    ]);
    const lead = within(progress()).getByRole("listitem", { name: "Lead" });
    expect(lead.querySelector(".checklist")).toBeNull();
    expect(lead.textContent).toContain("Waiting for core");
  });

  it("says what a working agent does now", async () => {
    await open();
    expect(doing()).toEqual(["Run the tests"]);
    // Read out too, but not each change of it (design/Announce.tsx).
    const said = screen.getByRole("status", { name: "What agents are doing" });
    await waitFor(() => expect(said.textContent).toBe("core: Run the tests"));

    record.entries.push(entry(12, "edit", { ...CORE, edits: [{ path: "src/ui/Login.tsx" } as never] }));
    act(() => pushState(structuredClone(STATE)));
    await waitFor(() => expect(doing()).toEqual(["Editing Login.tsx"]));
    // In place of its card, which has no lines to show yet.
    expect(screen.queryByRole("listitem", { name: "core edited Login.tsx" })).toBeNull();
    expect(said.textContent).toBe("core: Run the tests");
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

  it("sends a follow-up to the lead and reads the record again", async () => {
    await open();
    const before = reads(`${CHAT}/record`);
    await userEvent.type(screen.getByRole("textbox", { name: "Message to Lead" }), "and logout");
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

    // A new entry, then the same one changed: a command that runs, and ends.
    const batch = (fields: Partial<RecordEntry>) =>
      entry(12, "commands", { ...CORE, commands: [ran(12, "npm run build", fields)] });
    act(() => pushChat("record", { entries: [batch({ ok: null, duration_ms: null })] }));
    expect(doing()).toEqual(["Running npm run build"]);
    act(() => pushChat("record", { entries: [{ ...batch({}), ok: true }] }));
    expect(doing()).toEqual(["Run the tests"]);
    const runs = within(log).getAllByText("npm run build", { exact: false, selector: ".last" });
    expect(runs).toHaveLength(1);
    expect(within(log).getByText("The login is fixed.")).toBeTruthy();

    const lists = structuredClone(CHECKLISTS);
    lists[1].steps[1] = { text: "Write the docs", state: "in_progress" };
    act(() => pushChat("checklists", { checklists: lists }));
    expect(doing()).toEqual(["Write the docs"]);

    await act(() => vi.advanceTimersByTimeAsync(60_000));
    act(() => pushState(structuredClone(STATE)));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect([reads(`${CHAT}/record`), reads(`${CHAT}/checklists`)]).toEqual(before);
    expect(doing()).toEqual(["Write the docs"]);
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
    await open(); // finds its last reply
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

  describe("at rest", () => {
    const happened = () => screen.findByRole("region", { name: "What happened" });
    const REPO = {
      ...{ name: "backend", files: 3, added: 103, removed: 2, commits: 2, uncommitted: 0 },
      pull_request: null,
    };
    const OUTCOME = {
      ...{ state: "in_review", ended: "done", said: "The **login** works again.", next: "mark_done" },
      ...{ repos: [REPO], checks: null, tests: { command: "npm test", ok: true } },
    };

    beforeEach(() => {
      review = true;
      outcome = OUTCOME;
    });

    const reveal = vi.fn();
    const show = async () => {
      reveal.mockClear();
      selectAgent("lead-1a2b");
      render(
        <RevealContext.Provider value={reveal}>
          <TryContext.Provider value={() => reveal("preview")}>
            <ChatPanel />
          </TryContext.Provider>
        </RevealContext.Provider>,
      );
      return happened();
    };

    it("puts the cursor in the composer when another place sends you to the open chat", async () => {
      await show();
      const composer = screen.getByRole("textbox", { name: /^Message/ });
      expect(document.activeElement).not.toBe(composer);
      act(() => writeIn("lead-1a2b"));
      expect(document.activeElement).toBe(composer);
      expect(takeWriting("lead-1a2b")).toBe(false);
    });

    it("says what happened first, with what changed and what was checked", async () => {
      const answer = { data: { status: "done", open: ["No paging yet"] }, said: "" };
      record.entries.push(entry(12, "reply", { ...CORE, answer }));
      const card = await show();
      await waitFor(() => expect(card.textContent).toContain("The login works again."));
      expect(card.closest("li")).toBe(
        screen.getByRole("list", { name: "Conversation" }).firstElementChild,
      );
      expect(card.textContent).toContain("2 agents · 11 s · finished 1 hour ago");
      const rows = [...card.querySelectorAll("dl > div")].map((row) => row.textContent);
      expect(rows).toEqual([
        "Changedbackend +103 −2",
        "Checkstests pass",
        "OpenNo paging yet (from core)",
      ]);
      expect(screen.queryByRole("complementary", { name: "Progress" })).toBeNull();
      await userEvent.click(within(card).getByRole("button", { name: /^backend/ }));
      expect(reveal).toHaveBeenCalledWith("changes");
      const { result } = renderHook(() => usePicked("lead-1a2b"));
      expect(result.current?.repo).toBe("backend");
    });

    it("leads to the drawing of what changed, once there is one", async () => {
      outcome = { ...OUTCOME, diagram: { added: 2, modified: 1, removed: 0 } };
      const card = await show();
      await userEvent.click(await within(card).findByRole("button", { name: "What changed 2 new, 1 changed" }));
      expect(reveal).toHaveBeenCalledWith("diagram");
    });

    it("offers the one next step", async () => {
      const card = await show();
      await userEvent.click(await within(card).findByRole("button", { name: "Mark done" }));
      expect(call).toHaveBeenCalledWith("POST", `${CHAT}/done`, {});
      await userEvent.click(within(card).getByRole("button", { name: "Ask for changes" }));
      expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message to Lead" }));

      cleanup();
      outcome = { ...OUTCOME, next: "test" };
      const test = await show();
      await userEvent.click(await within(test).findByRole("button", { name: "Test it in the Preview" }));
      expect(reveal).toHaveBeenCalledWith("preview");
      expect(test.textContent).toContain("not tested in the Preview yet");

      cleanup();
      const pull = { number: 66, state: "open", draft: false };
      outcome = { ...OUTCOME, next: "land", repos: [{ ...REPO, pull_request: pull }] };
      const land = await show();
      await userEvent.click(await within(land).findByRole("button", { name: "Land" }));
      expect(screen.getByRole("dialog", { name: "Land this chat's work" })).toBeTruthy();
      expect(land.textContent).toContain("Pull request#66 open in backend");

      cleanup();
      outcome = { ...OUTCOME, repos: [{ ...REPO, commits: 0, landed: { base: "main" } }] };
      const landed = await show();
      await waitFor(() => expect(landed.textContent).toContain("Landedin main of backend"));
      expect(within(landed).queryByRole("button", { name: "Land" })).toBeNull();
    });

    it("names your next step where the service has none: to commit, or to go on", async () => {
      outcome = { ...OUTCOME, next: null, repos: [{ ...REPO, uncommitted: 1 }] };
      const left = await show();
      await userEvent.click(await within(left).findByRole("button", { name: "Commit the changes" }));
      expect(reveal).toHaveBeenCalledWith("changes");

      cleanup();
      outcome = { ...OUTCOME, next: null, ended: "failed" };
      const failed = await show();
      const goOn = await within(failed).findByRole("button", { name: "Tell the lead how to go on" });
      expect(within(failed).queryByRole("button", { name: "Ask for changes" })).toBeNull();
      await userEvent.click(goOn);
      expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message to Lead" }));
    });

    it("names no next step when nothing is left, and says what is not committed", async () => {
      const pull = { number: 66, state: "merged" };
      outcome = { ...OUTCOME, next: null, repos: [{ ...REPO, name: null, pull_request: pull }] };
      expect((await show()).textContent).not.toContain("Next:");
      cleanup();
      outcome = { ...OUTCOME, next: "open_pr", repos: [{ ...REPO, name: null, uncommitted: 1 }] };
      const card = await show();
      await waitFor(() => expect(card.textContent).toContain("3 files +103 −2"));
      expect(card.textContent).toContain("1 file not committed");
      expect(within(card).getByRole("button", { name: "Mark done" })).toBeTruthy();
    });

    it("names no next step that was one of another state", async () => {
      outcome = { ...OUTCOME, state: "done", next: "land" };
      const card = await show();
      await waitFor(() => expect(card.textContent).toContain("backend"));
      expect(card.textContent).not.toContain("Next:");
    });

    it("says how the agents ended with an older agentd", async () => {
      outcome = undefined;
      const card = await show();
      await waitFor(() => expect(card.textContent).toContain("The agents finished."));
      expect(card.querySelector("dl")).toBeNull();
    });

    it("says that the lead checked the work only when it went on after its workers", async () => {
      record.entries.push(entry(12, "reply", { ...CORE, text: "One more thing." }));
      await show();
      const team = screen.getByRole("complementary", { name: "Team" });
      const lead = within(team).getByRole("listitem", { name: "Lead" });
      expect(lead.textContent).toMatch(/Done · planned$/);
    });

    it("has the team beside it: what each was for and what it did", async () => {
      did = {
        agents: [
          { agent_id: "lead-1a2b", worked_seconds: 180, repos: [], files: [], commits: [], result: null },
          { agent_id: "core-3f2a", worked_seconds: 840, repos: ["backend"], files: [{}, {}, {}], commits: [], result: null },
        ],
      };
      const rest = structuredClone(STATE);
      Object.assign(rest.projects[0].agents[1], { status: "done", purpose: "Adds the route" });
      window.openfleet.agentd.current = async () => rest;
      await show();
      const team = screen.getByRole("complementary", { name: "Team" });
      const card = (name: string) => within(team).getByRole("listitem", { name });
      await waitFor(() =>
        expect(card("core").textContent).toBe("CcoreAdds the routeDone · 14 min · backend · 3 files"),
      );
      expect(card("Lead").textContent).toContain("Plans the task, splits it and checks the result");
      expect(card("Lead").textContent).toContain("Done · planned, checked");
      await userEvent.click(within(team).getByRole("button", { name: "core" }));
      expect(screen.getByRole("complementary", { name: "About core" })).toBeTruthy();
      expect(screen.queryByRole("region", { name: "What happened" })).toBeNull();
    });

    describe("with the room of a wide screen", () => {
      beforeEach(() => windowOf(1920));
      const pane = (name: string) => screen.queryByRole("complementary", { name: `Details: ${name}` });

      it("has a worker's details beside the team, and those of the agent you pick", async () => {
        const result = {
          status: "done",
          text: null,
          error: null,
          answer: { data: { status: "done", summary: "The route is there." }, said: "" },
        };
        did = {
          agents: [
            { agent_id: "core-3f2a", worked_seconds: 840, repos: [], files: [], commits: [], result },
          ],
        };
        const card = await show();
        await waitFor(() => expect(pane("core")!.textContent).toContain("The route is there."));
        expect(within(card).getByRole("button", { name: "Mark done" })).toBeTruthy();
        expect(within(pane("core")!).getByLabelText("Changes to src/api/events.ts")).toBeTruthy();
        const team = screen.getByRole("complementary", { name: "Team" });
        const core = within(team).getByRole("button", { name: "core" });
        expect(core.getAttribute("aria-current")).toBe("true");
        await userEvent.click(within(team).getByRole("button", { name: "Lead" }));
        expect(pane("core")).toBeNull();
        expect(pane("Lead")!.textContent).toContain("no result and no edits yet");
        // The conversation stays everyone's.
        expect(screen.getByRole("region", { name: "What happened" })).toBeTruthy();
      });

      it("says that it reads what an agent did, and when it can't", async () => {
        const plain = call.getMockImplementation() as (method: string, path: string) => unknown;
        let refuse = () => {};
        call.mockImplementation((method: string, path: string) =>
          path === `${CHAT}/team`
            ? new Promise((_, fail) => (refuse = () => fail(new Error("no"))))
            : plain(method, path),
        );
        await show();
        const team = screen.getByRole("complementary", { name: "Team" });
        await userEvent.click(within(team).getByRole("button", { name: "Lead" }));
        expect(pane("Lead")!.textContent).toContain("Reading what it did…");
        await act(async () => refuse());
        expect(pane("Lead")!.textContent).toContain("What it did could not be read.");
      });

      it("stays closed once you close it", async () => {
        await show();
        await userEvent.click(screen.getByRole("button", { name: "Close core" }));
        expect(pane("core")).toBeNull();
        expect(screen.getByRole("complementary", { name: "Team" })).toBeTruthy();
      });

      it("has a file's edits, and the way to it in Changes", async () => {
        await show();
        const log = screen.getByRole("list", { name: "Conversation" });
        await userEvent.click(within(log).getByRole("button", { name: "src/api/events.ts" }));
        expect(reveal).not.toHaveBeenCalled();
        const file = pane("src/api/events.ts")!;
        expect(within(file).getByLabelText("Changes to src/api/events.ts")).toBeTruthy();
        await userEvent.click(within(file).getByRole("button", { name: "Open in Changes" }));
        expect(reveal).toHaveBeenCalledWith("changes");
      });
    });

    describe("on a small window", () => {
      beforeEach(() => windowOf(1280));
      const team = () => screen.queryByRole("complementary", { name: "Team" });

      it("opens the team over the chat, until Escape, a press outside or a pick", async () => {
        const card = await show();
        const button = screen.getByRole("button", { name: "Team 2" });
        expect(team()).toBeNull();
        await userEvent.click(button);
        expect(team()).toBeTruthy();
        await userEvent.keyboard("{Escape}");
        expect(team()).toBeNull();
        await userEvent.click(button);
        await userEvent.click(card);
        expect(team()).toBeNull();
        await userEvent.click(button);
        await userEvent.click(button);
        expect(team()).toBeNull();
        await userEvent.click(button);
        await userEvent.click(within(team()!).getByRole("button", { name: "core" }));
        expect(team()).toBeNull();
        expect(screen.getByRole("button", { name: "About core" })).toBeTruthy();
      });

      it("has the team beside it again once the window has the room", async () => {
        await show();
        act(() => windowOf(1440));
        expect(team()).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Team 2" })).toBeNull();
      });
    });
  });

  describe("while the chat waits for your answer", () => {
    const waiting = async (decision: object) => {
      const plain = call.getMockImplementation() as (method: string, path: string) => unknown;
      call.mockImplementation(async (method: string, path: string) => {
        const reply = (await plain(method, path)) as { chats?: { state: string }[] };
        if (path === "/api/projects/my-app/chats") reply.chats![0].state = "waiting";
        return reply;
      });
      const reveal = vi.fn();
      selectAgent("lead-1a2b");
      render(
        <RevealContext.Provider value={reveal}>
          <ChatPanel />
        </RevealContext.Provider>,
      );
      await screen.findByRole("list", { name: "Conversation" });
      const other = { id: 1, agent_id: "other-1c1c", question: "Not this chat's?" };
      act(() => pushState({ ...STATE, decisions: [other, { id: 8, ...decision }] }));
      return { bar: await screen.findByRole("region", { name: "Waiting on you" }), reveal };
    };

    it("leads to the plan it asks you to review", async () => {
      const { bar, reveal } = await waiting({ agent_id: "lead-1a2b", kind: "plan", question: "The plan" });
      expect(bar.textContent).toContain("Plan ready for review");
      await userEvent.click(within(bar).getByRole("button", { name: "Read the plan" }));
      expect(reveal).toHaveBeenCalledWith("plan");
      expect(selectedPlan()).toBe(8);
    });

    it("leads to the Inbox for a question, also a worker's", async () => {
      const opened = vi.fn();
      const stop = onOpenInbox(opened);
      const { bar } = await waiting({ agent_id: "core-3f2a", question: "Keep the old route?" });
      expect(bar.textContent).toContain("Question for youKeep the old route?");
      await userEvent.click(within(bar).getByRole("button", { name: "Answer it" }));
      expect(opened).toHaveBeenCalledOnce();
      stop();
    });
  });

  describe("a copy that could not be set up", () => {
    const after = (a: Element, b: Element) =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    const asked = async (decision: object, run = 1, others: object[] = []) => {
      const plain = call.getMockImplementation() as (method: string, path: string) => unknown;
      const failed = { command: "npm ci", state: "failed", seconds: 4, why: "exit 1", tail: "no such package" };
      call.mockImplementation(async (method: string, path: string) => {
        if (path === `${CHAT}/setup`) return { run, repos: [{ repo: "", name: "my-app", ...failed }] };
        const reply = (await plain(method, path)) as { chats?: { state: string }[] };
        if (path === "/api/projects/my-app/chats") reply.chats![0].state = "waiting";
        return reply;
      });
      record.entries = [
        entry(1, "message", { text: "fix the login" }),
        entry(2, "reply", { text: "The lockfile is old." }),
        ...(run > 1 ? [entry(3, "reply", { run_id: run, text: "It failed again." })] : []),
      ];
      const log = await open("lead-1a2b", run > 1 ? "It failed again." : "The lockfile is old.");
      act(() => pushState({ ...STATE, decisions: [{ id: 8, agent_id: "lead-1a2b", ...decision }, ...others] }));
      return { log, card: await within(log).findByRole("region", { name: "Setting up this chat’s copy" }) };
    };

    it("shows over the turn that waited for it, whose question is answered in place", async () => {
      const { log, card } = await asked({ question: "Update it?", options: ["Yes", "No"] });
      expect(after(within(log).getByText("fix the login"), card)).toBe(true);
      expect(after(card, within(log).getByText("The lockfile is old."))).toBe(true);
      const question = await within(log).findByRole("region", { name: "The lead asks" });
      expect(question.textContent).toContain("Update it?");
      expect(screen.queryByRole("region", { name: "Waiting on you" })).toBeNull();
      await userEvent.click(within(question).getByRole("button", { name: "Yes" }));
      expect(call).toHaveBeenCalledWith("POST", "/api/decisions/8/answer", { answer: "Yes" });
    });

    it("stands over the later turn that waited, and at the end for one that isn't read", async () => {
      const { log, card } = await asked({ question: "Again?", options: ["Yes"] }, 4);
      const turns = within(log).getAllByRole("listitem", { name: "Lead's turn" });
      expect(after(turns[0], card) && after(card, turns[1])).toBe(true);
      cleanup();
      record.more = true;
      record.entries = [entry(9, "reply", { run_id: 9, text: "Much later." })];
      const later = await open("lead-1a2b", "Much later.");
      const shown = await within(later).findByRole("region", { name: "Setting up this chat’s copy" });
      expect(after(within(later).getByText("Much later."), shown)).toBe(true);
    });

    it("says the question once, and lets the next one be answered", async () => {
      const next = { id: 9, agent_id: "lead-1a2b", question: "And the types?", options: ["Keep"] };
      const { log } = await asked({ question: "The lockfile is old.", options: ["Yes"] }, 1, [next]);
      const question = await within(log).findByRole("region", { name: "The lead asks" });
      expect(question.textContent).toBe("Yes");
      await userEvent.click(within(question).getByRole("button", { name: "Yes" }));
      act(() => pushState({ ...STATE, decisions: [next] }));
      const keep = await within(log).findByRole<HTMLButtonElement>("button", { name: "Keep" });
      expect(keep.disabled).toBe(false);
    });

    it("has no card in a worker's conversation, nor from an older service", async () => {
      await asked({ question: "Update it?", options: ["Yes"] });
      act(() => selectAgent("core-3f2a"));
      await waitFor(() =>
        expect(screen.queryByRole("region", { name: "Setting up this chat’s copy" })).toBeNull(),
      );
      cleanup();
      const older = call.getMockImplementation() as (method: string, path: string) => unknown;
      call.mockImplementation(async (method: string, path: string) => {
        if (path === `${CHAT}/setup`) throw new Error("not found");
        return older(method, path);
      });
      await open("lead-1a2b", "The lockfile is old.");
      act(() => pushState({ ...STATE, decisions: [{ id: 8, agent_id: "lead-1a2b", question: "Update it?", options: ["Yes"] }] }));
      expect(await screen.findByRole("region", { name: "Waiting on you" })).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Setting up this chat’s copy" })).toBeNull();
    });

    it("leaves a question without options to the Inbox", async () => {
      await asked({ question: "What now?", options: [] });
      expect(await screen.findByRole("region", { name: "Waiting on you" })).toBeTruthy();
      expect(screen.queryByRole("region", { name: "The lead asks" })).toBeNull();
    });
  });

  describe("the env file of the chat", () => {
    const env = { repo: "", name: "my-app", mode: "own", by: "lead", why: "It migrates.", own: true };
    const files = { files: [".env"], left: {}, outdated: [], edited: [] };
    const shown = async (fields: object, archived = false) => {
      const plain = call.getMockImplementation() as (method: string, path: string) => unknown;
      call.mockImplementation(async (method: string, path: string) => {
        if (path === `${CHAT}/env-files`) return { repos: [{ ...env, ...files, ...fields }] };
        const reply = (await plain(method, path)) as { chats?: { archived?: boolean }[] };
        if (path.startsWith("/api/projects/my-app/chats") && reply.chats) reply.chats[0].archived = archived;
        return reply;
      });
      return open();
    };

    it("says what was picked, and switches it", async () => {
      const log = await shown({});
      const line = await within(log).findByRole("region", { name: "Env file of my-app" });
      await userEvent.click(within(line).getByRole("button", { name: "Use mine instead" }));
      expect(call).toHaveBeenCalledWith("POST", `${CHAT}/env-files`, { repo: "", mode: "mine" });
      act(() => selectAgent("core-3f2a")); // one worker's conversation
      await waitFor(() => expect(screen.queryByRole("region", { name: "Env file of my-app" })).toBeNull());
    });

    it("offers nothing in an archived chat", async () => {
      await shown({ mode: "mine", outdated: [".env"] }, true);
      await waitFor(() => expect(call).toHaveBeenCalledWith("GET", `${CHAT}/env-files`));
      await act(async () => {});
      expect(screen.queryByRole("region", { name: /env file/i })).toBeNull();
    });
  });

  describe("a quick action that waits for your OK", () => {
    const repo = { commits: 2, files: 3, names: [], notes: [], checkout: null, skipped: null };
    const card = {
      action: "open_pull_request",
      heading: "Open a pull request",
      confirm: "Open it",
      asks: "Your profile asks before pull requests.",
      title: "Release 2.5",
      body: null,
      repos: [
        { ...repo, name: "backend", source: "develop", target: "main" },
        { ...repo, name: "admin", source: null, target: null, commits: null, files: null, skipped: "develop and main are the same" },
      ],
      version: "a1b2",
      commands: ["gh pr create --base main --head develop (backend)"],
    };
    const asked = async () => {
      const plain = call.getMockImplementation() as (method: string, path: string) => unknown;
      call.mockImplementation(async (method: string, path: string) => {
        if (path.startsWith("/api/decisions/")) return {};
        const reply = (await plain(method, path)) as { chats?: { state: string }[] };
        if (path === "/api/projects/my-app/chats") reply.chats![0].state = "waiting";
        return reply;
      });
      await open();
      const decision = { id: 8, agent_id: "lead-1a2b", kind: "quick_action", question: "?", candidate: card };
      act(() => pushState({ ...STATE, decisions: [decision] }));
      return screen.findByRole("region", { name: "Open a pull request" });
    };

    it("says what runs where, in the turn that asks, with no bar over the chat", async () => {
      const shown = await asked();
      expect(shown.textContent).toContain("backenddevelop → main2 commits · 3 files");
      expect(shown.textContent).toContain("admin is skipped: develop and main are the same.");
      expect(shown.textContent).toContain("gh pr create --base main --head develop (backend)");
      expect(screen.queryByRole("region", { name: "Waiting on you" })).toBeNull();
    });

    it("does it once you confirm, or nothing", async () => {
      const shown = await asked();
      await userEvent.click(within(shown).getByRole("button", { name: "Open it" }));
      expect(call).toHaveBeenCalledWith("POST", "/api/decisions/8/answer", {
        answer: "Open it",
        version: "a1b2",
      });
      // Answered once: it leaves with the next live state.
      expect((within(shown).getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(true);
    });

    it("takes another title first", async () => {
      const shown = await asked();
      await userEvent.click(within(shown).getByRole("button", { name: "Change the title" }));
      const title = within(shown).getByRole("textbox", { name: "Title" });
      expect((within(shown).getByRole("button", { name: "Open it" }) as HTMLButtonElement).disabled).toBe(true);
      await userEvent.clear(title);
      await userEvent.type(title, "Release 2.6{Enter}");
      expect(call).toHaveBeenCalledWith("POST", "/api/decisions/8/title", { title: "Release 2.6" });
    });
  });

  describe("changes outside the code that wait for your OK", () => {
    const password = {
      heading: "Change sign-in",
      confirm: "Change it",
      asks: "Production always asks.",
      connection: "sign-in",
      environment: "production",
      tool: "set_policy",
      arguments: '{\n  "min_length": 10\n}',
      hidden: false,
      setting: "Shortest password",
      before: "8 characters",
      after: "10 characters",
      affects: "New passwords only.",
      version: "c3d4",
    };
    const text = `Answer billing questions first. ${"Link the invoice page. ".repeat(4)}End.`;
    const assistant = {
      ...password,
      heading: "Change assistant",
      connection: "assistant",
      environment: "test",
      asks: "You asked to be asked.",
      setting: "Instructions of **support-assistant**",
      before: null,
      after: text,
      affects: null,
      hidden: true,
    };
    const asked = async (...cards: object[]) => {
      const plain = call.getMockImplementation() as (method: string, path: string) => unknown;
      call.mockImplementation(async (method: string, path: string) => {
        if (path.startsWith("/api/decisions/")) return {};
        const reply = (await plain(method, path)) as { chats?: { state: string }[] };
        if (path === "/api/projects/my-app/chats") reply.chats![0].state = "waiting";
        return reply;
      });
      await open();
      const decisions = cards.map((candidate, n) => ({
        id: 8 + n,
        agent_id: "lead-1a2b",
        kind: "outside_change",
        question: "?",
        candidate,
      }));
      act(() => pushState({ ...STATE, decisions }));
      return screen.findByRole("region", { name: (cards[0] as { heading: string }).heading });
    };

    it("says where, what it is now and what it becomes, and opens the exact call", async () => {
      const shown = await asked(password, assistant);
      expect(within(shown).getByText("production")).toBeTruthy();
      expect(shown.textContent).toContain("SettingShortest passwordNow8 charactersAfter10 characters");
      expect(shown.textContent).toContain("AffectsNew passwords only.");
      const exact = shown.querySelector("details")!;
      expect(exact.open).toBe(false);
      expect(exact.textContent).toContain('set_policy\n{\n  "min_length": 10\n}');
      expect(screen.getByRole("region", { name: "Change assistant" })).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Waiting on you" })).toBeNull();
    });

    it("says how much more the call sets than the value it shows", async () => {
      const shown = await asked({ ...password, argument: "min_length", others: 2 });
      expect(within(shown).getByText("The exact call: sets min_length and 2 more values")).toBeTruthy();
    });

    it("says that the old text couldn't be read, and shows all of the new one", async () => {
      const shown = await asked(assistant);
      expect(within(shown).getByText("test")).toBeTruthy();
      expect(within(shown).getByText("support-assistant").tagName).toBe("STRONG");
      expect(shown.textContent).toContain("The old text couldn’t be read, so this can’t be put back for you.");
      expect(shown.textContent).toContain("What looks like a secret is hidden here.");
      expect(shown.textContent).not.toContain("End.");
      await userEvent.click(within(shown).getByRole("button", { name: "Show all of After" }));
      expect(shown.textContent).toContain("End.");
    });

    it("opens the call when the agent didn't say what it changes", async () => {
      const shown = await asked({ ...password, setting: null, before: null, after: null, affects: null });
      expect(shown.querySelector("details")!.open).toBe(true);
      expect(shown.textContent).toContain("The agent didn’t say what this changes: look at the call.");
    });

    it("confirms the card as you saw it, once", async () => {
      const shown = await asked(password);
      await userEvent.click(within(shown).getByRole("button", { name: "Change it" }));
      expect(call).toHaveBeenCalledWith("POST", "/api/decisions/8/answer", { answer: "Change it", version: "c3d4" });
      expect((within(shown).getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(true);
    });
  });

  it("draws an issue's card in the turn that asks, with no bar over the chat", async () => {
    const plain = call.getMockImplementation() as (method: string, path: string) => unknown;
    call.mockImplementation(async (method: string, path: string) => {
      const reply = (await plain(method, path)) as { chats?: { state: string }[] };
      if (path === "/api/projects/my-app/chats") reply.chats![0].state = "waiting";
      return reply;
    });
    await open();
    const where = { source: "github", name: "web", host: "GitHub", at: "github.com/my-org/web", public: false, labels: [] };
    const card = {
      action: "close", heading: "Close #12", confirm: "Close it", asks: "", where, version: "a1b2",
      issue: { label: "#12", title: "Login fails" }, title: null, body: null, labels: [], unlabel: [], issues: [],
    };
    const decision = { id: 8, agent_id: "lead-1a2b", kind: "issue_action", question: "?", candidate: card };
    act(() => pushState({ ...STATE, decisions: [decision] }));
    expect((await screen.findByRole("region", { name: "Close #12" })).closest("li")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Waiting on you" })).toBeNull();
  });

  it("says that the change is ready to test while the chat waits for your answer", async () => {
    const plain = call.getMockImplementation() as (method: string, path: string) => unknown;
    call.mockImplementation(async (method: string, path: string) => {
      const reply = (await plain(method, path)) as { chats?: { state: string }[] };
      if (path === "/api/projects/my-app/chats") reply.chats![0].state = "waiting";
      return reply;
    });
    await open();
    const ready = { chat: "lead-1a2b", project: "my-app", round: 4, since: null, preview: true, commits: "step" };
    act(() => pushState({ ...STATE, ready: [ready] }));
    const bar = await screen.findByRole("region", { name: "Ready to test" });
    expect(bar.textContent).toContain("chat/login");
    expect(screen.queryByRole("region", { name: "What happened" })).toBeNull();
    // The next step is to try it.
    const primary = within(bar).getAllByRole("button").filter((each) => each.dataset.variant === "primary");
    expect(primary.map((each) => each.textContent)).toEqual(["Test it"]);
    await userEvent.click(within(bar).getByRole("button", { name: "Something is off" }));
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message to Lead" }));
    await userEvent.click(within(bar).getByRole("button", { name: "Looks good" }));
    expect(call).toHaveBeenCalledWith("POST", `${CHAT}/looks-good`, { round: 4 });
  });

  it("asks for the run commands first while they are not confirmed", async () => {
    const plain = call.getMockImplementation() as (method: string, path: string) => unknown;
    call.mockImplementation(async (method: string, path: string) => {
      if (path.endsWith("/run-commands")) return { confirmed: false, commands: [{ repo: "", name: "web", command: "npm run dev", port: null }] };
      const reply = (await plain(method, path)) as { chats?: { state: string }[] };
      if (path === "/api/projects/my-app/chats") reply.chats![0].state = "waiting";
      return reply;
    });
    await open();
    const ready = { chat: "lead-1a2b", project: "my-app", round: 4, since: null, preview: true, commits: "step" };
    act(() => pushState({ ...STATE, ready: [ready] }));
    const bar = await screen.findByRole("region", { name: "Ready to test" });
    const run = await within(bar).findByRole("button", { name: "Run commands" });
    expect(run.dataset.variant).toBe("primary");
    expect(within(bar).queryByRole("button", { name: "Test it" })).toBeNull();
  });

  it("puts the cursor in the composer when the Preview sent you there", async () => {
    writeIn("lead-1a2b");
    await open();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message to Lead" }));
  });

  it("shows the plan you approved under the reply before it, and its text on asking", async () => {
    record.entries.splice(1, 0, entry(1.5, "reply", { ts: "2026-12-22T10:00:04+00:00", text: "Here is the plan." }));
    const run = workflowRun({
      steps: [
        { id: "approve-plan", kind: "gate", state: "done", current: false },
        { id: "build", kind: "agent", state: "running", current: true },
      ],
      rows: [
        runRow({ step: "approve-plan", outcome: "approved", agent: null, ended_at: "2026-12-22T10:00:05+00:00" }),
      ],
    });
    steps = { run };
    const log = await open();
    // It shows of a folded turn too.
    expect(await within(log).findByText("Plan")).toBeTruthy();
    await unfold(log);
    const card = (await screen.findByText("Plan")).closest(".plan-card") as HTMLElement;
    expect(card.closest("li")?.textContent).toContain("Here is the plan.");
    expect(card.textContent).toContain("· 1 step · 1 workerapproved by you");
    await userEvent.click(within(card).getByRole("button", { name: "Open" }));
    expect(await within(card).findByText("Fix the token")).toBeTruthy();
    await userEvent.click(within(card).getByRole("button", { name: "Close" }));
    expect(within(card).queryByText("Fix the token")).toBeNull();
  });

  it("has any other file you were asked to approve as a chip under the reply that brought it", async () => {
    record.entries.splice(1, 0, entry(1.5, "reply", { ts: "2026-12-22T10:00:04+00:00", text: "Spec written." }));
    steps = {
      run: workflowRun({
        steps: [{ id: "approve-spec", kind: "gate", state: "done", current: false, shows: "spec.md" }],
        rows: [runRow({ step: "approve-spec", outcome: "approved", agent: null, started_at: "2026-12-22T10:00:05+00:00" })],
      }),
    };
    const log = await open();
    expect(await within(log).findByRole("button", { name: "spec.md" })).toBeTruthy();
    await unfold(log);
    const chip = await screen.findByRole("button", { name: "spec.md" });
    expect(chip.closest("li")?.textContent).toContain("Spec written.");
    await userEvent.click(chip);
    expect(await screen.findByText("Refresh the token")).toBeTruthy();
  });

  it("changes the model of the lead from the composer", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: /^Runs with: claude · Opus/ }));
    // An older service has no profiles: there is no row for one.
    expect(screen.queryByRole("button", { name: /^Profile/ })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /^Model/ }));
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Sonnet" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/agents/lead-1a2b/model", { model: "sonnet" });
  });
});

describe("an agent's turn", () => {
  const turn = (log: HTMLElement, name: string) =>
    within(log).getByRole("listitem", { name: `${name}'s turn` });

  it("is open while it runs, and folds to its last message once it is over", async () => {
    const purpose = "Send the new event";
    const named = structuredClone(STATE);
    Object.assign(named.projects[0].agents[1], { purpose });
    window.openfleet.agentd.current = async () => named;
    const log = await open();
    const core = turn(log, "core");
    await waitFor(() => expect(core.textContent).toContain(purpose));
    expect(core.dataset.open).toBe("true");
    expect(core.querySelector(".turn-head")?.textContent).toMatch(/^CcoreWorkerSend the new eventworking/);

    record.entries.push(entry(12, "reply", { ...CORE, text: "Sent." }));
    const over = structuredClone(named);
    over.projects[0].agents[1].status = "done";
    act(() => pushState(over));
    await waitFor(() => expect(core.dataset.open).toBe("false"));
    expect(core.querySelector(".turn-last")?.textContent).toBe("Sent.1 file · last command failed");
    expect(turn(log, "Lead").textContent).toContain("Plans the task, splits it and checks the result");
  });

  it("does not fold under your pointer or focus, until you leave it or fold it", async () => {
    const log = await open();
    const core = turn(log, "core");
    const over = structuredClone(STATE);
    over.projects[0].agents[1].status = "done";
    await userEvent.hover(within(core).getByText("Run the tests"));
    act(() => pushState(over));
    await waitFor(() => expect(core.textContent).not.toContain("working"));
    expect(core.dataset.open).toBe("true");
    await userEvent.unhover(core);
    expect(core.dataset.open).toBe("false");

    act(() => pushState(structuredClone(STATE)));
    await waitFor(() => expect(core.dataset.open).toBe("true"));
    await userEvent.hover(core);
    act(() => pushState(structuredClone(over)));
    await waitFor(() => expect(core.textContent).not.toContain("working"));
    expect(core.dataset.open).toBe("true");
    await userEvent.click(within(core).getByRole("button", { name: "What core did" }));
    expect(core.dataset.open).toBe("false");
  });

  it("says a structured answer in a line when folded, and as its card when open", async () => {
    const answer = { data: { status: "done", summary: "The event is new." }, said: "" };
    record.entries.push(entry(12, "reply", { ...CORE, run_id: 7, answer }));
    record.entries.push(entry(13, "team", { ...CORE, author: "lead-1a2b", recipient: "core-3f2a", run_id: 8 }));
    const log = await open();
    const done = within(log).getAllByRole("listitem", { name: "core's turn" })[1];
    expect(done.querySelector(".turn-last")?.textContent).toBe("Done. The event is new.result");
    await userEvent.click(within(done).getByRole("button", { name: "What core did" }));
    expect(within(done).getByRole("region", { name: "Result" })).toBeTruthy();
  });

  it("can be the lead's only, and all fold and open at once, when the chat rests", async () => {
    await open();
    expect(screen.queryByRole("group", { name: "Showing" })).toBeNull(); // while they work
    cleanup();
    review = true;
    record.entries = record.entries.map((each) =>
      each.kind === "team" || each.kind === "message" ? each : { ...each, author: each.agent_id },
    );
    const rest = structuredClone(STATE);
    rest.projects[0].agents[1].status = "done";
    window.openfleet.agentd.current = async () => rest;
    const log = await open();
    const bar = await screen.findByRole("group", { name: "Showing" });
    expect(within(bar).getAllByRole("button").map((each) => each.textContent)).toEqual([
      ...["Everyone", "Lead only", "core", "Unfold all"],
    ]);
    await userEvent.click(within(bar).getByRole("button", { name: "Unfold all" }));
    expect(turn(log, "core").dataset.open).toBe("true");
    await userEvent.click(within(bar).getByRole("button", { name: "Fold all" }));
    expect(turn(log, "core").dataset.open).toBe("false");
    await userEvent.click(within(bar).getByRole("button", { name: "Lead only" }));
    expect(within(log).queryByRole("listitem", { name: "core's turn" })).toBeNull();
    expect(turn(log, "Lead")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Message to Lead" })).toBeTruthy();
  });

  it("names an agent that waits for those at work", async () => {
    const state = structuredClone(STATE);
    state.projects[0].agents.push(agent("rev-9d9d", { name: "review", parent_id: "lead-1a2b", status: "waiting" }));
    window.openfleet.agentd.current = async () => state;
    const plain = call.getMockImplementation() as (method: string, path: string) => unknown;
    const waiting = { agent_id: "rev-9d9d", name: "review", status: "waiting", steps: [], done: 0, total: 0, source: null };
    call.mockImplementation(async (method: string, path: string) =>
      path === `${CHAT}/checklists` ? { checklists: [...CHECKLISTS, waiting] } : plain(method, path),
    );
    const log = await open();
    expect(await within(log).findByText("review waits for core")).toBeTruthy();
  });
});

describe("the chat's workflow steps", () => {
  const list = () => within(progress()).findByRole("list", { name: "Steps of Three" });
  const stepsOf = (found: HTMLElement) =>
    within(found)
      .getAllByRole("listitem")
      .map((li) => [li.querySelector(".name")?.textContent, li.dataset.state, li.getAttribute("aria-current")]);

  it("says that a chat on Auto is picking its workflow, until it has one", async () => {
    workflow = null;
    await open();
    expect(within(progress()).getByText("Auto (picking)")).toBeTruthy();
    workflow = "solo";
    act(() => pushState(structuredClone(STATE)));
    expect(await within(progress()).findByText("Solo")).toBeTruthy();
    expect(screen.queryByText("Auto (picking)")).toBeNull();
  });

  it("shows the run itself over the conversation, for a workflow of the chat's own", async () => {
    workflow = "three";
    const run = workflowRun({ end: "merge", otherwise: "ask", rounds: 2 });
    run.steps = [
      { ...run.steps[0], role: "spec-writer", output: "spec.md", agents: [] },
      { ...run.steps[1], role: "builder", sub_roles: ["worker"], agents: ["core-3f2a"] },
      { id: "check", kind: "agent", state: "running", current: true, role: "approver", read_only: true },
    ];
    steps = { run };
    await open();
    const strip = within(await screen.findByRole("region", { name: "Run of Three" }));
    expect(screen.queryByRole("complementary", { name: "Progress" })).toBeNull();
    const card = (name: string) => strip.getByRole("group", { name });
    expect(card("Spec writer").textContent).toContain("doneOpusspec.md");
    expect(card("Builder").textContent).toContain("coreworker role");
    expect(card("Approver").textContent).toContain("workingseparate, read-only");
    expect(card("Approver").getAttribute("aria-current")).toBe("step");
    expect(strip.getByText("Merge into base branch")).toBeTruthy();
    expect(strip.getByText("if any rule fails, or after 2 rounds")).toBeTruthy();
    // An agent it started shows its own conversation, in place of the run.
    await userEvent.click(strip.getByRole("button", { name: "core" }));
    expect(screen.getByRole("complementary", { name: "About core" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Run of Three" })).toBeNull();
  });

  describe("with the room for two panes", () => {
    const pane = (name: string) => screen.queryByRole("complementary", { name: `Details: ${name}` });
    const strip = async () => within(await screen.findByRole("region", { name: "Run of Three" }));
    /** The build at work, or done with the lead at its check. */
    const at = (step: "build" | "check") => {
      const run = workflowRun();
      const building = step === "build";
      run.steps = [
        { ...run.steps[0], agents: [] },
        { ...run.steps[1], splits: true, state: building ? "running" : "done", current: building, agents: ["core-3f2a"] },
        { id: "check", kind: "agent", state: building ? "pending" : "running", current: !building },
      ];
      return { run };
    };
    beforeEach(() => {
      windowOf(1600);
      workflow = "three";
      did = { agents: [] };
    });

    it("has the details of the step at work, and of the next one in its turn", async () => {
      steps = at("build");
      await open();
      expect((await screen.findByRole("complementary", { name: "Details: Lead" })).textContent).toContain("Build");
      expect((await strip()).getByRole("button", { name: "Build" }).getAttribute("aria-pressed")).toBe("true");
      expect((await strip()).queryByRole("button", { name: "Check" })).toBeNull();
      steps = at("check");
      act(() => pushState(structuredClone(STATE)));
      await waitFor(() => expect(pane("Lead")!.querySelector("header")!.textContent).toContain("Check"));
    });

    it("has those of the step or the worker you pick, with its checklist, and the run stays", async () => {
      steps = at("check");
      await open();
      await userEvent.click((await strip()).getByRole("button", { name: "core" }));
      expect(pane("Lead")).toBeNull();
      expect(within(pane("core")!).getByText("Run the tests", { selector: ".checklist .text" })).toBeTruthy();
      expect(within(pane("core")!).getByLabelText("Changes to src/api/events.ts")).toBeTruthy();
      await userEvent.click((await strip()).getByRole("button", { name: "Spec" }));
      expect(pane("core")).toBeNull();
      expect(pane("Lead")!.querySelector("header")!.textContent).toContain("Spec");
    });

    it("has those of the step before a gate that waits on you", async () => {
      steps = { run: workflowRun() };
      await open();
      await waitFor(() => expect(pane("Lead")!.querySelector("header")!.textContent).toContain("Build"));
    });

    it("stays closed once you close it, until you pick", async () => {
      steps = at("build");
      await open();
      await userEvent.click(await screen.findByRole("button", { name: "Close Lead" }));
      steps = at("check");
      act(() => pushState(structuredClone(STATE)));
      const check = await (await strip()).findByRole("button", { name: "Check" });
      expect(pane("Lead")).toBeNull();
      await userEvent.click(check);
      expect(pane("Lead")).toBeTruthy();
    });

    it("has none at the design's width", async () => {
      windowOf(1440);
      steps = at("build");
      await open();
      const run = await strip();
      expect(pane("Lead")).toBeNull();
      expect(run.queryByRole("button", { name: "Build" })).toBeNull();
    });
  });

  it("gives a step the agent it was handed to, though that is named for its job", async () => {
    const named = structuredClone(STATE);
    Object.assign(named.projects[0].agents[1], { role: "approver", purpose: "Check the login" });
    window.openfleet.agentd.current = async () => named;
    workflow = "three";
    const run = workflowRun();
    run.steps[1] = { ...run.steps[1], role: "approver", agents: ["core-3f2a"] };
    steps = { run };
    await open();
    const strip = within(await screen.findByRole("region", { name: "Run of Three" }));
    expect(strip.getByRole("group", { name: "Approver" })).toBeTruthy();
    expect(strip.queryByRole("list", { name: "Agents it started" })).toBeNull();
  });

  it("shows a gate's card only while it waits on you", async () => {
    workflow = "three";
    steps = { run: workflowRun({ end: "pull_request" }) };
    await open();
    const strip = within(await screen.findByRole("region", { name: "Run of Three" }));
    expect(strip.getByRole("group", { name: "Your approval" }).textContent).toContain("waiting on you");
    expect(strip.queryByText("Ask you")).toBeNull();
  });

  it("shows where the chat is in its workflow, a gate while it waits, then its end", async () => {
    steps = { run: workflowRun({ end: "pull_request" }) };
    await open();
    expect(stepsOf(await list())).toEqual([
      ["Spec", "done", null],
      ["Build", "done", null],
      ["Review", "waiting", "step"],
      ["Land", "pending", null],
    ]);
    // A screen reader hears each step's state too.
    expect(within(await list()).getByText(": waiting on you")).toBeTruthy();
  });

  it("leaves a passed gate to the step before it", async () => {
    const run = workflowRun({ status: "done" });
    run.steps[2] = { ...run.steps[2], state: "done", current: false };
    steps = { run };
    await open();
    expect(stepsOf(await list()).map(([name]) => name)).toEqual(["Spec", "Build"]);
  });

  it("shows no steps for a chat without a run, or from an agentd without the run view", async () => {
    steps = { run: null };
    await open();
    expect(screen.queryByRole("list", { name: /^Steps of/ })).toBeNull();
    expect(progress().textContent).toContain("Workflow Default");
    cleanup();
    steps = undefined; // the route fails: the conversation still shows
    await open();
    expect(screen.queryByRole("list", { name: /^Steps of/ })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reads the steps again with each live state", async () => {
    steps = { run: workflowRun() };
    await open();
    await list();
    const run = workflowRun();
    run.steps[1] = { ...run.steps[1], state: "stopped" };
    steps = { run };
    act(() => pushState(structuredClone(STATE)));
    await waitFor(async () => expect(stepsOf(await list())[1]).toEqual(["Build", "stopped", null]));
  });
});

describe("the checks of the work", () => {
  const CHECKS = {
    id: 3,
    state: "running",
    attempt: 2,
    tries: 3,
    checks: [
      { name: "command", text: "pnpm test", state: "passed" },
      { name: "command", text: "pnpm lint", state: "failed" },
      { name: "preview", text: "", state: "unchecked" },
      { name: "review", text: "", state: "running" },
      { name: "owner", text: "", state: "pending" },
    ],
  };
  const listed = (panel: HTMLElement) =>
    within(within(panel).getByRole("region", { name: "Checks" }))
      .getAllByRole("listitem")
      .map((item) => [item.textContent, item.dataset.state]);

  it("shows each with how it stands, and which try it is", async () => {
    steps = { run: null, checks: CHECKS };
    await open();
    const panel = await screen.findByRole("complementary", { name: "Progress" });
    await waitFor(() =>
      expect(listed(panel)).toEqual([
        ["pnpm test", "done"],
        ["pnpm lintFailed", "failed"],
        ["Preview without errorsNot checked", "pending"],
        ["Review agent", "in_progress"],
        ["Your OK", "pending"],
      ]),
    );
    expect(within(panel).getByText("try 2 of 3")).toBeTruthy();
  });

  it("shows them in the card of the step at work, for a workflow of the chat's own", async () => {
    workflow = "three";
    const run = workflowRun();
    run.steps[1] = { ...run.steps[1], state: "running", current: true };
    run.steps[2] = { ...run.steps[2], state: "pending", current: false };
    steps = { run, checks: { ...CHECKS, attempt: 1 } };
    await open();
    const card = await screen.findByRole("group", { name: "Build" });
    expect(listed(card)).toHaveLength(5);
    expect(within(card).queryByText(/^try/)).toBeNull();
  });

  it("shows none when none ran", async () => {
    steps = { run: null, checks: null };
    await open();
    await screen.findByRole("complementary", { name: "Progress" });
    expect(screen.queryByRole("region", { name: "Checks" })).toBeNull();
  });
});

describe("a structured answer", () => {
  const DATA = { status: "done", commits: [{ hash: "abc1234", subject: "fix: the token" }] };
  const answered = (said = "") =>
    entry(12, "reply", {
      ...{ ...CORE, author: "core-3f2a", text: `${said}${JSON.stringify(DATA)}` },
      answer: { data: DATA, said },
    });

  it("is a card under what the worker said, with none of its JSON", async () => {
    record.entries.push(answered("All **done**."));
    const log = await open("lead-1a2b", "fix: the token");
    const reply = within(log).getByRole("listitem", { name: "core" });
    expect(within(reply).getByText("done").tagName).toBe("STRONG");
    expect(within(reply).getByRole("region", { name: "Result" }).textContent).toContain("Done");
    expect(reply.textContent).not.toContain("{");
  });

  it("may be a list", async () => {
    const data = [{ title: "Add the route" }];
    record.entries.push({ ...answered(), text: JSON.stringify(data), answer: { data, said: "" } });
    const log = await open("lead-1a2b", "Add the route");
    expect(within(log).getByRole("region", { name: "Result" }).textContent).not.toContain("{");
  });

  it("is only what the service says is one: other JSON stays as written", async () => {
    record.entries.push({ ...answered(), answer: null });
    const log = await open();
    expect(within(log).queryByRole("region", { name: "Result" })).toBeNull();
    expect(within(log).getByRole("listitem", { name: "core" }).textContent).toContain('{"status"');
  });

  const openCommit = vi.fn();
  async function clickCommit(state: typeof STATE) {
    openCommit.mockClear();
    record.entries.push(answered());
    window.openfleet.agentd.current = async () => state;
    selectAgent("lead-1a2b");
    render(
      <OpenCommitContext.Provider value={openCommit}>
        <ChatPanel />
      </OpenCommitContext.Provider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "abc1234 fix: the token" }));
  }

  it("opens a commit of it in the graph", async () => {
    await clickCommit(STATE);
    await waitFor(() => expect(openCommit).toHaveBeenCalledWith("abc1234", undefined));
  });

  it("opens it in the repository that has it, in a folder of several", async () => {
    const place = (name: string) => ({
      ...{ name, branch: "chat/login", base: "main", changed: true, added: 1, removed: 0 },
    });
    const state = structuredClone(STATE);
    Object.assign(state.projects[0], {
      git: false,
      repos: ["backend", "frontend"].map((name) => ({ name, path: `~/src/my-app/${name}`, branch: "main" })),
    });
    state.projects[0].agents[1].repos = [place("backend"), place("frontend")];
    window.openfleet.git.graph = async (_project, name) => {
      const read = graph();
      if (name === "frontend") read.commits[3].hash = `abc1234${"0".repeat(33)}`;
      return read;
    };
    await clickCommit(state);
    await waitFor(() => expect(openCommit).toHaveBeenCalledWith("abc1234", "frontend"));
  });

  it("links no commit in a folder without Git", async () => {
    const state = structuredClone(STATE);
    Object.assign(state.projects[0], { git: false });
    window.openfleet.agentd.current = async () => state;
    record.entries.push(answered());
    await open("lead-1a2b", "fix: the token");
    expect(screen.queryByRole("button", { name: /abc1234/ })).toBeNull();
  });
});

describe("in a folder of several repositories", () => {
  const repo = (name: string, fields: Partial<ChatRepo> = {}): ChatRepo => ({
    ...{ name, branch: "chat/login", added: 2, removed: 1, merged: false, edited_by: null, tests: null },
    ...fields,
  });
  const edit = (path: string, done: boolean) => ({
    ...{ path, change: "update", old_path: null, truncated: false, diff: null },
    ...{ added: done ? 2 : null, removed: done ? 1 : null },
  });

  beforeEach(() => {
    repos = [repo("backend", { tests: true }), repo("frontend", { edited_by: "core-3f2a" })];
    record.entries.push(
      entry(20, "edit", { ...CORE, ok: true, edits: [edit("backend/src/routes.rs", true)] }),
      entry(21, "edit", {
        ...{ ...CORE, ok: null, duration_ms: null },
        edits: [edit("frontend/src/Login.tsx", false)],
      }),
    );
  });

  it("names the repository before the path, in an edit and in what is being edited", async () => {
    const log = await open();
    expect(await within(log).findByText("backend · src/routes.rs")).toBeTruthy();
    expect(doing()).toEqual(["Editing frontend · src/Login.tsx"]);
  });

  it("counts the repositories beside the agents", async () => {
    await open();
    const panel = within(await screen.findByRole("complementary", { name: "Progress" }));
    expect(panel.getByText("2 agents")).toBeTruthy();
    expect(panel.getByText(/2 repos/)).toBeTruthy();
    expect(panel.getByRole("listitem", { name: "Lead" }).textContent).toContain("Waiting for core");
    expect(panel.getByRole("listitem", { name: "core" })).toBeTruthy();
  });

  it("offers to apply the folder's other files once the chat is in review", async () => {
    review = true;
    const row = (path: string) => ({ path, status: "A", added: 1, removed: 0 });
    const changes = asChangeList({
      files: [row("PLAN.md"), row("docs.md"), row("backend/src/routes.rs")],
      total: 3,
      repos: [{ name: "backend" }],
    });
    const refresh = vi.fn(async () => {});
    selectAgent("lead-1a2b");
    render(
      <ChangesContext.Provider
        value={{ owner: "lead-1a2b", changes, commits: null, error: null, refresh }}
      >
        <ChatPanel />
      </ChangesContext.Provider>,
    );
    const others = await screen.findByRole("group", { name: "Files outside any repo" });
    expect(others.textContent).toContain("2 notes in the folder, outside any repo: PLAN.md, docs.md");
    await userEvent.click(within(others).getByRole("button", { name: "Apply" }));
    expect(call).toHaveBeenCalledWith("POST", `${CHAT}/apply`, { confirm: false });
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });
});
