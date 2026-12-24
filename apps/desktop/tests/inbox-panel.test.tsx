// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServiceStatus } from "../src/main/service";
import type { ListedChat } from "../src/renderer/chats/list";
import {
  answerBody,
  answerPath,
  finishedChats,
  openDecisions,
  questionsOf,
} from "../src/renderer/inbox/inbox";
import { InboxButton } from "../src/renderer/inbox/InboxButton";
import { InboxPanel } from "../src/renderer/inbox/InboxPanel";
import { RevealContext } from "../src/renderer/layout/reveal";
import { selectedPlan } from "../src/renderer/plan/selection";
import { selectedAgent } from "../src/renderer/session/selection";
import type { DecisionView } from "../src/renderer/tasks/state";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { agent, live } from "./fixtures/live";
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

function decision(id: number, fields: Partial<DecisionView> = {}): DecisionView {
  return {
    id,
    agent_id: "lead-1a2b",
    agent_name: "lead",
    project: "my-app",
    state: "open",
    question: "Which port?",
    options: ["8790", "8791"],
    recommendation: "8790",
    created_at: "2026-12-20T10:15:00Z",
    kind: null,
    agent_state: null,
    without_answer: "lead waits for your answer.",
    ...fields,
  };
}

const CARD = decision(3, {
  question: "Which database?",
  questions: [
    { question: "Which database?", options: ["Postgres", "SQLite"], recommendation: "Postgres" },
    { question: "Which port?", options: [], recommendation: null },
  ],
});
const PLAN = decision(4, {
  kind: "plan",
  question: "Review the plan of lead: .agents/tasks/lead-1a2b/plans/lead-1a2b-plan-1.md",
  options: ["Approve", "Approve with my edits", "Keep planning"],
  recommendation: null,
  without_answer: "lead stays in plan mode and changes nothing until you answer.",
});
const MEMORY = decision(5, {
  kind: "memory",
  question: "Remember this?",
  options: ["This project", "All projects", "Private", "Don't remember"],
  recommendation: "This project",
  candidate: { title: "Use Postgres", body: "The app's database is Postgres.", type: "decision" },
  without_answer: "Nothing is remembered until you answer.",
});

const FINISHED = {
  id: "fix-login-3f2a",
  title: "Fix the login",
  state: "in_review",
  agents: 2,
  lead: { status: "done" },
} as ListedChat;

let decisions: DecisionView[];
let call: ReturnType<typeof vi.fn>;
let failNext: string | null;

beforeEach(() => {
  decisions = [decision(2), CARD, PLAN, MEMORY];
  failNext = null;
  call = vi.fn(async () => {
    if (failNext !== null) {
      const error = new Error(failNext);
      failNext = null;
      throw error;
    }
    return { run_id: 7 };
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
      current: async () => live([agent("lead-1a2b", { role: "lead" })], { decisions }),
      onState: () => () => {},
    },
    terminal: fakeTerminal().api,
    git: noGit(),
    preview: fakePreview().api,
  };
});

afterEach(cleanup);

const card = (id: number) => screen.findByRole("listitem", { name: `Decision #${id}` });

describe("inbox helpers", () => {
  it("lists the open decisions, oldest first", () => {
    const state = live([], {
      decisions: [
        decision(9),
        decision(1),
        decision(5, { state: "answered" }),
        { id: 3, agent_id: "a" },
      ],
    });
    expect(openDecisions(state).map((d) => d.id)).toEqual([1, 3, 9]);
    expect(openDecisions(null)).toEqual([]);
  });

  it("gives a plain decision its one question", () => {
    expect(questionsOf(decision(1))).toEqual([
      { question: "Which port?", options: ["8790", "8791"], recommendation: "8790" },
    ]);
    expect(questionsOf(CARD)).toHaveLength(2);
  });

  it("answers one question with `answer`, a card with `answers`", () => {
    expect(answerBody([" 8790 "])).toEqual({ answer: "8790" });
    expect(answerBody(["Postgres", "5432"])).toEqual({ answers: ["Postgres", "5432"] });
    expect(() => answerBody(["Postgres", " "])).toThrow("Answer every question");
    expect(answerPath(12)).toBe("/api/decisions/12/answer");
    expect(() => answerPath(1.5)).toThrow();
  });
});

describe("InboxPanel", () => {
  it("shows when a decision was asked in local time, not UTC", async () => {
    const zone = process.env.TZ;
    process.env.TZ = "Europe/Berlin"; // UTC+1 in December
    try {
      render(<InboxPanel />);
      const local = new Date("2026-12-20T10:15:00Z").toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      });
      expect(local).toMatch(/11:15/);
      expect(within(await card(2)).getByText(`lead · my-app · ${local}`)).toBeTruthy();
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  it("shows who asked, why, and what happens without an answer", async () => {
    render(<InboxPanel />);

    const question = await card(2);
    expect(within(question).getByText("Question")).toBeTruthy();
    expect(within(question).getByText(/^lead · my-app · /)).toBeTruthy();
    expect(within(question).getByText("Which port?")).toBeTruthy();
    expect(within(question).getByText("Recommended: 8790")).toBeTruthy();
    const without = "Without an answer: lead waits for your answer.";
    expect(within(question).getByText(without)).toBeTruthy();
    const plan = await card(4);
    expect(within(plan).getByText("Plan review")).toBeTruthy();
    expect(within(plan).getByText(/stays in plan mode/)).toBeTruthy();
    const memory = await card(5);
    expect(within(memory).getByText("Use Postgres")).toBeTruthy();
    expect(within(memory).getByText("The app's database is Postgres.")).toBeTruthy();
    expect(within(memory).getByText(/Nothing is remembered/)).toBeTruthy();
  });

  it("answers a question with an option", async () => {
    const user = userEvent.setup();
    render(<InboxPanel />);
    const question = await card(2);

    await user.click(within(question).getByRole("button", { name: "8791" }));
    const box = within(question).getByRole("textbox", { name: "Answer" });
    expect(box).toHaveProperty("value", "8791");
    await user.click(within(question).getByRole("button", { name: "Send" }));

    expect(call).toHaveBeenCalledWith("POST", "/api/decisions/2/answer", { answer: "8791" });
    // Sent: the card can't be answered twice, until it leaves the list.
    expect(within(question).getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
    expect(within(question).queryByText("Answered.")).toBeNull();
  });

  it("answers every question of a card at once, in your own words too", async () => {
    const user = userEvent.setup();
    render(<InboxPanel />);
    const questions = await card(3);

    await user.click(within(questions).getByRole("button", { name: "Send" }));
    expect(within(questions).getByText("Answer every question first.")).toBeTruthy();
    expect(call).not.toHaveBeenCalled();
    await user.click(within(questions).getByRole("button", { name: "Postgres" }));
    await user.type(within(questions).getByRole("textbox", { name: "Answer 2" }), "5432");
    await user.click(within(questions).getByRole("button", { name: "Send" }));

    expect(call).toHaveBeenCalledWith("POST", "/api/decisions/3/answer", {
      answers: ["Postgres", "5432"],
    });
  });

  it("remembers a memory card where you choose", async () => {
    const user = userEvent.setup();
    render(<InboxPanel />);
    const memory = await card(5);

    await user.click(within(memory).getByRole("button", { name: "Private" }));

    expect(call).toHaveBeenCalledWith("POST", "/api/decisions/5/answer", { answer: "Private" });
  });

  it("keeps agentd's refusal on the card, and lets you answer again", async () => {
    const user = userEvent.setup();
    render(<InboxPanel />);
    const question = await card(2);
    failNext = "decision #2 is already closed";

    await user.click(within(question).getByRole("button", { name: "8790" }));
    await user.click(within(question).getByRole("button", { name: "Send" }));

    expect((await within(question).findByRole("alert")).textContent).toBe(
      "decision #2 is already closed",
    );
    const send = within(question).getByRole("button", { name: "Send" });
    expect(send).toHaveProperty("disabled", false);
  });

  it("opens a plan review in the Plan review tab", async () => {
    const user = userEvent.setup();
    const reveal = vi.fn();
    render(
      <RevealContext.Provider value={reveal}>
        <InboxPanel />
      </RevealContext.Provider>,
    );
    const plan = await card(4);

    await user.click(within(plan).getByRole("button", { name: "Review plan" }));

    expect(selectedPlan()).toBe(4);
    expect(reveal).toHaveBeenCalledWith("plan");
    expect(call).not.toHaveBeenCalled();
  });

  it("opens the chat at the question", async () => {
    const user = userEvent.setup();
    const reveal = vi.fn();
    decisions = [decision(2, { agent_id: "worker-3c4d", agent_name: "worker" })];
    render(
      <RevealContext.Provider value={reveal}>
        <InboxPanel />
      </RevealContext.Provider>,
    );
    const question = await card(2);

    await user.click(within(question).getByRole("button", { name: "Open chat" }));

    expect(selectedAgent()).toBe("worker-3c4d");
    expect(reveal).toHaveBeenCalledWith("chat");
    expect(call).not.toHaveBeenCalled();
  });

  it("has no way to the chat of a removed agent", async () => {
    decisions = [decision(2, { agent_state: "gone" })];
    render(<InboxPanel />);
    const question = await card(2);

    expect(within(question).getByText("removed")).toBeTruthy();
    expect(within(question).queryByRole("button", { name: "Open chat" })).toBeNull();
  });

  it("lists the finished chats after the decisions, and opens one at its result", async () => {
    const user = userEvent.setup();
    const reveal = vi.fn();
    decisions = [decision(2)];
    render(
      <RevealContext.Provider value={reveal}>
        <InboxPanel finished={[FINISHED]} />
      </RevealContext.Provider>,
    );

    await card(2);
    const lists = screen.getAllByRole("list");
    expect(lists.map((list) => list.getAttribute("aria-label"))).toEqual([
      "Waiting on you",
      "Finished",
    ]);
    const result = screen.getByRole("listitem", { name: "Chat Fix the login" });
    expect(within(result).getByText("Finished")).toBeTruthy();
    expect(within(result).getByText("2 agents finished")).toBeTruthy();
    await user.click(within(result).getByRole("button", { name: "Open chat" }));

    expect(selectedAgent()).toBe("fix-login-3f2a");
    expect(reveal).toHaveBeenCalledWith("chat");
  });

  it("says so when nothing waits", async () => {
    decisions = [];
    render(<InboxPanel />);

    expect(await screen.findByText("Nothing is waiting on you.")).toBeTruthy();
  });

  it("is not empty while a result waits", async () => {
    decisions = [];
    render(<InboxPanel finished={[FINISHED]} />);

    expect(await screen.findByRole("listitem", { name: "Chat Fix the login" })).toBeTruthy();
    expect(screen.queryByText("Nothing is waiting on you.")).toBeNull();
  });
});

describe("InboxButton", () => {
  const chats = [
    FINISHED,
    { ...FINISHED, id: "a-1", title: "Working", state: "working" },
    { ...FINISHED, id: "a-2", title: "Snoozed", snoozed_until: "2027-01-02T00:00:00Z" },
    { ...FINISHED, id: "a-3", title: "Archived", archived: true },
    { ...FINISHED, id: "a-4", title: "Done", state: "done" },
  ];

  it("counts the open decisions and the finished chats", async () => {
    call.mockImplementation(async (method: string, path: string) =>
      method === "GET" && path === "/api/projects/my-app/chats" ? { chats } : {},
    );
    const state = live([agent("lead-1a2b", { role: "lead" })], { decisions });
    render(<InboxButton state={state} />);

    await userEvent.click(await screen.findByRole("button", { name: "Inbox 5" }));

    const finished = screen.getByRole("list", { name: "Finished" });
    const cards = within(finished).getAllByRole("listitem");
    expect(cards.map((each) => each.getAttribute("aria-label"))).toEqual(["Chat Fix the login"]);
  });

  it("counts the decisions alone when the chats can't be read", async () => {
    call.mockRejectedValue(new Error("no route"));
    const state = live([agent("lead-1a2b", { role: "lead" })], { decisions });
    render(<InboxButton state={state} />);

    expect(await screen.findByRole("button", { name: "Inbox 4" })).toBeTruthy();
  });

  it("keeps finishedChats to In review chats you haven't put away", () => {
    expect(finishedChats(chats as ListedChat[]).map((chat) => chat.id)).toEqual([
      "fix-login-3f2a",
    ]);
  });
});
