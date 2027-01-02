// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServiceStatus } from "../src/main/service";
import type { Checklist } from "../src/renderer/chat/record";
import { ChatList } from "../src/renderer/chats/ChatList";
import {
  type Across,
  ago,
  type ChatRepo,
  groupChats,
  type ListedChat,
  summary,
  teamOf,
  whereOf,
} from "../src/renderer/chats/list";
import { newChatShown } from "../src/renderer/chats/newChatStore";
import { asResults, foundLine, type Found } from "../src/renderer/chats/search";
import { RevealContext } from "../src/renderer/layout/reveal";
import { selectAgent, selectedAgent } from "../src/renderer/session/selection";
import { fakeDiagram } from "./fixtures/diagram";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { agent, live } from "./fixtures/live";
import { fakePreview } from "./fixtures/preview";
import { noRelease } from "./fixtures/release";
import { noForge } from "./fixtures/signIn";
import { fakeTerminal } from "./fixtures/terminal";

const RUNNING: ServiceStatus = {
  state: "running",
  port: 8790,
  version: "0.1.0",
  owned: true,
  pid: 42,
  error: null,
};

const chat = (id: string, title: string, state: string, more: Partial<ListedChat> = {}) =>
  ({ id, title, state, workflow: "default", agents: 1, ...more }) as ListedChat;

const checklist = (done: number, total: number): Checklist => ({
  agent_id: "lead-1a2b",
  name: "lead",
  status: "running",
  steps: [],
  done,
  total,
  source: "agent",
});

const WORKING = chat("lead-1a2b", "Fix the login", "working");
const WAITING = chat("lead-2b3c", "Add a queue", "waiting");
const REVIEW = chat("lead-3c4d", "Show the logo", "in_review", { agents: 3 });
const DONE = chat("lead-4d5e", "Fix a typo", "done", { marked_done: { at: null, how: "manual" } });

const AGENTS = [
  agent("lead-1a2b", { name: "lead", role: "lead" }),
  agent("core-3f2a", { name: "core", parent_id: "lead-1a2b", status: "running" }),
  agent("lead-2b3c", { name: "queue", role: "lead" }),
  agent("lead-3c4d", { name: "logo", role: "lead" }),
  agent("lead-4d5e", { name: "typo", role: "lead" }),
];
const DECISIONS = [{ id: 7, agent_id: "lead-2b3c", question: "The plan", kind: "plan" }];

describe("groupChats", () => {
  it("groups by state in the list's order, keeps the service's order, and skips empty groups", () => {
    const second = chat("lead-9f9f", "Second", "working");
    const groups = groupChats([DONE, WORKING, WAITING, second]);
    expect(groups.map((group) => [group.state.label, group.chats.map(({ id }) => id)])).toEqual([
      ["Working", ["lead-1a2b", "lead-9f9f"]],
      ["Waiting on you", ["lead-2b3c"]],
      ["Done", ["lead-4d5e"]],
    ]);
    expect(groupChats([])).toEqual([]);
  });

  it("shows a state it doesn't know by its name, last", () => {
    const groups = groupChats([chat("x-1a1a", "X", "paused"), DONE]);
    expect(groups.map((group) => group.state.label)).toEqual(["Done", "paused"]);
  });
});

describe("summary", () => {
  const says = (one: ListedChat, agents = AGENTS, decisions = [] as typeof DECISIONS) =>
    summary(one, agents, decisions);

  it("finds the team at any depth, and survives a cycle", () => {
    const deep = [...AGENTS, agent("sub-1b1b", { parent_id: "core-3f2a" })];
    expect(teamOf("lead-1a2b", deep).map(({ id }) => id)).toEqual([
      "lead-1a2b",
      "core-3f2a",
      "sub-1b1b",
    ]);
    const cycle = [agent("a-1", { parent_id: "b-1" }), agent("b-1", { parent_id: "a-1" })];
    expect(teamOf("a-1", cycle)).toHaveLength(2);
  });

  it("names who works, not the lead that waits for them, and the steps of all their checklists", () => {
    expect(says(WORKING)).toBe("core working");
    expect(summary(WORKING, AGENTS, [], [checklist(1, 2), checklist(2, 3)])).toBe(
      "core working · 3 of 5 steps",
    );
    const all = AGENTS.map((each) => ({ ...each, status: "running" as const }));
    expect(says(WORKING, all)).toBe("core working");
    const worker = (id: string) => agent(id, { parent_id: "lead-1a2b", status: "running" });
    expect(says(WORKING, [...all, worker("w-5a5a")])).toBe("core and w-5a5a working");
    expect(says(WORKING, [...all, worker("w-5a5a"), worker("w-6b6b")])).toBe("3 agents working");
    expect(says({ ...WORKING, marked_done: { at: null, how: "manual" } })).toBe(
      "core working · done once finished",
    );
  });

  it("says when nobody runs yet", () => {
    expect(says(WORKING, [agent("lead-1a2b", { queued_runs: 1 })])).toBe("Starting");
    expect(says(WORKING, [agent("lead-1a2b")])).toBe("Back to working");
  });

  it("says what waits on you", () => {
    expect(says(WAITING, AGENTS, DECISIONS)).toBe("Plan ready for review");
    const question = [{ id: 8, agent_id: "lead-2b3c", question: "Which store?\nDetails", kind: "" }];
    expect(says(WAITING, AGENTS, question)).toBe("Question for you");
    const change = { ...question[0], kind: "outside_change" };
    expect(says(WAITING, AGENTS, [change])).toBe("1 change needs your OK");
    expect(says(WAITING, AGENTS, [change, { ...change, id: 99 }])).toBe("2 changes need your OK");
    const issue = [{ id: 8, agent_id: "lead-2b3c", question: "New issue?", kind: "issue_action" }];
    expect(says(WAITING, AGENTS, issue)).toBe("An issue needs your OK");
    expect(says(WAITING)).toBe("Waits for your answer");
  });

  it("says that a change is ready to test, whatever state the chat is in", () => {
    for (const one of [WAITING, REVIEW]) {
      expect(summary(one, AGENTS, DECISIONS, [], 66, null, true)).toBe("Ready to test");
    }
  });

  it("names the repositories whose copy could not be set up, before what the lead asks", () => {
    const failed = (...names: string[]) => summary({ ...WAITING, setup_failed: names }, AGENTS, DECISIONS);
    expect(failed("frontend")).toBe("Setup failed in frontend");
    expect(failed("api", "web", "docs")).toBe("Setup failed in api, web and docs");
    expect(failed()).not.toContain("Setup");
  });

  it("says how a chat in review or done got there", () => {
    expect(says(REVIEW)).toBe("3 agents finished");
    expect(says({ ...REVIEW, agents: 1 })).toBe("Agent finished");
    expect(summary(REVIEW, AGENTS, [], [], 66)).toBe("PR #66 · agents finished");
    expect(says({ ...REVIEW, lead: { status: "failed" } })).toBe("The lead's last turn failed");
    expect(says(DONE)).toBe("You marked it done");
    expect(says({ ...DONE, marked_done: { at: null, how: "auto" } })).toBe(
      "Done by itself, left untouched",
    );
  });
});

describe("summary in a folder of several repositories", () => {
  const repo = (name: string, fields: Partial<ChatRepo> = {}): ChatRepo => ({
    ...{ name, branch: "chat/x", added: 1, removed: 0, merged: false, edited_by: null, tests: null },
    ...fields,
  });
  const says = (one: ListedChat, repos: ChatRepo[], pulls: Across["pulls"] = [], total = 2) =>
    summary({ ...one, repos }, AGENTS, [], [], null, { total, pulls });

  it("says who edits where, once an agent at work edited one last", () => {
    const mine = { edited_by: "core-3f2a" };
    expect(says(WORKING, [repo("backend", { tests: true }), repo("frontend", mine)])).toBe(
      "core editing · frontend",
    );
    expect(says(WORKING, [repo("backend", mine), repo("frontend", mine)])).toBe(
      "core editing · both repos",
    );
    // Tested since: it is not being edited.
    expect(says(WORKING, [repo("backend", { ...mine, tests: true })])).toBe("backend · tests pass");
    expect(says(WORKING, [repo("backend", { ...mine, tests: false })])).toBe("backend · tests fail");
    expect(says(WORKING, [])).toBe("core working");
  });

  it("says where a chat in review or done has its work", () => {
    const [back, front] = [repo("backend"), repo("frontend")];
    const pulls = [{ repo: "backend", number: 8 }, { repo: "frontend", number: 31 }];
    expect(says(REVIEW, [back, front], pulls)).toBe("both repos · PR #8, #31");
    expect(says(REVIEW, [front], [pulls[1]], 3)).toBe("frontend · PR #31");
    expect(says(REVIEW, [front])).toBe("3 agents finished");
    expect(says(DONE, [repo("backend", { merged: true })])).toBe("backend · merged");
    expect(says(DONE, [repo("backend", { merged: true }), front])).toBe("You marked it done");
    expect(says(DONE, [])).toBe("Answered, no changes");
    expect(says({ ...DONE, copy: { changed: true } }, [])).toBe("You marked it done");
    const alike = [{ repo: "backend", number: 8 }, { repo: "frontend", number: 8 }];
    expect(says(REVIEW, [back, front], alike)).toBe("both repos · PR backend #8, frontend #8");
    const three = [back, repo("docs"), front];
    expect(whereOf(three, 3)).toBe("all 3 repos");
    expect(whereOf(three, 4)).toBe("backend, docs and frontend");
  });
});

describe("times", () => {
  it("says when in a word", () => {
    const now = Date.UTC(2026, 11, 22, 12);
    const at = (minutes: number) => ago(new Date(now - minutes * 60_000).toISOString(), now);
    expect([at(0), at(4), at(125)]).toEqual(["now", "4m", "2h"]);
    expect([at(24 * 60), at(3 * 24 * 60)]).toEqual(["1d", "3d"]);
    expect(at(4 * 24 * 60)).toMatch(/^\D+$/);
    expect(at(30 * 24 * 60)).toMatch(/\d/);
    expect(ago("")).toBe("");
  });

});

describe("ChatList", () => {
  let listed: ListedChat[];
  let snoozed: ListedChat[];
  let archived: ListedChat[];
  let reply: (path: string, body: unknown) => unknown;
  let search: (query: string) => unknown;
  let call: ReturnType<typeof vi.fn>;
  let reveal: ReturnType<typeof vi.fn<(tab: string) => void>>;
  let pushStatus: (status: ServiceStatus) => void;

  const CHATS = "/api/projects/my-app/chats";
  const posts = () =>
    call.mock.calls.filter(([method]) => method === "POST").map(([, path, body]) => [path, body]);

  beforeEach(() => {
    listed = [WORKING, WAITING, REVIEW, DONE];
    snoozed = [];
    archived = [];
    reply = () => ({});
    search = () => ({ results: [] });
    call = vi.fn(async (method: string, path: string, body: unknown) => {
      if (method === "POST") return reply(path, body);
      if (path.startsWith(`${CHATS}/search?q=`)) {
        return search(decodeURIComponent(path.slice(`${CHATS}/search?q=`.length)));
      }
      if (path === CHATS) return { chats: listed };
      if (path === `${CHATS}?snoozed=1`) return { chats: snoozed };
      if (path === `${CHATS}?archived=1`) return { chats: archived };
      if (path === `${CHATS}/lead-1a2b/checklists`) return { checklists: [checklist(3, 5)] };
      if (path.startsWith("/api/workflows")) return { workflows: [] };
      throw new Error(`no reply for ${path}`);
    });
    reveal = vi.fn<(tab: string) => void>();
    window.openfleet = {
      folder: fakeFolder(),
      release: noRelease(),
      forge: noForge(),
      dictation: fakeDictation().api,
    diagram: fakeDiagram(),
      issues: noIssues(),
      service: {
        status: async () => RUNNING,
        onStatus: (callback) => {
          pushStatus = callback;
          return () => {};
        },
      },
      appearance: { load: async () => null, save: async () => {}, onChanged: () => () => {} },
      layout: { load: async () => null, save: async () => {} },
      agentd: {
        call: call as unknown as typeof window.openfleet.agentd.call,
        current: async () => live(AGENTS, { decisions: DECISIONS }),
        onState: () => () => {},
        watchEvents: () => () => {},
        watchChat: () => () => {},
      },
      terminal: fakeTerminal().api,
      git: noGit(),
      preview: fakePreview().api,
    };
  });

  afterEach(cleanup);

  async function show() {
    render(
      <RevealContext.Provider value={reveal}>
        <ChatList />
      </RevealContext.Provider>,
    );
    await screen.findByRole("button", { name: "New chat" });
    await waitFor(() => expect(screen.queryByText("Reading the chats…")).toBeNull());
  }
  const list = (name: string) => within(screen.getByRole("list", { name }));
  const rowOf = (title: string) => screen.getByText(title).closest("li")!;
  async function choose(title: string, item: string) {
    await userEvent.click(screen.getByRole("button", { name: `Actions for ${title}` }));
    await userEvent.click(screen.getByRole("menuitem", { name: item }));
  }
  const itemsOf = async (title: string) => {
    await userEvent.click(screen.getByRole("button", { name: `Actions for ${title}` }));
    const items = screen.getAllByRole("menuitem").map((each) => each.firstChild?.textContent);
    await userEvent.keyboard("{Escape}");
    return items;
  };

  it("lists the chats by state, each with its dot and its line", async () => {
    await show();
    expect(screen.getAllByRole("heading", { level: 2 }).map((each) => each.textContent)).toEqual([
      "Working",
      "Waiting on you",
      "In review",
      "Done",
    ]);
    expect(await list("Working").findByText("core working · 3 of 5 steps")).toBeTruthy();
    expect(list("Waiting on you").getByText("Plan ready for review")).toBeTruthy();
    expect(list("In review").getByText("3 agents finished")).toBeTruthy();
    expect(within(rowOf("Fix a typo")).getByTitle("Done").dataset.tone).toBe("done");
    expect(screen.queryByRole("button", { name: /^Snoozed/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Archive" })).toBeTruthy();
  });

  it("opens a chat, and marks it as the open one", async () => {
    await show();
    await userEvent.click(screen.getByRole("button", { name: /Show the logo.*finished/ }));
    expect(selectedAgent()).toBe("lead-3c4d");
    expect(reveal).toHaveBeenCalledWith("chat");
    const current = () => document.querySelector('[aria-current="true"]')?.textContent;
    expect(current()).toContain("Show the logo");
    // A worker opened elsewhere marks the chat it is in.
    act(() => selectAgent("core-3f2a"));
    expect(current()).toContain("Fix the login");
  });

  it("lists the agents outside any chat under the chats, and opens one", async () => {
    archived = [chat("lead-9a9a", "An old one", "done", { archived: true })];
    window.openfleet.agentd.current = async () =>
      live(
        [
          ...AGENTS,
          agent("builder-6f6f", { name: "builder", paused_by_user: true }),
          agent("main-7a7a", { name: "main", role: "lead", parent_id: "orchestrator" }),
          agent("helper-8b8b", { name: "helper", parent_id: "main-7a7a" }),
          // Still at work under an archived chat's lead: in that chat.
          agent("late-5c5c", { name: "late", parent_id: "lead-9a9a" }),
        ],
        { decisions: [{ id: 9, agent_id: "helper-8b8b", state: "open" }] },
      );
    await show();
    const outside = within(await screen.findByRole("list", { name: "Outside chats" }));
    expect(outside.getAllByRole("listitem").map((each) => each.textContent)).toEqual([
      "builderTaken over",
      "mainWaiting on you",
    ]);
    await userEvent.click(outside.getByRole("button", { name: /main/ }));
    expect(selectedAgent()).toBe("main-7a7a");
    expect(reveal).toHaveBeenCalledWith("chat");
    const current = () => document.querySelector('[aria-current="true"]')?.textContent;
    expect(current()).toContain("main");
    // One below it marks its row.
    act(() => selectAgent("helper-8b8b"));
    expect(current()).toContain("main");
  });

  it("has no such list when every agent is in a chat", async () => {
    await show();
    await waitFor(() => expect(call).toHaveBeenCalledWith("GET", `${CHATS}?archived=1`));
    expect(screen.queryByRole("list", { name: "Outside chats" })).toBeNull();
  });

  it("renames a chat, and reads the list again", async () => {
    await show();
    await choose("Show the logo", "Rename");
    const title = within(screen.getByRole("dialog", { name: "Rename chat" })).getByLabelText("Title");
    expect(document.activeElement).toBe(title);
    await userEvent.clear(title);
    expect((screen.getByRole("button", { name: "Rename" }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(title, "Show both logos");
    listed = [WORKING, { ...REVIEW, title: "Show both logos" }];
    await userEvent.keyboard("{Enter}");
    expect(await screen.findByText("Show both logos")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(posts()).toEqual([[`${CHATS}/lead-3c4d/rename`, { title: "Show both logos" }]]);
  });

  it("keeps the rename open with what the service refused", async () => {
    reply = () => {
      throw new Error("a chat's title has at most 200 characters");
    };
    await show();
    await choose("Show the logo", "Rename");
    await userEvent.click(screen.getByRole("button", { name: "Rename" }));
    const dialog = within(screen.getByRole("dialog"));
    expect((await dialog.findByRole("alert")).textContent).toContain("at most 200 characters");
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("archives a chat, which then is at the foot, and restores it", async () => {
    reply = () => {
      listed = [WORKING];
      archived = [{ ...REVIEW, archived: true }];
      return { archived: "lead-3c4d" };
    };
    await show();
    await choose("Show the logo", "Archive");
    await userEvent.click(await screen.findByRole("button", { name: "Archive 1" }));
    expect(list("Archive").getByText("Show the logo")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "In review" })).toBeNull();
    expect(await itemsOf("Show the logo")).toEqual(["Restore", "Rename", "Delete chat…"]);
    reply = () => {
      listed = [WORKING, REVIEW];
      archived = [];
      return {};
    };
    await choose("Show the logo", "Restore");
    // The archive stays open, for its search, until it is closed.
    expect(await screen.findByText("No archived chats.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Archive" }));
    expect(list("In review").getByText("Show the logo")).toBeTruthy();
    expect(posts()).toEqual([
      [`${CHATS}/lead-3c4d/archive`, {}],
      ["/api/agents/lead-3c4d/restore", {}],
    ]);
  });

  it("asks before it archives work that is not merged", async () => {
    reply = (_path, body) =>
      (body as { confirm?: boolean }).confirm ? {} : { confirm: "lead-3c4d has 2 unmerged commits" };
    await show();
    await choose("Show the logo", "Archive");
    const dialog = await screen.findByRole("dialog", { name: "Archive chat?" });
    expect(dialog.textContent).toContain("lead-3c4d has 2 unmerged commits.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Archive anyway" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts().at(-1)).toEqual([`${CHATS}/lead-3c4d/archive`, { confirm: true }]);
  });

  it("deletes only after a yes", async () => {
    reply = (_path, body) =>
      (body as { confirm?: boolean }).confirm
        ? {}
        : { confirm: "This deletes 'Fix a typo' for good: its record." };
    await show();
    await choose("Fix a typo", "Delete chat…");
    let dialog = await screen.findByRole("dialog", { name: "Delete chat?" });
    expect(dialog.textContent).toContain("for good: its record.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(posts()).toHaveLength(1);
    await choose("Fix a typo", "Delete chat…");
    dialog = await screen.findByRole("dialog", { name: "Delete chat?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(posts().at(-1)?.[1]).toEqual({ confirm: true }));
  });

  it.each([
    ["Stop them", "stop"],
    ["Let them finish", "wait"],
  ])("marks a chat done with agents at work: %s", async (button, running) => {
    reply = (_path, body) =>
      (body as { running?: string }).running ? {} : { confirm: "still working: core-3f2a" };
    await show();
    await choose("Fix the login", "Mark done");
    const dialog = await screen.findByRole("dialog", { name: "Mark done?" });
    expect(dialog.textContent).toContain("Still working: core-3f2a.");
    await userEvent.click(within(dialog).getByRole("button", { name: button }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts().at(-1)).toEqual([`${CHATS}/lead-1a2b/done`, { running }]);
  });

  it("marks the open chat done with ⌘D, but not under a dialog", async () => {
    await show();
    act(() => selectAgent("lead-3c4d"));
    fireEvent.keyDown(window, { key: "d", metaKey: true });
    await waitFor(() => expect(posts()).toEqual([[`${CHATS}/lead-3c4d/done`, {}]]));
    fireEvent.keyDown(window, { key: "d", ctrlKey: true });
    act(() => selectAgent("lead-4d5e"));
    fireEvent.keyDown(window, { key: "d", metaKey: true });
    act(() => selectAgent("lead-3c4d"));
    await choose("Show the logo", "Rename");
    fireEvent.keyDown(window, { key: "d", metaKey: true });
    expect(posts()).toHaveLength(1);
  });

  it("offers what applies to the state", async () => {
    await show();
    const common = ["Snooze for a week", "Rename", "Archive", "Delete chat…"];
    expect(await itemsOf("Fix the login")).toEqual(["Mark done", ...common]);
    expect(await itemsOf("Show the logo")).toEqual(["Mark done", "Back to working", ...common]);
    expect(await itemsOf("Fix a typo")).toEqual(["Back to working", ...common]);
    await choose("Fix a typo", "Back to working");
    expect(posts()).toEqual([[`${CHATS}/lead-4d5e/working`, {}]]);
  });

  it("snoozes for a week, and ends a snooze", async () => {
    reply = () => {
      snoozed = [{ ...REVIEW, snoozed_until: "2999-01-31T00:00:00+00:00" }];
      listed = [WORKING];
      return {};
    };
    await show();
    await choose("Show the logo", "Snooze for a week");
    await userEvent.click(await screen.findByRole("button", { name: "Snoozed 1" }));
    expect(list("Snoozed").getByText(/^In review · until .*2999/)).toBeTruthy();
    reply = () => ({});
    await choose("Show the logo", "End snooze");
    expect(posts()).toEqual([
      [`${CHATS}/lead-3c4d/snooze`, {}],
      [`${CHATS}/lead-3c4d/snooze`, { until: null }],
    ]);
  });

  it("says the open pull request of a chat in review", async () => {
    listed = [{ ...REVIEW, branch: "chat/logo" }];
    window.openfleet.git.pulls = async () => ({
      ok: true,
      host: "github.com",
      pulls: [
        { branch: "chat/logo", number: 66, title: "Logo", url: "", draft: false, checks: "none", unresolved: 0, review: null },
      ],
    });
    await show();
    expect(await screen.findByText("PR #66 · agents finished")).toBeTruthy();
  });

  it("opens the menu with a right-click, and says on the row what was refused", async () => {
    reply = () => {
      throw new Error("the chat waits for your answer: answer or withdraw it first");
    };
    await show();
    fireEvent.contextMenu(screen.getByRole("button", { name: /Add a queue.*Plan ready/ }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Mark done" }));
    expect((await within(rowOf("Add a queue")).findByRole("alert")).textContent).toContain(
      "waits for your answer",
    );
  });

  it("reads again when the window comes to the front", async () => {
    await show();
    listed = [chat("lead-5e6f", "Back from a snooze", "in_review")];
    fireEvent.focus(window);
    expect(await screen.findByText("Back from a snooze")).toBeTruthy();
  });

  it("says when there are no chats, and when they can't be read", async () => {
    listed = [];
    await show();
    expect(screen.queryByText("Reading the chats…")).toBeNull();
    expect(screen.queryByRole("list", { name: "Working" })).toBeNull();
    expect(screen.getByRole("button", { name: "New chat" })).toHaveProperty("disabled", false);
    cleanup();
    call.mockRejectedValue(new Error("agentd is not reachable"));
    render(<ChatList />);
    expect((await screen.findByRole("alert")).textContent).toBe("agentd is not reachable");
  });

  it("starts no chat before the folder's project is there", async () => {
    window.openfleet.agentd.current = async () => live([], { projects: [] });
    render(<ChatList />);
    const button = await screen.findByRole("button", { name: "New chat" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it("starts a chat only while the service runs", async () => {
    await show();
    const button = screen.getByRole("button", { name: "New chat" });
    expect(button.getAttribute("aria-keyshortcuts")).toBe("Control+N");
    await userEvent.click(button);
    expect(newChatShown()).toEqual({ issue: null, workflow: null, branch: null, repo: null });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    act(() => selectAgent("lead-1a2b"));
    expect(newChatShown()).toBeNull();
    act(() => pushStatus({ ...RUNNING, state: "restarting" }));
    expect((screen.getByRole("button", { name: "New chat" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/may be out of date/)).toBeTruthy();
  });

  describe("search", () => {
    const LOGIN = chat("lead-6f7a", "The login form", "done", { archived: true });
    const searches = () =>
      call.mock.calls
        .map(([, path]) => path as string)
        .filter((path) => path.startsWith(`${CHATS}/search`));
    const box = () => screen.getByRole("searchbox", { name: "Search chats" });

    it("finds chats by their record, archived ones too, in place of the list", async () => {
      archived = [LOGIN];
      search = () => ({
        results: [
          { chat: WORKING, count: 0, matches: [] },
          { chat: { ...REVIEW, snoozed_until: "2999-01-31" }, count: 0, matches: [] },
          {
            chat: LOGIN,
            count: 2,
            matches: [{ id: 9, agent_id: "lead-6f7a", kind: "reply", snippet: "…the login token" }],
          },
        ],
      });
      await show();
      await userEvent.click(screen.getByRole("button", { name: /^Archive/ }));
      await userEvent.type(box(), "login token");
      await screen.findByRole("list", { name: "Search results" });
      expect(screen.getByRole("heading", { name: "3 chats" })).toBeTruthy();
      expect(rowOf("Fix the login").textContent).toContain("In the title");
      expect(rowOf("Show the logo").textContent).toContain("Snoozed · In the title");
      const archivedRow = rowOf("The login form");
      expect(archivedRow.textContent).toContain("Archived · …the login token · 2 matches");
      expect(screen.queryByRole("list", { name: "Working" })).toBeNull();
      // Asked once the keys stopped, not with each one.
      expect(searches()).toEqual([`${CHATS}/search?q=login%20token`]);

      await userEvent.click(within(archivedRow).getByRole("button"));
      expect(selectedAgent()).toBe("lead-6f7a");
      expect(reveal).toHaveBeenCalledWith("chat");
      expect(document.querySelector('[aria-current="true"]')?.textContent).toContain(
        "The login form",
      );
    });

    it("says when no chat holds the words, and Escape brings the list back", async () => {
      await show();
      await userEvent.click(screen.getByRole("button", { name: /^Archive/ }));
      await userEvent.type(box(), "nowhere");
      expect(await screen.findByText("No chat holds “nowhere”.")).toBeTruthy();
      await userEvent.keyboard("{Escape}");
      expect((box() as HTMLInputElement).value).toBe("");
      await userEvent.keyboard("{Escape}");
      expect(screen.getByRole("list", { name: "Working" })).toBeTruthy();
    });

    it("says why a search failed", async () => {
      search = () => {
        throw new Error("agentd is not reachable");
      };
      await show();
      await userEvent.click(screen.getByRole("button", { name: /^Archive/ }));
      await userEvent.type(box(), "login");
      expect((await screen.findByRole("alert")).textContent).toBe("agentd is not reachable");
      search = () => ({ results: [] });
      await userEvent.type(box(), "s");
      expect(await screen.findByText("No chat holds “logins”.")).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("searches nothing for blanks", async () => {
      await show();
      await userEvent.click(screen.getByRole("button", { name: /^Archive/ }));
      await userEvent.type(box(), "   ");
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(searches()).toEqual([]);
    });
  });
});

describe("asResults and foundLine", () => {
  it("keeps the results with a chat and the matches with a snippet", () => {
    const found = asResults({
      results: [
        { chat: WORKING, count: 3, matches: [{ id: 1, snippet: "a" }, { id: 2 }, null] },
        { chat: { title: "no id" }, count: 1, matches: [] },
        "junk",
        { chat: DONE },
      ],
    });
    expect(found?.map(({ chat, count, matches }) => [chat.id, count, matches.length])).toEqual([
      ["lead-1a2b", 3, 1],
      ["lead-4d5e", 0, 0],
    ]);
    expect(asResults({ chats: [] })).toBeNull();
  });

  it("says where the words are", () => {
    const found = (count: number, snippets: string[]): Found => ({
      chat: WORKING,
      count,
      matches: snippets.map((snippet, id) => ({
        id,
        agent_id: "",
        kind: "",
        author: "",
        ts: "",
        snippet,
      })),
    });
    expect(foundLine(found(0, []))).toBe("In the title");
    expect(foundLine(found(1, ["the token"]))).toBe("the token");
    expect(foundLine(found(5, ["the token", "older"]))).toBe("the token · 5 matches");
  });
});
