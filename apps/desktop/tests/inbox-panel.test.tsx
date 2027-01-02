// @vitest-environment jsdom

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServiceStatus } from "../src/main/service";
import type { ListedChat } from "../src/renderer/chats/list";
import {
  answerBody,
  answerPath,
  finishedChats,
  openDecisions,
  planFacts,
  questionsOf,
} from "../src/renderer/inbox/inbox";
import { InboxButton } from "../src/renderer/inbox/InboxButton";
import { InboxPanel } from "../src/renderer/inbox/InboxPanel";
import { RevealContext, TryContext } from "../src/renderer/layout/reveal";
import { selectedPlan, writingPlan } from "../src/renderer/plan/selection";
import { selectAgent, selectedAgent, takeWriting } from "../src/renderer/session/selection";
import type { DecisionView } from "../src/renderer/tasks/state";
import { fakeDiagram } from "./fixtures/diagram";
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
    diagram: fakeDiagram(),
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
/** The question's row, with its form open. */
async function answering(id: number) {
  const row = await card(id);
  await userEvent.click(within(row).getByRole("button", { name: "Answer" }));
  return row;
}

const PLAN_TEXT = `# Plan: fix the login

## Steps
1. core: Find why the session is lost (10 min)
2. core: Keep it across a reload (~1.5 h)
3. both: Tests (5-10 min)
`;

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

describe("planFacts", () => {
  it("counts the steps, the workers named, and the time when every step has one", () => {
    expect(planFacts(PLAN_TEXT)).toBe("3 steps, 1 worker, about 110 minutes.");
    expect(planFacts(PLAN_TEXT.replace(" (10 min)", ""))).toBe("3 steps, 1 worker.");
    expect(planFacts("1. Rename the file")).toBe("1 step.");
    expect(planFacts("# Plan\n\nJust do it.")).toBeNull();
  });
});

describe("InboxPanel", () => {
  it("draws an issue's card, which answers it", async () => {
    const where = { source: "github", name: "web", host: "GitHub", at: "github.com/my-org/web", public: true, labels: [] };
    const candidate = {
      action: "create", heading: "New issue", confirm: "File it", asks: "", where, issue: null,
      title: "Login fails", body: "It does", labels: [], unlabel: [], issues: [], version: "a1b2",
    };
    decisions = [decision(8, { kind: "issue_action", candidate })];
    render(<InboxPanel chats={[]} />);
    await userEvent.click(within(await card(8)).getByRole("button", { name: "File it" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/decisions/8/answer", { answer: "File it", version: "a1b2" });
  });

  it("says what waits and of which chat, and what happens without an answer in the form", async () => {
    render(<InboxPanel chats={[{ ...FINISHED, id: "lead-1a2b", title: "Pick a store" }]} />);

    const question = await card(2);
    expect(within(question).getByText("Pick a store: question for you")).toBeTruthy();
    expect(within(question).getByText("Which port?")).toBeTruthy();
    expect(within(await card(3)).getByText("Pick a store: 2 questions for you")).toBeTruthy();
    expect(within(await card(4)).getByText("Pick a store: plan ready")).toBeTruthy();
    const memory = await card(5);
    expect(within(memory).getByText("Use Postgres")).toBeTruthy();
    expect(within(memory).getByText("The app's database is Postgres.")).toBeTruthy();
    expect(screen.getByText("4 need you")).toBeTruthy();

    await answering(2);
    expect(within(question).getByText("Recommended: 8790")).toBeTruthy();
    const without = "Without an answer: lead waits for your answer.";
    expect(within(question).getByText(without)).toBeTruthy();
  });

  it("names the agent when its chat is not known, and never the plan's path", async () => {
    render(<InboxPanel />);
    const plan = await card(4);
    expect(within(plan).getByText("lead: plan ready")).toBeTruthy();
    expect(plan.textContent).not.toContain(".agents/");
  });

  it("approves a plan in place, once it says what it holds", async () => {
    call.mockImplementation(async (method: string) =>
      method === "GET" ? { decision_id: 4, agent_id: "lead-1a2b", text: PLAN_TEXT } : {},
    );
    render(<InboxPanel />);
    const plan = await card(4);
    expect(await within(plan).findByText("3 steps, 1 worker, about 110 minutes.")).toBeTruthy();
    await userEvent.click(within(plan).getByRole("button", { name: "Approve" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/decisions/4/answer", { answer: "Approve" });
  });

  it("opens the plan instead of dropping comments not sent", async () => {
    const reveal = vi.fn();
    render(
      <RevealContext.Provider value={reveal}>
        <InboxPanel />
      </RevealContext.Provider>,
    );
    writingPlan(4, true);
    try {
      await userEvent.click(within(await card(4)).getByRole("button", { name: "Approve" }));
    } finally {
      writingPlan(4, false);
    }
    expect(reveal).toHaveBeenCalledWith("plan");
    expect(call).not.toHaveBeenCalledWith("POST", expect.anything(), expect.anything());
  });

  it("answers a question with an option", async () => {
    const user = userEvent.setup();
    render(<InboxPanel />);
    const question = await answering(2);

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
    const questions = await answering(3);

    await user.click(within(questions).getByRole("button", { name: "Send" }));
    expect(within(questions).getByText("Answer every question first.")).toBeTruthy();
    expect(call).not.toHaveBeenCalledWith("POST", expect.anything(), expect.anything());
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
    const question = await answering(2);
    failNext = "decision #2 is already closed";

    await user.click(within(question).getByRole("button", { name: "8790" }));
    await user.click(within(question).getByRole("button", { name: "Send" }));

    expect((await within(question).findByRole("alert")).textContent).toBe(
      "decision #2 is already closed",
    );
    const send = within(question).getByRole("button", { name: "Send" });
    expect(send).toHaveProperty("disabled", false);
  });

  it("opens a plan review in the Plan tab", async () => {
    const user = userEvent.setup();
    const reveal = vi.fn();
    render(
      <RevealContext.Provider value={reveal}>
        <InboxPanel />
      </RevealContext.Provider>,
    );
    const plan = await card(4);

    await user.click(within(plan).getByRole("button", { name: "Open plan" }));

    expect(selectedPlan()).toBe(4);
    expect(reveal).toHaveBeenCalledWith("plan");
    expect(call).not.toHaveBeenCalledWith("POST", expect.anything(), expect.anything());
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
    expect(call).not.toHaveBeenCalledWith("POST", expect.anything(), expect.anything());
  });

  it("has no way to the chat of a removed agent", async () => {
    decisions = [decision(2, { agent_state: "gone" })];
    render(<InboxPanel />);
    const question = await card(2);

    expect(within(question).getByText("Its agent was removed")).toBeTruthy();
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
    expect(within(result).getByText("Moved to In review.")).toBeTruthy();
    expect(screen.getByText("1 needs you · 1 finished")).toBeTruthy();
    await user.click(within(result).getByRole("button", { name: "Fix the login: agents finished" }));

    expect(selectedAgent()).toBe("fix-login-3f2a");
    expect(reveal).toHaveBeenCalledWith("chat");
  });

  describe("a finished chat's next step", () => {
    const OUTCOME_PATH = "/api/projects/my-app/chats/fix-login-3f2a/outcome";
    const REPO = {
      ...{ name: null, files: 1, added: 2, removed: 1, commits: 1, uncommitted: 0 },
      pull_request: null,
    };
    const OUTCOME = { state: "in_review", ended: "done", said: "", repos: [REPO], next: null };
    const STEPS = ["Test it", "Land", "Mark done", "Commit the changes", "Tell the lead how to go on"];

    /** The row once its outcome was read, and what its buttons open and mark as read. */
    async function finished(outcome: object | null) {
      decisions = [];
      selectAgent("another-5e6f");
      call.mockImplementation(async (_method: string, path: string) => {
        if (path === OUTCOME_PATH && outcome !== null) return outcome;
        throw new Error("no route");
      });
      const [reveal, tryIt, onRead] = [vi.fn(), vi.fn(), vi.fn()];
      render(
        <RevealContext.Provider value={reveal}>
          <TryContext.Provider value={tryIt}>
            <InboxPanel finished={[FINISHED]} onRead={onRead} />
          </TryContext.Provider>
        </RevealContext.Provider>,
      );
      const row = await screen.findByRole("listitem", { name: "Chat Fix the login" });
      await waitFor(() => expect(call).toHaveBeenCalledWith("GET", OUTCOME_PATH));
      return { row: within(row), reveal, tryIt, onRead };
    }

    it.each([
      ["Land", { next: "land" }, "chat"],
      ["Mark done", { next: "mark_done" }, "chat"],
      ["Commit the changes", { repos: [{ ...REPO, uncommitted: 2 }] }, "changes"],
      ["Tell the lead how to go on", { ended: "failed" }, "chat"],
    ])("is %s, which opens the chat there and does nothing else", async (name, fields, tab) => {
      const { row, reveal, onRead } = await finished({ ...OUTCOME, ...fields });
      await userEvent.click(await row.findByRole("button", { name }));

      expect(row.getAllByRole("button")).toHaveLength(2); // its title, and the one step
      expect(selectedAgent()).toBe("fix-login-3f2a");
      expect(reveal.mock.calls).toEqual([[tab]]);
      expect(Object.keys(onRead.mock.calls[0][0])).toEqual(["chat:fix-login-3f2a"]);
      expect(call).not.toHaveBeenCalledWith("POST", expect.anything(), expect.anything());
      // Only what is yours to write puts the cursor in the composer.
      expect(takeWriting("fix-login-3f2a")).toBe(name === "Tell the lead how to go on");
    });

    it("is Test it, in the Preview of that chat", async () => {
      const { row, reveal, tryIt } = await finished({ ...OUTCOME, next: "test" });
      await userEvent.click(await row.findByRole("button", { name: "Test it" }));

      expect(tryIt.mock.calls).toEqual([["fix-login-3f2a"]]);
      expect(reveal).not.toHaveBeenCalled();
    });

    it.each([
      ["nothing is left to do", OUTCOME],
      ["the chat has moved on since", { ...OUTCOME, state: "working", next: "land" }],
      ["it is a step this app doesn't know", { ...OUTCOME, next: "open_pr" }],
      ["it can't be read", null],
    ])("is not there when %s", async (_why, outcome) => {
      const { row } = await finished(outcome);
      await new Promise((resolve) => setTimeout(resolve)); // the answer is in
      for (const name of STEPS) expect(row.queryByRole("button", { name })).toBeNull();
      expect(row.getByRole("button", { name: "Fix the login: agents finished" })).toBeTruthy();
    });
  });

  it("draws a question's Markdown, and answers with an option as the agent wrote it", async () => {
    decisions = [decision(2, { question: "Which **port**?", options: ["`8790`"], recommendation: "`8790`" })];
    render(<InboxPanel />);
    expect(within(await card(2)).getByText("port").tagName).toBe("STRONG");
    const row = await answering(2);
    expect(within(row).getByText("port").tagName).toBe("STRONG");
    await userEvent.click(within(row).getByRole("button", { name: "8790" }));
    await userEvent.click(within(row).getByRole("button", { name: "Send" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/decisions/2/answer", { answer: "`8790`" });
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

  it("puts read results away until the chat moves on; decisions stay", async () => {
    let at = "2026-12-20T10:00:00Z";
    let stored: unknown = null;
    window.openfleet.layout = {
      load: async () => stored,
      save: async (_key, value) => {
        stored = value;
      },
    };
    call.mockImplementation(async (method: string, path: string) =>
      method === "GET" && path === "/api/projects/my-app/chats"
        ? { chats: [{ ...FINISHED, last_activity: at }] }
        : {},
    );
    const state = live([agent("lead-1a2b", { role: "lead" })], { decisions });
    const { unmount } = render(<InboxButton state={state} />);
    await userEvent.click(await screen.findByRole("button", { name: "Inbox 5" }));
    expect((await card(2)).dataset.unread).toBe("true");
    await userEvent.click(screen.getByRole("button", { name: "Mark all read" }));
    expect(screen.getByRole("button", { name: "Inbox 4" })).toBeTruthy();
    expect((await card(2)).dataset.unread).toBeUndefined();
    await vi.waitFor(() => expect(stored).not.toBeNull());
    expect(screen.queryByRole("button", { name: "Mark all read" })).toBeNull();

    // Kept for the next window, and the result is back once the chat worked again.
    unmount();
    const again = render(<InboxButton state={state} />);
    expect(await screen.findByRole("button", { name: "Inbox 4" })).toBeTruthy();
    again.unmount();
    at = "2026-12-20T12:00:00Z";
    render(<InboxButton state={state} />);
    expect(await screen.findByRole("button", { name: "Inbox 5" })).toBeTruthy();
  });

  it("keeps a chat whose last turn failed until it is opened", async () => {
    const onRead = vi.fn();
    decisions = [];
    const failed = { ...FINISHED, id: "a-9", title: "Sync", lead: { status: "failed" } };
    render(<InboxPanel finished={[FINISHED, failed]} onRead={onRead} />);
    expect(await screen.findByRole("button", { name: "Sync: the last turn failed" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Mark all read" }));
    expect(Object.keys(onRead.mock.calls[0][0])).toEqual(["chat:fix-login-3f2a"]);
  });

  it("keeps a mark made before the stored ones were read, and those of another window", async () => {
    let answer: (stored: unknown) => void = () => {};
    let stored: unknown = { read: { "decision:3": CARD.created_at } };
    window.openfleet.layout = {
      load: vi
        .fn(async (): Promise<unknown> => stored)
        .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve))),
      save: async (_key, value) => {
        stored = value;
      },
    };
    const state = live([agent("lead-1a2b", { role: "lead" })], { decisions });
    render(<InboxButton state={state} />);
    await userEvent.click(await screen.findByRole("button", { name: "Inbox 4" }));
    await answering(2);
    answer({ read: {} });
    await vi.waitFor(() =>
      expect(Object.keys((stored as { read: object }).read)).toEqual(["decision:3", "decision:2"]),
    );
    await waitFor(() =>
      expect(screen.getByRole("listitem", { name: "Decision #2" }).dataset.unread).toBeUndefined(),
    );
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
