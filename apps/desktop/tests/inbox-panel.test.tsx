// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServiceStatus } from "../src/main/service";
import { answerBody, answerPath, openDecisions, questionsOf } from "../src/renderer/inbox/inbox";
import { InboxPanel } from "../src/renderer/inbox/InboxPanel";
import { RevealContext } from "../src/renderer/layout/reveal";
import { selectedPlan } from "../src/renderer/plan/selection";
import type { DecisionView } from "../src/renderer/tasks/state";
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
    dictation: fakeDictation().api,
    issues: noIssues(),
    service: { status: async () => RUNNING, onStatus: () => () => {} },
    appearance: { load: async () => null, save: async () => {}, onChanged: () => () => {} },
    layout: { load: async () => null, save: async () => {} },
    agentd: {
      watchEvents: () => () => {},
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
  it("shows who asked, why, and what happens without an answer", async () => {
    render(<InboxPanel />);

    const question = await card(2);
    expect(within(question).getByText("Question")).toBeTruthy();
    expect(within(question).getByText("lead · my-app · 10:15")).toBeTruthy();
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
    expect(await within(question).findByText("Answered.")).toBeTruthy();
    expect(within(question).getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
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

  it("says so when nothing waits", async () => {
    decisions = [];
    render(<InboxPanel />);

    expect(await screen.findByText("Nothing is waiting on you.")).toBeTruthy();
  });
});
