// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ShortenContext, shortener } from "../src/renderer/chat/paths";
import { ResultCard } from "../src/renderer/chat/ResultCard";

const ROLES = join(__dirname, "../../../services/agentd/src/agentd/roles");
const HASH = "0123456789abcdef0123456789abcdef01234567";

afterEach(cleanup);

/** One answer per role schema, with something in each of its fields. */
const ANSWERS: Record<string, Record<string, unknown>> = {
  worker: {
    status: "partial",
    summary: "Fixed **the login**.",
    branch: "fix-login-3f2a",
    commits: [{ hash: HASH, subject: "fix: refresh the token" }],
    tests: "`npm test`: 12 passed",
    open: ["The logout still fails"],
    memory: [{ title: "Use tabs", body: "Indent with tabs.", type: "preference", source: "tabs please" }],
  },
  reviewer: {
    verdict: "CHANGES_REQUESTED",
    findings: [
      { severity: "high", file: "src/api.ts", line: 12, problem: "No timeout", scenario: "It hangs" },
      { severity: "low", file: null, line: null, problem: "No note", scenario: "Nobody knows" },
    ],
    tests: "npm test: passed",
  },
  tester: {
    verdict: "FAIL",
    tests: "npm test: 1 failed",
    failures: [{ test: "logs in", expected: "200", actual: "401" }],
    commits: [{ hash: "abc1234", subject: "test: cover the login" }],
  },
  planner: {
    summary: "Two steps.",
    tasks: [
      {
        id: "t2",
        title: "Add the route",
        role: "worker",
        files: ["src/routes.ts"],
        depends_on: ["t1"],
        acceptance: ["It answers 200"],
      },
    ],
    risks: ["The API may change"],
    open_questions: ["Which port?"],
  },
  curator: {
    summary: "`map.md`: the new route.",
    memory: [
      {
        title: "Run the linter",
        body: "Before each commit.",
        type: "convention",
        source: "lint first",
        topic: "checks",
        provenance: "agent",
        recommendation: "This project",
      },
    ],
  },
};

const card = () => screen.getByRole("region", { name: "Result" });
const field = (label: string) => within(card()).getByText(label, { selector: "dt" }).nextElementSibling!;

/** Every text and number in the data. */
const leaves = (value: unknown): string[] =>
  value === null
    ? []
    : typeof value === "object"
      ? Object.values(value).flatMap(leaves)
      : [String(value)];

describe("ResultCard", () => {
  it("writes paths short, and whole in the raw answer", async () => {
    const tree = "/Users/dev/.orchestrator/worktrees/my-app/w-1";
    const shorten = shortener({ home: "/Users/dev", states: ["/Users/dev/.orchestrator"] });
    render(
      <ShortenContext value={shorten}>
        <ResultCard data={{ summary: `Changed ${tree}/src/a.ts`, files: [`${tree}/src/b.ts`] }} />
      </ShortenContext>,
    );
    const card = screen.getByRole("region", { name: "Result" });
    expect(card.textContent).toContain("Changed src/a.ts");
    expect(within(card).getByText("src/b.ts")).toBeTruthy();
    expect(card.textContent).not.toContain("/Users/");
    await userEvent.click(screen.getByRole("button", { name: "Show raw" }));
    expect(card.textContent).toContain(`${tree}/src/a.ts`);
  });

  it.each([
    ["6 new, 48 pass · tests/test_api.py", "6 new, 48 pass", "passed"],
    ["12 passed, no failures", "12 passed, no failures", "passed"],
    ["1 failed, 3 passed", "1 failed, 3 passed", "failed"],
    ["not run", "not run", undefined],
  ])("colours how the tests ended: %s", (tests, ended, tone) => {
    render(<ResultCard data={{ tests }} />);
    expect(field("Tests").textContent).toBe(tests);
    const said = field("Tests").firstElementChild as HTMLElement;
    expect([said.textContent, said.dataset.tone]).toEqual([ended, tone]);
  });

  it.each(Object.keys(ANSWERS))("shows all of a %s's answer, and none of its JSON", (role) => {
    const schema = JSON.parse(readFileSync(join(ROLES, `${role}.schema.json`), "utf8"));
    const data = ANSWERS[role];
    // A field the schema gains needs a look at how the card shows it.
    expect(Object.keys(data)).toEqual(Object.keys(schema.properties));
    render(<ResultCard data={data} />);
    const text = card().textContent!;
    expect(text).not.toMatch(/[{}]|\[object|_/);
    // The chat's header has the branch.
    const { status: _status, verdict: _verdict, branch: _branch, ...rest } = data;
    for (const leaf of leaves(rest)) {
      const drawn = leaf === HASH ? "0123456" : leaf.replace(/[*`]/g, "");
      expect(text.toLowerCase()).toContain(drawn.toLowerCase());
    }
  });

  it.each([
    [{ status: "done" }, "Done", "passed"],
    [{ status: "partial" }, "Partly done", "waiting"],
    [{ status: "blocked" }, "Blocked", "failed"],
    [{ verdict: "APPROVE" }, "Approved", "passed"],
    [{ verdict: "CHANGES_REQUESTED" }, "Changes requested", "waiting"],
    [{ verdict: "PASS" }, "Passed", "passed"],
    [{ verdict: "FAIL" }, "Failed", "failed"],
    [{ status: "needs_input" }, "Needs input", undefined],
    [{ status: "constructor" }, "Constructor", undefined],
  ])("says %j in words", (data, words, tone) => {
    render(<ResultCard data={data} />);
    expect(within(card()).getByText(words).dataset.tone).toBe(tone);
  });

  it("draws the summary's Markdown, and lists what is still open", () => {
    render(<ResultCard data={ANSWERS.worker} />);
    expect(within(card()).getByText("the login").tagName).toBe("STRONG");
    expect(within(field("Open") as HTMLElement).getAllByRole("listitem")).toHaveLength(1);
  });

  it("says where a finding is, and how bad", () => {
    render(<ResultCard data={ANSWERS.reviewer} />);
    const [first, second] = within(field("Findings") as HTMLElement).getAllByRole("listitem");
    expect(within(first).getByText("src/api.ts:12")).toBeTruthy();
    expect(within(first).getByText("High").dataset.tone).toBe("failed");
    expect(second.textContent).toBe("LowNo noteScenarioNobody knows");
  });

  it("leaves out what is empty", () => {
    render(
      <ResultCard
        data={{ status: "done", summary: "Fixed.", branch: null, commits: [], tests: "", open: [], memory: [] }}
      />,
    );
    expect(card().querySelector("dl")).toBeNull();
  });

  it("opens a commit in the graph", async () => {
    const onCommit = vi.fn();
    render(<ResultCard data={ANSWERS.worker} onCommit={onCommit} />);
    await userEvent.click(within(card()).getByRole("button", { name: "0123456 fix: refresh the token" }));
    expect(onCommit).toHaveBeenCalledWith(HASH);
  });

  it("links no commit without a graph, nor one that is no hash", () => {
    const { rerender } = render(<ResultCard data={ANSWERS.worker} />);
    expect(within(card()).getAllByRole("button")).toHaveLength(1);
    const data = { commits: [{ hash: "pending", subject: "not made yet" }] };
    rerender(<ResultCard data={data} onCommit={() => {}} />);
    expect(within(card()).getAllByRole("button")).toHaveLength(1);
    expect(card().textContent).toContain("pending not made yet");
  });

  it.each([
    [{ colour: "red", nested: { deep_key: { on: true, n: 3 } }, commits: "none" }],
    [[{ a_b: 1 }, "two", ["three"]]],
  ])("shows an unknown shape as labelled fields: %j", (data) => {
    render(<ResultCard data={data} />);
    const text = card().textContent!;
    expect(text).not.toMatch(/[{}_]|\[/);
    for (const leaf of leaves(data)) expect(text).toContain(leaf === "true" ? "Yes" : leaf);
  });

  it("keeps the JSON one click away", async () => {
    render(<ResultCard data={ANSWERS.tester} />);
    expect(screen.queryByLabelText("Raw result")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Show raw" }));
    expect(JSON.parse(screen.getByLabelText("Raw result").textContent!)).toEqual(ANSWERS.tester);
    await userEvent.click(screen.getByRole("button", { name: "Hide raw" }));
    expect(screen.queryByLabelText("Raw result")).toBeNull();
  });
});
