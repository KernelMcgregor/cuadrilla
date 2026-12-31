// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { allowed } from "../src/main/agentd";
import type { ServiceStatus } from "../src/main/service";
import { FOLLOW_MS } from "../src/renderer/chats/api";
import type { TabId } from "../src/renderer/layout/model";
import { OpenCommitContext, RevealContext } from "../src/renderer/layout/reveal";
import { offerAttachment, takeOffered } from "../src/renderer/session/offered";
import { selectAgent, selectedAgent } from "../src/renderer/session/selection";
import type { LiveState } from "../src/renderer/tasks/state";
import {
  agentOfFile,
  chatIdOf,
  gathered,
  looks,
  members,
  shownName,
  ownsLabel,
  treeLines,
  type TeamMessage,
} from "../src/renderer/team/team";
import { TeamPanel } from "../src/renderer/team/TeamPanel";
import { facts, inAll, places, worked, type AgentWork } from "../src/renderer/team/work";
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

const LEAD = "lead-1a2b";
const CORE = "core-3f2a";
const UI = "ui-5e6f";

const said = (
  id: number,
  sender_id: string,
  recipient_id: string,
  body: string,
  fields: Partial<TeamMessage> = {},
): TeamMessage => ({
  id,
  sender_id,
  recipient_id,
  body,
  attachment_path: null,
  mode: "queued",
  contract: false,
  created_at: `2026-12-22T14:0${id}:00+00:00`,
  delivered_at: "2026-12-22T14:30:00+00:00",
  withdrawn_at: null,
  ...fields,
});

const list = (agent_id: string, name: string, status: string, steps: [string, string][] = []) => ({
  agent_id,
  name,
  status,
  steps: steps.map(([text, state]) => ({ text, state })),
  done: steps.filter(([, state]) => state === "done").length,
  total: steps.length,
  source: steps.length > 0 ? "agent" : null,
});

const did = (agent_id: string, fields: Partial<AgentWork> = {}): AgentWork => ({
  agent_id,
  role: "worker",
  parent_id: null,
  owned_paths: null,
  repos: [],
  brief: null,
  result: null,
  commits: [],
  files: [],
  worked_seconds: 0,
  cost_usd: null,
  ...fields,
});

const STATE = live([
  agent(LEAD, { name: "lead", role: "lead", model: "opus", owned_paths: null }),
  agent(CORE, {
    name: "core",
    parent_id: LEAD,
    status: "running",
    owned_paths: ["src/api/**", "src/db.ts"],
  }),
  agent(UI, { name: "ui", parent_id: CORE, owned_paths: [] }),
  agent("other-9c9c", { name: "other", role: "lead" }),
]);

let call: ReturnType<typeof vi.fn>;
let checklists: ReturnType<typeof list>[];
let messages: Record<string, TeamMessage[]>;
let record: object[];
let work: object[];
let pushState: (state: unknown) => void;
const openCommit = vi.fn();
let reveal: ReturnType<typeof vi.fn<(id: TabId) => void>>;

beforeEach(() => {
  checklists = [
    list(LEAD, "lead", "done"),
    list(CORE, "core", "running", [
      ["Change the event", "done"],
      ["Run the tests", "in_progress"],
    ]),
    list(UI, "ui", "done", [["Draw it", "done"]]),
    list("docs-7a7a", "docs", "done"),
  ];
  messages = {
    [LEAD]: [
      said(1, LEAD, CORE, "take the API"),
      said(3, CORE, LEAD, "LoginChanged { id, at }", {
        contract: true,
        attachment_path: ".agents/notes/event.md",
      }),
      said(4, CORE, LEAD, "never mind", { withdrawn_at: "2026-12-22T14:05:00+00:00" }),
    ],
    [CORE]: [said(2, UI, CORE, "which event?", { mode: "blocking", delivered_at: null })],
  };
  reveal = vi.fn<(id: TabId) => void>();
  record = [];
  work = [
    did(LEAD, { brief: "Make login work", cost_usd: 0.4, worked_seconds: 120 }),
    did(CORE, {
      parent_id: LEAD,
      brief: "Take the API.\nTest it.",
      result: {
        status: "done",
        text: null,
        answer: { data: { status: "done", summary: "Login works.", commits: [{ hash: "abc1234", subject: "Fix login" }] }, said: "" },
        error: null,
      },
      commits: [
        { sha: "abc1234def", subject: "Fix login", repo: null },
        { sha: "fff9999aaa", subject: "Test login", repo: null },
      ],
      files: [
        { path: "src/api/login.ts", added: 12, removed: 3 },
        { path: "gen.ts", added: null, removed: null },
      ],
      worked_seconds: 840,
      cost_usd: 0.6,
    }),
    did(UI, { parent_id: CORE }),
  ];
  call = vi.fn(async (method: string, path: string) => {
    // The main process refuses what it doesn't list.
    if (!allowed(method, path)) throw new Error(`not allowed: ${method} ${path}`);
    if (method === "POST") return {};
    if (path === `/api/projects/my-app/chats/${LEAD}/record`) return { entries: record, more: false };
    if (path === `/api/projects/my-app/chats/${LEAD}/checklists`) {
      return { checklists: structuredClone(checklists) };
    }
    if (path === `/api/projects/my-app/chats/${LEAD}/team`) return { agents: structuredClone(work) };
    const lead = /^\/api\/teams\/(.+)\/messages$/.exec(path)?.[1];
    if (lead) return { lead_id: lead, messages: structuredClone(messages[lead] ?? []) };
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
      watchChat: () => () => {},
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

/** Shows the tab, with the details of the worker at work. */
async function show(id = LEAD) {
  selectAgent(id);
  render(
    <RevealContext.Provider value={reveal}>
      <OpenCommitContext.Provider value={openCommit}>
        <TeamPanel />
      </OpenCommitContext.Provider>
    </RevealContext.Provider>,
  );
  await waitFor(() => expect(document.querySelector(".roster-sum")).not.toBeNull());
}

const details = (name: string) => within(screen.getByRole("article", { name }));
const pick = async (name: string) => {
  await userEvent.click(card(name).querySelector("button.member-name")!);
  return details(name);
};

/** The same, with every message of the chat. */
async function open(id = LEAD) {
  await show(id);
  await userEvent.click(await screen.findByRole("button", { name: "All messages" }));
  const log = await screen.findByRole("list", { name: "Messages" });
  await within(log).findByText("take the API");
  return log;
}

const roster = () => within(screen.getByRole("region", { name: "Agents of this chat" }));
const card = (name: string) => roster().getByRole("listitem", { name });

describe("the chat's team", () => {
  const agents = STATE.projects[0].agents;

  it("calls a chat's lead Lead, not by its name, which is made from the task's text", () => {
    const slug = { name: "so-i-have-like-multiple-odds", role: "lead", title: null };
    expect(shownName({ ...slug, id: LEAD }, LEAD)).toBe("Lead");
    expect(shownName({ ...slug, id: LEAD, title: "So I have" }, "another")).toBe("Lead");
    // A lead below it leads a part of the task, and an agent on top may lead nothing.
    expect(shownName({ ...slug, id: "sub-1a1a", name: "backend" }, LEAD)).toBe("backend");
    expect(shownName({ id: "a", name: "helper", role: "worker" }, "a")).toBe("helper");
    const archived = members(LEAD, [], [list(LEAD, slug.name, "done")]);
    expect(archived.map((each) => each.name)).toEqual(["Lead"]);
  });

  it("is the lead's, whichever of its agents is picked", () => {
    expect(chatIdOf(UI, agents)).toBe(LEAD);
    expect(chatIdOf(LEAD, agents)).toBe(LEAD);
    expect(chatIdOf("gone-0000", agents)).toBe("gone-0000");
  });

  it("ends in a cycle of parents", () => {
    const cycle = [agent("a", { parent_id: "b" }), agent("b", { parent_id: "a" })];
    expect(["a", "b"]).toContain(chatIdOf("a", cycle));
    expect(members("a", cycle, []).map((each) => each.id)).toEqual(["a", "b"]);
  });
});

describe("whose a file is", () => {
  const shared = [
    agent(LEAD, { cwd: "/work/chat", owned_paths: null }),
    agent(CORE, { cwd: "/work/chat", owned_paths: ["src/api/**", "!src/api/gen/**", "db"] }),
    agent(UI, { cwd: "/work/chat", owned_paths: ["src/api/views", "src/*.css"] }),
    agent("far-7b7b", { cwd: "/work/far", owned_paths: ["docs"] }),
  ];
  it.each([
    ["src/api/login.ts", CORE],
    ["db/schema.sql", CORE],
    ["dbx.ts", LEAD],
    // Left out of core's; nobody else's.
    ["src/api/gen/types.ts", LEAD],
    // The closer of two.
    ["src/api/views/list.ts", UI],
    ["src/main.css", UI],
    ["src/deep/main.css", LEAD],
    // Owned by an agent, but in another worktree.
    ["docs/usage.md", LEAD],
  ])("%s", (path, id) => {
    expect(agentOfFile(path, LEAD, shared)).toBe(id);
  });

  it("is the worktree's agent when the live state doesn't have it", () => {
    expect(agentOfFile("db/schema.sql", "gone-0000", shared)).toBe("gone-0000");
  });

  it("is said in words", () => {
    expect(ownsLabel(["src-ui/src/**", "!src-ui/src/model/**"], false)).toBe(
      "src-ui/src/** except model/",
    );
    expect(ownsLabel(["src/api", "!docs/**"], false)).toBe("src/api except docs/");
    expect(ownsLabel(null, true)).toBe("owns shared files");
    expect(ownsLabel(null, false)).toBe("any file");
    expect(ownsLabel(undefined, false)).toBeNull();
  });
});

describe("the roster's looks", () => {
  it("gives numbered workers their number's colour, and the others those left", () => {
    const named = ["lead", "spec", "w1", "w2", "Approver"].map((name) => ({ id: name, name }));
    expect(Object.fromEntries(looks(named, "lead"))).toEqual({
      ...{ lead: 0, spec: 3, w1: 1, w2: 2, Approver: 5 },
    });
  });

  it("gives the lead its own colour, and the workers theirs in turn", () => {
    const team = [CORE, LEAD, UI].map((id) => ({ id }));
    expect([...looks(team, LEAD)]).toEqual([
      [LEAD, 0],
      [CORE, 1],
      [UI, 2],
    ]);
  });

  it("gives a live agent the same colour with and without the archived ones", () => {
    const agents = STATE.projects[0].agents;
    const archived = list("docs-7a7a", "docs", "done");
    // The Team tab has the archived agents, the Changes tab only the live ones.
    const team = looks(members(LEAD, agents, [archived, ...checklists]), LEAD);
    const changes = looks(members(LEAD, agents, []), LEAD);
    expect([...changes]).toEqual([...team].slice(0, changes.size));
  });

  it("joins each agent to the one that started it, past the agents between", () => {
    const lines = treeLines([0, 1, 2, 1].map((depth) => ({ depth })));
    expect(lines).toEqual([
      [],
      [{ depth: 1, on: true }],
      [
        { depth: 1, on: true },
        { depth: 2, on: false },
      ],
      [{ depth: 1, on: false }],
    ]);
  });

  it("keeps apart the same words said twice to one agent", () => {
    expect(gathered([said(1, LEAD, CORE, "go"), said(2, LEAD, CORE, "go")])).toHaveLength(2);
  });
});

describe("what an agent did, in a few words", () => {
  it("names the repositories it works in", () => {
    expect(places(["backend"], 1)).toBeNull();
    expect(places(["backend"], 2)).toBe("backend");
    expect(places(["a", "b"], 3)).toBe("a, b");
    // The lead and a reviewer change none, and look at all.
    expect(places([], 2)).toBe("both repos");
    expect(places([], 3)).toBe("all 3 repos");
  });

  it("tells a verdict in place of the commits", () => {
    const answer = { data: { verdict: "approve" }, said: "" };
    const review = did(UI, { result: { status: "done", text: null, answer, error: null } });
    expect(facts(review, 0)).toEqual(["no files", "approved"]);
  });

  it("adds up time and cost, and leaves out what nobody reported", () => {
    expect([0, 20, 840, 3600, 7500].map(worked)).toEqual(["", "1 min", "14 min", "1 h", "2 h 5 min"]);
    expect(inAll([did(UI, { worked_seconds: 60 })])).toBe("1 min");
    expect(inAll([did(UI)])).toBe("");
  });
});

describe("TeamPanel", () => {
  it("writes the paths in messages and in what an agent is at short", async () => {
    const tree = `/Users/dev/.orchestrator/worktrees/my-app/${CORE}`;
    checklists[1].steps[1].text = `Test ${tree}/src/api.ts`;
    messages[LEAD][1].body = `Changed \`${tree}/src/api.ts\`, as in /Users/dev/notes.md`;
    messages[LEAD][1].attachment_path = `${tree}/.agents/notes/event.md`;
    const log = await open();
    const state = structuredClone(STATE);
    state.projects[0].agents[1].cwd = tree;
    act(() => pushState(state));
    await waitFor(() => expect(log.textContent).toContain("Changed src/api.ts, as in ~/notes.md"));
    expect(within(log).getByText(".agents/notes/event.md")).toBeTruthy();
    expect(card("core").textContent).toContain("Test src/api.ts");
    expect(document.body.textContent).not.toContain("/Users/");
  });

  it("keeps the messages and the workers of an archived lead below the chat's", async () => {
    const state = structuredClone(STATE);
    state.projects[0].agents = state.projects[0].agents.filter((each) => each.id !== CORE);
    window.openfleet.agentd.current = async () => state;
    const log = await open();
    await within(log).findByText("which event?");
    expect(card("core").textContent).toContain("Archived");
    expect(card("ui").textContent).not.toContain("Archived");
  });

  it("lists the chat's agents, each under the one that started it", async () => {
    await open(UI);
    await roster().findByRole("listitem", { name: "docs" });
    const rows = [...screen.getByRole("region", { name: "Agents of this chat" }).querySelectorAll(".member")];
    expect(
      rows.map((row) => [row.getAttribute("aria-label"), (row as HTMLElement).dataset.depth]),
    ).toEqual([
      ["Lead", "0"],
      ["core", "1"],
      ["ui", "2"],
      ["docs", "1"],
    ]);
    // docs is in the checklists alone: the live state leaves archived agents out.
    expect(card("docs").textContent).toContain("Archived");
  });

  it("shows each agent's model, steps, what it is at and what it owns", async () => {
    await open();
    const core = card("core");
    const bar = await within(core).findByLabelText("core: 1 of 2 steps done");
    expect([bar.getAttribute("value"), bar.getAttribute("max")]).toEqual(["1", "2"]);
    expect(core.querySelector(".member-model")?.textContent).toBe("claude · Sonnet");
    expect(core.textContent).toContain("1/2");
    // Its current step, as the record has no open tool use.
    expect(within(core).getByText("Run the tests")).toBeTruthy();
    expect(within(core).getByText("Working")).toBeTruthy();
    expect(within(core).getByText("src/api/**, src/db.ts")).toBeTruthy();
    expect(card("Lead").textContent).toContain("Done");
    expect(within(card("ui")).getByText("owns no files")).toBeTruthy();
    // An agent without steps has no bar.
    expect(within(card("Lead")).queryByRole("progressbar")).toBeNull();
  });

  it("says what an agent is editing, from the chat's record", async () => {
    record = [
      { id: 1, kind: "edit", agent_id: CORE, ok: null, duration_ms: null, edits: [{ path: "src/db.ts" }] },
    ];
    await open();
    expect(await within(card("core")).findByText("Editing db.ts")).toBeTruthy();
  });

  it("says whom a lead waits for, before its own step", async () => {
    const state = structuredClone(STATE);
    state.projects[0].agents[0].status = "running";
    window.openfleet.agentd.current = async () => state;
    checklists[0] = list(LEAD, "lead", "running", [["Wait for the worker", "in_progress"]]);
    await open();
    expect(await within(card("Lead")).findByText("Waiting for core")).toBeTruthy();
  });

  it("shows a message sent to several agents once, and code as code", async () => {
    messages[LEAD] = [
      said(1, LEAD, CORE, "take the API"),
      said(2, LEAD, UI, "take the API", { delivered_at: null }),
      said(3, CORE, LEAD, "`LoginChanged` it is"),
    ];
    messages[CORE] = [];
    const log = await open();
    const rows = within(log).getAllByRole("listitem");
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
      "Lead to core, ui",
      "core to Lead",
    ]);
    expect(rows[0].textContent).toContain("not read yet");
    expect(within(rows[1]).getByText("LoginChanged").tagName).toBe("CODE");
  });

  it("draws a message's Markdown", async () => {
    messages[LEAD].push(said(5, CORE, LEAD, "**Done:**\n- the API\n- its tests"));
    const log = await open();
    expect(within(log).getByText("Done:").tagName).toBe("STRONG");
    expect(within(log).getByText("its tests").tagName).toBe("LI");
  });

  it("says nothing of messages when there are none", async () => {
    messages = {};
    await show();
    expect(screen.queryByText(/messaged each other/)).toBeNull();
    expect(screen.queryByRole("heading", { name: /Messages/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "All messages" })).toBeNull();
  });

  it("tells on each card what the agent did, and over them what all of it cost", async () => {
    await show();
    const did = within(card("core")).getByRole("list", { name: "What core did" });
    expect([...did.children].map((each) => each.textContent)).toEqual([
      "2 files",
      "2 commits",
      "14 min",
      "$0.60",
      "src/api/**, src/db.ts",
    ]);
    const roster = screen.getByRole("region", { name: "Agents of this chat" });
    expect(within(roster).getByText("$1.00 · 16 min")).toBeTruthy();
    expect(within(card("Lead")).getByText("Plans the task, splits it and checks the result")).toBeTruthy();
  });

  it("shows what the picked agent did: its result, commits, files, messages and brief", async () => {
    await show();
    const core = details("core");
    expect(core.getByText(/started by Lead/)).toBeTruthy();
    expect(core.getByText("Login works.")).toBeTruthy();
    // The commit its result leaves out is listed below it.
    const rest = within(core.getByRole("region", { name: "Commits" }));
    expect(rest.queryByText("Fix login")).toBeNull();
    await userEvent.click(rest.getByRole("button", { name: /Test login/ }));
    expect(openCommit).toHaveBeenLastCalledWith("fff9999aaa", undefined);
    // Its own messages, not those of others.
    const said = within(core.getByRole("list", { name: "Messages" })).getAllByRole("listitem");
    expect(said.map((each) => each.getAttribute("aria-label"))).toEqual([
      "Lead to core",
      "ui to core",
      "core to Lead",
    ]);
    expect(core.getByText("Its brief from Lead").closest("details")!.open).toBe(false);
    expect(core.getByText("2 lines")).toBeTruthy();
    const files = within(core.getByRole("region", { name: "Files it changed" }));
    expect(files.getAllByRole("button").map((each) => each.textContent)).toEqual([
      "src/api/login.ts+12 −3",
      "gen.ts",
    ]);
    await userEvent.click(files.getByRole("button", { name: /login\.ts/ }));
    expect(reveal).toHaveBeenLastCalledWith("changes");

    const ui = await pick("ui");
    expect(ui.queryByRole("region", { name: "Result" })).toBeNull();
    expect(ui.getAllByRole("listitem").map((each) => each.getAttribute("aria-label"))).toEqual([
      "ui to core",
    ]);
    expect((await pick("Lead")).getByText("What it was asked")).toBeTruthy();
  });

  it("shows why a turn failed, and a plain answer as Markdown", async () => {
    work[2] = did(UI, {
      result: { status: "failed", text: null, answer: null, error: "no credit" },
    });
    work[0] = did(LEAD, {
      result: { status: "done", text: "**All** done", answer: null, error: null },
    });
    await show();
    const ui = within((await pick("ui")).getByRole("region", { name: "Result" }));
    expect(ui.getByText("Failed")).toBeTruthy();
    expect(ui.getByText("no credit")).toBeTruthy();
    expect((await pick("Lead")).getByText("All").tagName).toBe("STRONG");
  });

  it("asks the lead for another agent, in words to finish, and keeps what is written", async () => {
    await show();
    await userEvent.click(screen.getByRole("button", { name: "Add an agent" }));
    const box = screen.getByRole("textbox", { name: "Message to Lead" });
    expect(box).toHaveProperty("value", "Add an agent that ");
    expect(document.activeElement).toBe(box);
    await userEvent.type(box, "tests it");
    await userEvent.click(screen.getByRole("button", { name: "Add an agent" }));
    expect(box).toHaveProperty("value", "Add an agent that tests it");
  });

  it("asks the lead for one from an archived agent too, which has no box", async () => {
    await show();
    await waitFor(() => expect(card("docs")).toBeTruthy());
    await pick("docs");
    expect(screen.queryByRole("textbox")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Add an agent" }));
    const box = screen.getByRole("textbox", { name: "Message to Lead" });
    expect(box).toHaveProperty("value", "Add an agent that ");
    expect(document.activeElement).toBe(box);
  });

  it("goes from every message back to the agent, or to the one written to", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Back to core" }));
    expect(details("core").getByText("Login works.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "All messages" }));
    await userEvent.click(screen.getByRole("button", { name: /^To: core/ }));
    await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "ui" }));
    expect(details("ui")).toBeTruthy();
    expect(screen.queryByRole("article", { name: "All messages" })).toBeNull();
  });

  it("reads what they did again while one works, less often than the messages", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await show();
    const reads = () => call.mock.calls.filter(([, path]) => String(path).endsWith("/team")).length;
    // The archived agent comes with the checklists: the team changed, so all is read once more.
    await roster().findByRole("listitem", { name: "docs" });
    await act(() => vi.advanceTimersByTimeAsync(100));
    const before = reads();
    await act(() => vi.advanceTimersByTimeAsync(FOLLOW_MS * 2));
    expect(reads()).toBe(before);
    (work[1] as AgentWork).cost_usd = 2;
    await act(() => vi.advanceTimersByTimeAsync(FOLLOW_MS * 3));
    expect(reads()).toBe(before + 1);
    expect(within(card("core")).getByText("$2.00")).toBeTruthy();
  });

  it("keeps the cards and the messages when what they did can't be read", async () => {
    const plain = call.getMockImplementation() as (method: string, path: string) => unknown;
    call.mockImplementation(async (method: string, path: string) => {
      if (path.endsWith("/team")) throw new Error("git is busy");
      return plain(method, path);
    });
    selectAgent(LEAD);
    render(<TeamPanel />);
    expect((await screen.findByRole("alert")).textContent).toBe("git is busy");
    expect(card("core")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "All messages" })).toBeTruthy();
  });

  it("shows every message between them in order, with the contracts marked", async () => {
    const log = await open();
    const rows = within(log).getAllByRole("listitem");
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
      "Lead to core",
      "ui to core",
      "core to Lead",
    ]);
    expect(rows.map((row) => within(row).queryByText("contract") !== null)).toEqual([
      false,
      false,
      true,
    ]);
    expect(rows[1].textContent).toContain("blocking");
    expect(rows[1].textContent).toContain("not read yet");
    expect(rows[2].textContent).toContain(".agents/notes/event.md");
    expect(log.textContent).not.toContain("never mind");
    const local = new Date("2026-12-22T14:01:00Z").toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    expect(rows[0].textContent).toContain(local);
  });

  it("shows the role and the purpose of an agent that has one, an archived one's too", async () => {
    const named = structuredClone(STATE);
    Object.assign(named.projects[0].agents[1], {
      name: "Fix home strip odds",
      role: "hard-worker",
      purpose: "Show the live odds on the home page again",
    });
    checklists[1].name = "Fix home strip odds";
    Object.assign(checklists[3], { role: "own.build.docs-7a7a", purpose: "Write the guide" });
    window.openfleet.agentd.current = async () => named;
    await open();
    const core = await screen.findByRole("listitem", { name: "Fix home strip odds" });
    expect(within(core).getByText("hard worker").className).toBe("ui-badge");
    expect(within(core).getByText("Show the live odds on the home page again")).toBeTruthy();
    expect(within(card("docs")).getByText("own role")).toBeTruthy();
    expect(within(card("docs")).getByText("Write the guide")).toBeTruthy();
    expect(card("ui").querySelector(".member-purpose")).toBeNull();
  });

  it("opens an agent's own conversation in the Chat tab", async () => {
    await open();
    const core = await pick("core");
    await userEvent.click(core.getByRole("button", { name: "Show its turn in the chat" }));
    expect(selectedAgent()).toBe(CORE);
    expect(reveal).toHaveBeenCalledWith("chat");
  });

  it("messages one agent, a worker first, and clears the box", async () => {
    await open();
    // The worker at work comes first.
    const to = screen.getByRole("button", { name: /^To: core/ });
    await userEvent.click(to);
    // An archived agent takes no message.
    const names = screen.getAllByRole("menuitemcheckbox").map((each) => each.textContent);
    expect(names).toEqual(["Lead", "core", "ui"]);
    await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "ui" }));
    // Shift+Enter starts a line; Enter sends.
    const box = screen.getByRole("textbox", { name: "Message to ui" });
    await userEvent.type(box, "use the{Shift>}{Enter}{/Shift}tokens{Enter}");
    expect(call).toHaveBeenCalledWith("POST", `/api/agents/${UI}/messages`, {
      message: "use the\ntokens",
    });
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Message to ui" })).toHaveProperty("value", ""),
    );
    expect(screen.queryByText(/Sent to/)).toBeNull();
  });

  it("sends nothing when empty, and keeps the message when sending fails", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Send to core" }));
    expect(call.mock.calls.some(([method]) => method === "POST")).toBe(false);
    const box = screen.getByRole("textbox", { name: "Message to core" });
    await userEvent.type(box, "stop");
    call.mockRejectedValueOnce(new Error("core is archived"));
    await userEvent.click(screen.getByRole("button", { name: "Send to core" }));
    expect((await screen.findByRole("alert")).textContent).toBe("core is archived");
    expect(box).toHaveProperty("value", "stop");
  });

  it("leaves what the Preview offered to the Chat tab's composer", async () => {
    const element = { kind: "file", path: "src/login.ts" } as const;
    offerAttachment(CORE, element);
    await open();
    expect(screen.queryByRole("list", { name: "Attachments" })).toBeNull();
    expect(takeOffered(CORE)).toEqual([element]);
  });

  it("reads the messages again while an agent works, and not once none does", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const log = await open();
    messages[LEAD].push(said(5, CORE, LEAD, "done"));
    await act(() => vi.advanceTimersByTimeAsync(FOLLOW_MS));
    expect(within(log).getByText("done")).toBeTruthy();

    const idle: LiveState = structuredClone(STATE);
    idle.projects[0].agents[1].status = "done";
    await act(async () => pushState(idle));
    const before = call.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(FOLLOW_MS * 2));
    expect(call.mock.calls.length).toBe(before);
  });

  it("says why the messages can't be read, and keeps the roster", async () => {
    const plain = call.getMockImplementation() as (method: string, path: string) => unknown;
    call.mockImplementation(async (method: string, path: string) => {
      if (path.startsWith("/api/teams/")) throw new Error("agentd is not reachable");
      return plain(method, path);
    });
    selectAgent(LEAD);
    render(<TeamPanel />);
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe("agentd is not reachable"),
    );
    expect(card("core")).toBeTruthy();
  });
});
