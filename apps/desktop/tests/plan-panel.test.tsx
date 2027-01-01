// @vitest-environment jsdom

import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServiceStatus } from "../src/main/service";
import { HEADER_ACTIONS } from "../src/renderer/chats/HeaderActions";
import {
  asPlanView,
  keepPlanningAnswer,
  planBlocks,
  planLines,
  planPath,
  titleOf,
  type PlanView,
} from "../src/renderer/plan/plan";
import { PlanPanel } from "../src/renderer/plan/PlanPanel";
import { selectedPlan, selectPlan } from "../src/renderer/plan/selection";
import { selectAgent } from "../src/renderer/session/selection";
import type { DecisionView } from "../src/renderer/tasks/state";
import { fakeDiagram } from "./fixtures/diagram";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { agent, live } from "./fixtures/live";
import { inChat } from "./fixtures/openChat";
import { fakePreview } from "./fixtures/preview";
import { fakeTerminal } from "./fixtures/terminal";
import { noRelease } from "./fixtures/release";
import { noForge } from "./fixtures/signIn";

const RUNNING: ServiceStatus = {
  state: "running",
  port: 8790,
  version: "0.1.0",
  owned: true,
  pid: 42,
  error: null,
};

const PLAN_1 = "# Plan: fix the login\n\n## Goal and issue\nFix the redirect.\n";
const PLAN_2 = [
  "# Plan: fix the login",
  "",
  "## Goal and issue",
  "Fix the login redirect (#12).",
  "",
  "## Risks and out of scope",
  "- Sessions stay as they are.",
  "```",
  "npm test",
  "```",
  "",
].join("\n");

function view(fields: Partial<PlanView> = {}): PlanView {
  return {
    decision_id: 4,
    agent_id: "lead-1a2b",
    path: ".agents/tasks/lead-1a2b/plans/lead-1a2b-plan-2.md",
    n: 2,
    heading: "Plan: fix the login",
    text: PLAN_2,
    submitted: PLAN_2,
    editable: true,
    versions: [
      { n: 1, path: "lead-1a2b-plan-1.md", heading: "Plan: fix the login", text: PLAN_1 },
      { n: 2, path: "lead-1a2b-plan-2.md", heading: "Plan: fix the login", text: PLAN_2 },
    ],
    ...fields,
  };
}

let shown: PlanView;
let decisions: DecisionView[];
let call: ReturnType<typeof vi.fn>;
let failNext: string | null;

beforeEach(() => {
  shown = view();
  decisions = [{ id: 4, agent_id: "lead-1a2b", kind: "plan", state: "open" }];
  failNext = null;
  call = vi.fn(async (method: string, path: string) => {
    if (failNext !== null) {
      const error = new Error(failNext);
      failNext = null;
      throw error;
    }
    if (method === "GET") return shown;
    if (path.endsWith("/answer")) shown = { ...shown, editable: false };
    return path.endsWith("/plan") ? shown : { run_id: 9 };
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
      watchEvents: () => () => {},
      watchChat: () => () => {},
      call: call as unknown as typeof window.openfleet.agentd.call,
      // Three chats: one with plans, one with a plan of its worker's, one without.
      current: async () =>
        live(
          [
            agent("lead-1a2b", { role: "lead" }),
            agent("lead-5e6f", { role: "lead" }),
            agent("w-5e6f", { parent_id: "lead-5e6f" }),
            agent("lead-0000", { role: "lead" }),
          ],
          { decisions },
        ),
      onState: () => () => {},
    },
    terminal: fakeTerminal().api,
    git: noGit(),
    preview: fakePreview().api,
  };
});

afterEach(cleanup);

const posts = () => call.mock.calls.filter(([method]) => method === "POST").map((c) => c.slice(1));
const pick = async (name: string, role: string) => {
  await userEvent.click(screen.getByRole("button", { name: "Plan actions" }));
  await userEvent.click(screen.getByRole(role, { name }));
};
const version = (name: string) => pick(name, "menuitemcheckbox");
const action = (name: string) => pick(name, "menuitem");
const lines = () => screen.getByRole("list", { name: "Plan lines" });
const row = (text: string) => within(lines()).getByText(text).closest("li") as HTMLElement;

async function open(id = 4) {
  act(() => {
    selectAgent("lead-1a2b");
    selectPlan(id, "lead-1a2b");
  });
  render(inChat(<PlanPanel />));
  await screen.findByRole("heading", { level: 2, name: "Plan: fix the login" });
}

describe("plan helpers", () => {
  it("cuts the Markdown into lines that show as headings, lists, code and text", () => {
    const kinds = planLines(PLAN_2).map((line) => [line.kind, line.content]);
    expect(kinds.slice(0, 4)).toEqual([
      ["heading", "Plan: fix the login"],
      ["blank", ""],
      ["heading", "Goal and issue"],
      ["text", "Fix the login redirect (#12)."],
    ]);
    expect(kinds.slice(6, 10)).toEqual([
      ["bullet", "Sessions stay as they are."],
      ["fence", "```"],
      ["code", "npm test"],
      ["fence", "```"],
    ]);
    expect(planLines("## A ##")[0]).toMatchObject({ kind: "heading", level: 2, content: "A" });
  });

  it("joins a paragraph's lines, and leaves code as it is", () => {
    const blocks = planBlocks(planLines("One\ntwo\n\nThree\n- a\n  more\n```\nx\ny\n```"), new Set());
    expect(blocks.map(({ at, kind, content }) => [at, kind, content])).toEqual([
      [0, "text", "One two"],
      [3, "text", "Three"],
      [4, "bullet", "a more"],
      [7, "code", "x"],
      [8, "code", "y"],
    ]);
  });

  it("takes a step apart: its number, who does it and how long", () => {
    const step = (text: string, team: string[] = []) =>
      planBlocks(planLines(text), new Set(team))[0].step;
    expect(step("1. core: Add a MoveDetector (10 min)")).toEqual({
      number: "1",
      who: "core",
      text: "Add a MoveDetector",
      time: "10 min",
    });
    expect(step("4. both: Tests: queue order (~2 hours)")).toMatchObject({
      who: "both",
      text: "Tests: queue order",
      time: "~2 hours",
    });
    // A word before a colon is a name only in a timed step, or when an agent has it.
    expect(step("2) note: read this")).toMatchObject({ number: "2", who: null, text: "note: read this" });
    expect(step("2. core: read this", ["core"])).toMatchObject({ who: "core", text: "read this" });
    expect(step("3. Ship it (see #12)")).toEqual({
      number: "3",
      who: null,
      text: "Ship it (see #12)",
      time: null,
    });
  });

  it("quotes each commented line for Keep planning", () => {
    const all = planLines(PLAN_2);
    const comments = new Map([
      [6, "Say which sessions.\n> not a quote"],
      [3, " Also the logout. "],
      [1, "on a blank line: left out"],
    ]);
    expect(keepPlanningAnswer(all, comments)).toBe(
      "Keep planning\n> Fix the login redirect (#12).\nAlso the logout.\n" +
        "> - Sessions stay as they are.\nSay which sessions.\n > not a quote",
    );
    expect(() => keepPlanningAnswer(all, new Map([[3, "  "]]))).toThrow("Comment on a line");
  });

  it("reads agentd's view, and titles a plan without a heading by its number", () => {
    expect(asPlanView(view())?.n).toBe(2);
    expect(asPlanView({ text: "x" })).toBeNull();
    expect(asPlanView(null)).toBeNull();
    expect(titleOf(null, 3)).toBe("Plan 3");
    expect(titleOf("Plan: x", 3)).toBe("Plan: x");
    expect(planPath(4)).toBe("/api/decisions/4/plan");
    expect(() => planPath(-1)).toThrow();
  });
});

describe("PlanPanel", () => {
  it("asks for a chat while none is open", () => {
    render(inChat(<PlanPanel />));
    expect(screen.getByText("A chat's plan shows here.")).toBeTruthy();
  });

  it("shows the open chat's newest waiting plan, its workers' included", async () => {
    decisions = [
      { id: 4, agent_id: "lead-1a2b", kind: "plan", state: "open" },
      { id: 11, agent_id: "w-5e6f", kind: "plan", state: "open" },
      { id: 12, agent_id: "w-5e6f", kind: "plan", state: "open" },
      { id: 13, agent_id: "w-5e6f", kind: null, state: "open" },
    ];
    act(() => selectAgent("lead-5e6f"));
    render(inChat(<PlanPanel />));
    await screen.findByRole("heading", { level: 2, name: "Plan: fix the login" });
    expect(call).toHaveBeenCalledWith("GET", "/api/decisions/12/plan");
    expect(call).not.toHaveBeenCalledWith("GET", "/api/decisions/4/plan");
  });

  it("shows no other chat's plan", async () => {
    await open();
    cleanup();
    call.mockClear();
    act(() => selectAgent("lead-0000"));
    render(inChat(<PlanPanel />));
    expect(await screen.findByText("This chat has no plan.")).toBeTruthy();
    expect(call).not.toHaveBeenCalledWith("GET", expect.stringContaining("/plan"));

    // Back in the first chat, its plan shows again.
    cleanup();
    act(() => selectAgent("lead-1a2b"));
    render(inChat(<PlanPanel />));
    await screen.findByRole("heading", { level: 2, name: "Plan: fix the login" });
    expect(call).toHaveBeenLastCalledWith("GET", "/api/decisions/4/plan");
  });

  it("shows the plan titled with its heading, and its earlier versions one click away", async () => {
    await open();

    expect(call).toHaveBeenCalledWith("GET", "/api/decisions/4/plan");
    expect(within(lines()).getByRole("heading", { name: "Goal and issue" })).toBeTruthy();
    expect(within(lines()).getByText("npm test")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Comment on line/ }).length).toBeGreaterThan(0);
    await version("Plan 1");

    expect(within(lines()).getByText("Fix the redirect.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Comment on line/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve plan" })).toBeNull();
    await version("Plan 2 (under review)");
    expect(within(lines()).getByText("Fix the login redirect (#12).")).toBeTruthy();
  });

  it("draws the plan's tables, tasks and code, each still open to a comment", async () => {
    const text = "# Plan: fix the login\n\n| File | Change |\n|---|---|\n| `a.ts` | new |\n\n- [x] **Read** it\n\n```sh\nnpm test\n```";
    shown = view({ text, submitted: text });
    await open();
    expect(within(lines()).getByRole("cell", { name: "a.ts" })).toBeTruthy();
    expect(within(lines()).getByRole<HTMLInputElement>("checkbox", { name: "Done" }).checked).toBe(true);
    expect(within(lines()).getByText("Read").tagName).toBe("STRONG");
    expect(lines().textContent).not.toMatch(/```|\*\*|\[x\]|\|/);
    const places = screen.getAllByRole("button", { name: /^Comment on line/ });
    expect(places.map((each) => each.getAttribute("aria-label"))).toEqual([
      "Comment on line 3",
      "Comment on line 7",
      "Comment on line 10",
    ]);
  });

  it("sends your inline comments with Keep planning", async () => {
    const user = userEvent.setup();
    await open();
    const keep = screen.getByRole("button", { name: "Ask for changes" });

    await user.click(within(row("Sessions stay as they are.")).getByRole("button"));
    await user.type(
      screen.getByRole("textbox", { name: /Sessions stay as they are/ }),
      "Name the cookie change.",
    );
    // Approving would drop it: asked first, also while it is being written.
    await user.click(screen.getByRole("button", { name: "Approve plan" }));
    expect(screen.getByRole("alert").textContent).toContain("Approve without your comment?");
    expect(posts()).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Add to my answer" }));
    expect(row("Sessions stay as they are.").textContent).toContain("Name the cookie change.");
    await user.click(keep);

    expect(posts()).toEqual([
      [
        "/api/decisions/4/answer",
        { answer: "Keep planning\n> - Sessions stay as they are.\nName the cookie change." },
      ],
    ]);
    expect(await screen.findByText("Closed")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Ask for changes" })).toBeNull();
  });

  it("approves without your comments once you say so", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(within(row("Sessions stay as they are.")).getByRole("button"));
    await user.keyboard("Why?");
    await user.click(screen.getByRole("button", { name: "Approve plan" }));
    await user.click(screen.getByRole("button", { name: "Approve anyway" }));
    expect(posts()).toEqual([["/api/decisions/4/answer", { answer: "Approve" }]]);
  });

  it("opens a comment to write when you ask for changes without one", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole("button", { name: "Ask for changes" }));
    expect(posts()).toEqual([]);
    const box = screen.getByRole("textbox", { name: /^Comment on line 3: ## Goal/ });
    expect(document.activeElement).toBe(box);
    // Added empty, it is no comment.
    await user.click(screen.getByRole("button", { name: "Add to my answer" }));
    expect(screen.queryByText(/^You · /)).toBeNull();

    await user.click(screen.getByRole("button", { name: "Ask for changes" }));
    await user.keyboard("Say why.");
    await user.click(screen.getByRole("button", { name: "Ask for changes" }));
    expect(posts()).toEqual([
      ["/api/decisions/4/answer", { answer: "Keep planning\n> ## Goal and issue\nSay why." }],
    ]);
  });

  it("puts its buttons in the chat's header when there is one", async () => {
    const header = document.createElement("span");
    header.id = HEADER_ACTIONS;
    document.body.append(header);
    await open();
    expect(within(header).getByRole("button", { name: "Approve plan" })).toBeTruthy();
    cleanup();
    expect(header.childElementCount).toBe(0);
    header.remove();
  });

  it("saves your edits before Approve with my edits", async () => {
    const user = userEvent.setup();
    await open();
    await action("Edit the plan");
    const box = screen.getByRole("textbox", { name: "Plan text" });
    await user.clear(box);
    await user.type(box, "# Plan: fix the login{Enter}Cookies stay.");
    expect(screen.getByRole("button", { name: "Ask for changes" })).toHaveProperty("disabled", true);
    await user.click(screen.getByRole("button", { name: "Approve with my edits" }));

    expect(posts()).toEqual([
      ["/api/decisions/4/plan", { text: "# Plan: fix the login\nCookies stay." }],
      ["/api/decisions/4/answer", { answer: "Approve with my edits" }],
    ]);
  });

  it("approves the plan as it is", async () => {
    const user = userEvent.setup();
    await open();

    await user.click(screen.getByRole("button", { name: "Approve plan" }));

    expect(posts()).toEqual([["/api/decisions/4/answer", { answer: "Approve" }]]);
    expect(await screen.findByText("Closed")).toBeTruthy();
  });

  it("keeps agentd's refusal, and the review open", async () => {
    const user = userEvent.setup();
    await open();
    failNext = "lead-1a2b has no plan waiting for review";

    await user.click(screen.getByRole("button", { name: "Approve plan" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "lead-1a2b has no plan waiting for review",
    );
    expect(screen.getByRole("button", { name: "Approve plan" })).toHaveProperty("disabled", false);
  });

  it("shows a closed review read only, and the way to a newer plan", async () => {
    const user = userEvent.setup();
    shown = view({ editable: false });
    decisions = [{ id: 7, agent_id: "lead-1a2b", kind: "plan", state: "open" }];
    await open();

    expect(screen.getByText("Closed")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve plan" })).toBeNull();
    await user.click(await screen.findByRole("button", { name: "Open the newer plan" }));

    expect(selectedPlan()).toBe(7);
    expect(call).toHaveBeenLastCalledWith("GET", "/api/decisions/7/plan");
  });

  it("keeps the plan you answered in the tab, until another one waits", async () => {
    const user = userEvent.setup();
    const waiting = (id: number): DecisionView[] => [
      { id, agent_id: "w-5e6f", kind: "plan", state: "open" },
    ];
    decisions = waiting(12);
    shown = view({ decision_id: 12, agent_id: "w-5e6f" });
    const { agentd } = window.openfleet;
    const service = agentd.call;
    const first = (await agentd.current()) as object;
    const listeners = new Set<(state: unknown) => void>();
    const push = (state: unknown) => listeners.forEach((listener) => listener(state));
    agentd.onState = (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
    // The live state drops the answered decision before the answer's own response arrives.
    let respond: () => void = () => {};
    const answered = new Promise<void>((resolve) => (respond = resolve));
    agentd.call = (async (...sent: Parameters<typeof service>) => {
      const reply = await service(...sent);
      if (sent[1].endsWith("/answer")) await answered;
      return reply;
    }) as typeof agentd.call;
    // Opened from its tab, not from the Inbox, which would have picked the plan.
    act(() => selectAgent("lead-5e6f"));
    render(inChat(<PlanPanel />));

    await user.click(await screen.findByRole("button", { name: "Approve plan" }));
    act(() => push({ ...first, decisions: [] }));
    expect(screen.getByRole("heading", { level: 2, name: "Plan: fix the login" })).toBeTruthy();
    await act(async () => respond());
    expect(await screen.findByText("Closed")).toBeTruthy();

    shown = view({ decision_id: 14, agent_id: "w-5e6f" });
    act(() => push({ ...first, decisions: waiting(14) }));
    expect(await screen.findByRole("button", { name: "Approve plan" })).toBeTruthy();
    expect(screen.queryByText("Closed")).toBeNull();
    expect(call).toHaveBeenLastCalledWith("GET", "/api/decisions/14/plan");
  });
});
