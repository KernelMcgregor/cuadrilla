// @vitest-environment jsdom

import { noIssues } from "./fixtures/git";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { CheckLogResult, PullView, PullViewResult } from "../src/main/pullView";
import type { ServiceStatus } from "../src/main/service";
import { PullPanel } from "../src/renderer/pr/PullPanel";
import { selectAgent } from "../src/renderer/session/selection";
import type { LiveState } from "../src/renderer/tasks/state";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { BRANCH, recordedView } from "./fixtures/forge";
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

const LEAD = agent("lead-1a2b", { name: "lead", role: "lead", status: "running", branch: BRANCH });
const THEME = agent("theme-3f2a", {
  name: "theme",
  parent_id: LEAD.id,
  branch: null,
  owned_paths: ["src/"],
});

let call: ReturnType<
  typeof vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>
>;

let pushState: (state: unknown) => void;
let readPull: ReturnType<typeof vi.fn<(agentId: string) => Promise<PullViewResult>>>;
let readLog: ReturnType<
  typeof vi.fn<(agentId: string, checkId: string) => Promise<CheckLogResult>>
>;

// Read once through the real adapter: a read per render would leave the panel's waits racing
// Octokit on a loaded machine.
let recorded: PullView;

beforeAll(async () => {
  recorded = await recordedView("github", "openPull");
});

beforeEach(() => {
  readPull = vi.fn(async (): Promise<PullViewResult> => ({
    ok: true,
    branch: BRANCH,
    view: structuredClone(recorded),
  }));
  readLog = vi.fn(async (): Promise<CheckLogResult> => ({
    ok: true,
    log: "$ pnpm test\nFAIL test/login.test.ts\n",
  }));
  const state: LiveState = live([LEAD, THEME]);
  call = vi.fn(async () => ({}));
  window.openfleet = {
    folder: fakeFolder(),
    release: noRelease(),
    dictation: fakeDictation().api,
    issues: noIssues(),
    service: { status: async () => RUNNING, onStatus: () => () => {} },
    appearance: { load: async () => null, save: async () => {}, onChanged: () => () => {} },
    layout: { load: async () => null, save: async () => {} },
    agentd: {
      call,
      current: async () => state,
      watchEvents: () => () => {},
      onState: (callback) => {
        pushState = callback;
        return () => {};
      },
    },
    terminal: fakeTerminal().api,
    git: {
      graph: async () => {
        throw new Error("not used");
      },
      pulls: async () => ({ ok: false, error: "not used" }),
      issueSource: async () => ({ kind: "host" }),
      setIssueSource: async () => {},
      issues: async () => ({ ok: false, error: "not used" }),
      issue: async () => ({ ok: false, error: "not used" }),
      assignIssue: async () => ({ ok: false, error: "not used" }),
      reviewRequests: async () => ({ ok: true, host: "github.com", requests: [] }),
      startReview: async () => ({ ok: false, error: "not used" }),
      reviewDraft: async () => ({ ok: false, error: "not used" }),
      submitReview: async () => ({ ok: false, error: "not used" }),
      pull: readPull,
      checkLog: readLog,
    },
    preview: fakePreview().api,
  };
  selectAgent(LEAD.id);
});

afterEach(cleanup);

describe("PullPanel", () => {
  it("shows the task's pull request with its checks", async () => {
    render(<PullPanel />);
    await screen.findByText("feat: dark theme");
    expect(readPull).toHaveBeenCalledWith(LEAD.id);
    expect(screen.getByText("Draft")).toBeTruthy();
    expect(screen.getByText("2 unresolved", { exact: false })).toBeTruthy();
    const checks = screen.getByRole("region", { name: "Checks" });
    expect(within(checks).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "testfailureShow log",
      "lintin progress",
      "ci/legacyfailureShow log",
      "deploy/previewin progress",
    ]);
  });

  it("shows a failed check's log on demand, read once", async () => {
    render(<PullPanel />);
    const checks = await screen.findByRole("region", { name: "Checks" });
    const [show] = within(checks).getAllByRole("button", { name: "Show log" });
    await userEvent.click(show);
    const log = await screen.findByLabelText("Log of test");
    expect(log.textContent).toContain("FAIL test/login.test.ts");
    expect(readLog).toHaveBeenCalledWith(LEAD.id, "run:60000001");
    await userEvent.click(within(checks).getByRole("button", { name: "Hide log" }));
    expect(screen.queryByLabelText("Log of test")).toBeNull();
    await userEvent.click(within(checks).getAllByRole("button", { name: "Show log" })[0]);
    expect(readLog).toHaveBeenCalledTimes(1);
  });

  it("drops a log read for an earlier head when a new commit is pushed", async () => {
    render(<PullPanel />);
    const checks = await screen.findByRole("region", { name: "Checks" });
    await userEvent.click(within(checks).getAllByRole("button", { name: "Show log" })[0]);
    await screen.findByLabelText("Log of test");
    const pushed = structuredClone(recorded);
    pushed.pull.headSha = "4".repeat(40);
    readPull.mockResolvedValue({ ok: true, branch: BRANCH, view: pushed });
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(screen.queryByLabelText("Log of test")).toBeNull());
    await userEvent.click(within(checks).getAllByRole("button", { name: "Show log" })[0]);
    await screen.findByLabelText("Log of test");
    expect(readLog).toHaveBeenCalledTimes(2);
  });

  it("says why a log can't be read", async () => {
    readLog.mockResolvedValue({
      ok: false,
      error: "github does not support logs of commit statuses (open the check's link instead)",
    });
    render(<PullPanel />);
    const checks = await screen.findByRole("region", { name: "Checks" });
    await userEvent.click(within(checks).getAllByRole("button", { name: "Show log" })[1]);
    const why = await within(checks).findByText(/does not support logs of commit statuses/);
    expect(why).toBeTruthy();
    expect(within(checks).getByText("https://ci.example.com/builds/1")).toBeTruthy();
  });

  it("shows the diff by file, with each thread under its line and bots marked", async () => {
    render(<PullPanel />);
    const files = await screen.findByRole("region", { name: "Files" });
    expect(within(files).getByText("2 files changed")).toBeTruthy();
    const rows = within(files).getAllByRole("row");
    const pushed = rows.findIndex((row) => row.textContent?.includes('+themes.push("dark");'));
    // The thread is the row after the line it points at.
    const thread = within(rows[pushed + 1]).getByRole("article", { name: "Review thread" });
    expect(within(thread).getByText(/Pushing onto a shared array/)).toBeTruthy();
    const authors = within(thread)
      .getAllByText((_, el) => el?.className === "author")
      .map((el) => el.textContent);
    expect(authors).toEqual(["coderabbitai[bot]bot", "dev-two"]);
    // A thread on the whole file sits above its diff; one on a file gone from it, at the end.
    expect(within(files).getByText("Mention the theme setting here.")).toBeTruthy();
    const elsewhere = screen.getByRole("region", { name: "Threads on other files" });
    expect(within(elsewhere).getByText("src/old-theme.ts:10")).toBeTruthy();
    expect(within(elsewhere).getByText("resolved")).toBeTruthy();
    expect(within(elsewhere).getByText("outdated")).toBeTruthy();
  });

  it("shows host text as text, never as markup", async () => {
    const view = structuredClone(recorded);
    view.pull.title = "<img src=x onerror=alert(1)> title";
    readPull.mockResolvedValue({ ok: true, branch: BRANCH, view });
    const { container } = render(<PullPanel />);
    await screen.findByText("<img src=x onerror=alert(1)> title", { exact: false });
    expect(container.querySelector("img")).toBeNull();
  });

  it("says when the branch has no pull request, or why none can be read", async () => {
    readPull.mockResolvedValueOnce({ ok: true, branch: BRANCH, view: null });
    render(<PullPanel />);
    expect(await screen.findByText(BRANCH)).toBeTruthy();
    expect(screen.getByText(/No pull request from/)).toBeTruthy();
    readPull.mockResolvedValueOnce({ ok: false, error: "No github token for github.com from gh." });
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText("No github token for github.com from gh.")).toBeTruthy();
  });

  it("reads again when an agent of the project changes status", async () => {
    render(<PullPanel />);
    await screen.findByText("feat: dark theme");
    await waitFor(() => expect(readPull).toHaveBeenCalledTimes(1));
    act(() => pushState(live([{ ...LEAD, status: "done" }])));
    await waitFor(() => expect(readPull).toHaveBeenCalledTimes(2));
  });

  it("follows the selected agent", async () => {
    render(<PullPanel />);
    await screen.findByText("feat: dark theme");
    act(() => selectAgent("worker-9"));
    await waitFor(() => expect(readPull).toHaveBeenLastCalledWith("worker-9"));
  });
});

describe("PullPanel cleans up a merged task", () => {
  const merged = () => {
    const view = structuredClone(recorded);
    view.pull.state = "merged";
    readPull.mockResolvedValue({ ok: true, branch: BRANCH, view });
  };

  it("offers no cleanup while the pull request is open", async () => {
    render(<PullPanel />);
    await screen.findByText("feat: dark theme");
    expect(screen.queryByRole("button", { name: "Clean up the task" })).toBeNull();
  });

  it("removes the task once confirmed, giving agentd the merged head", async () => {
    merged();
    call.mockResolvedValue({ removed: [THEME.id, LEAD.id] });
    render(<PullPanel />);
    const section = await screen.findByRole("region", { name: "Clean up" });
    await userEvent.click(within(section).getByRole("button", { name: "Clean up the task" }));
    await userEvent.click(within(section).getByRole("button", { name: "Cancel" }));
    expect(call).not.toHaveBeenCalled();
    await userEvent.click(within(section).getByRole("button", { name: "Clean up the task" }));
    await userEvent.click(within(section).getByRole("button", { name: "Remove" }));
    expect(call).toHaveBeenCalledWith("POST", `/api/agents/${LEAD.id}/cleanup`, {
      merged_head: recorded.pull.headSha,
    });
    const done = "Cleaned up: removed 2 agents with their worktrees and branches.";
    expect((await screen.findByRole("status")).textContent).toBe(done);
    // The task leaves the live state, and its pull request can't be read any more.
    readPull.mockResolvedValue({ ok: false, error: "This agent's task has no branch." });
    act(() => pushState(live([])));
    await waitFor(() => expect(readPull).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("status").textContent).toBe(done);
  });

  it("says why agentd refused", async () => {
    merged();
    call.mockRejectedValue(new Error("the task was not cleaned up: lead-1a2b has 1 commit"));
    render(<PullPanel />);
    const section = await screen.findByRole("region", { name: "Clean up" });
    await userEvent.click(within(section).getByRole("button", { name: "Clean up the task" }));
    await userEvent.click(within(section).getByRole("button", { name: "Remove" }));
    expect((await within(section).findByRole("status")).textContent).toBe(
      "the task was not cleaned up: lead-1a2b has 1 commit",
    );
  });
});

describe("PullPanel sends review threads to the task's lead", () => {
  const sentMessage = () => {
    const [method, path, body] = call.mock.calls.at(-1)!;
    expect([method, path]).toEqual(["POST", `/api/agents/${LEAD.id}/messages`]);
    return (body as { message: string }).message;
  };

  it("sends one thread, naming the member that owns its file", async () => {
    render(<PullPanel />);
    const files = await screen.findByRole("region", { name: "Files" });
    const [first] = within(files).getAllByRole("button", { name: "Send to agent" });
    await userEvent.click(first);
    const status = await screen.findByRole("status");
    expect(status.textContent).toBe("Sent a thread to lead.");
    const message = sentMessage();
    expect(message).toContain("## Thread 1: `src/theme.ts:2`");
    expect(message).toContain("Owner: theme (`theme-3f2a`)");
    expect(message).toContain("Do not resolve the threads");
  });

  it("sends every unresolved thread in one message, resolvable when allowed", async () => {
    render(<PullPanel />);
    const bar = await screen.findByRole("region", { name: "Send to the lead" });
    await userEvent.click(within(bar).getByRole("checkbox"));
    await userEvent.click(within(bar).getByRole("button", { name: "Send all unresolved (2)" }));
    expect(call).toHaveBeenCalledTimes(1);
    const message = sentMessage();
    expect(message).toContain("2 review threads on pull request #7");
    expect(message).toContain("`README.md`");
    expect(message).not.toContain("src/old-theme.ts"); // resolved
    expect(message).toContain("The user allows you to resolve each thread");
  });

  it("offers no Send to agent on a resolved thread", async () => {
    render(<PullPanel />);
    const elsewhere = await screen.findByRole("region", { name: "Threads on other files" });
    expect(within(elsewhere).queryByRole("button", { name: "Send to agent" })).toBeNull();
  });

  it("says why a message couldn't be sent", async () => {
    call.mockRejectedValueOnce(new Error("agent lead-1a2b is taken over"));
    render(<PullPanel />);
    const bar = await screen.findByRole("region", { name: "Send to the lead" });
    await userEvent.click(within(bar).getByRole("button", { name: /Send all unresolved/ }));
    expect((await screen.findByRole("status")).textContent).toBe("agent lead-1a2b is taken over");
  });
});
