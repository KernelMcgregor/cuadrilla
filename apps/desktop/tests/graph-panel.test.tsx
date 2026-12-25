// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PullsResult } from "../src/main/forge";
import type { GitGraph } from "../src/main/git";
import type { ServiceStatus } from "../src/main/service";
import { GraphPanel } from "../src/renderer/graph/GraphPanel";
import { FAR_BEHIND } from "../src/renderer/graph/overlay";
import type { TabId } from "../src/renderer/layout/model";
import { RevealContext } from "../src/renderer/layout/reveal";
import { onSelectAgent } from "../src/renderer/session/selection";
import type { LiveState } from "../src/renderer/tasks/state";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { graph } from "./fixtures/graph";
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

let pushState: (state: unknown) => void;
let pullsChanged: (branches: string[]) => void;
let current: LiveState | null;
let readGraph: ReturnType<typeof vi.fn<(project: string) => Promise<GitGraph>>>;
let readPulls: ReturnType<typeof vi.fn<(project: string) => Promise<PullsResult>>>;
let reveal: ReturnType<typeof vi.fn<(id: TabId) => void>>;

beforeEach(() => {
  current = null;
  readGraph = vi.fn(async () => graph());
  readPulls = vi.fn(async (): Promise<PullsResult> => ({
    ok: true,
    host: "github.com",
    pulls: [
      {
        branch: "task/m5-git",
        number: 7,
        title: "Graph panel",
        url: "https://github.com/my-org/my-app/pull/7",
        draft: false,
        checks: "failed",
        unresolved: 2,
        review: null,
      },
    ],
  }));
  reveal = vi.fn<(id: TabId) => void>();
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
      call: async () => ({}),
      current: async () => current,
      watchEvents: () => () => {},
      watchChat: () => () => {},
      onState: (callback) => {
        pushState = callback;
        return () => {};
      },
    },
    terminal: fakeTerminal().api,
    git: {
      ...noGit(),
      graph: readGraph,
      pulls: readPulls,
      onPullsChanged: (callback) => {
        pullsChanged = callback;
        return () => {};
      },
    },
    preview: fakePreview().api,
  };
});

afterEach(cleanup);

const LEAD = agent("lead-1a2b", {
  name: "fix-login",
  role: "lead",
  status: "running",
  branch: "orch/lead-1a2b",
});

function show(state: LiveState) {
  current = state;
  return render(
    <RevealContext.Provider value={reveal}>
      <GraphPanel />
    </RevealContext.Provider>,
  );
}

describe("GraphPanel", () => {
  it("reads the pull requests again when one changed on the host, not the graph", async () => {
    show(live([LEAD]));
    await screen.findByText("#7");
    const before = [readPulls.mock.calls.length, readGraph.mock.calls.length];
    readPulls.mockResolvedValueOnce({ ok: true, host: "github.com", pulls: [] });
    act(() => pullsChanged(["task/m5-git"]));
    await waitFor(() => expect(screen.queryByText("#7")).toBeNull());
    expect([readPulls.mock.calls.length, readGraph.mock.calls.length]).toEqual([
      before[0] + 1,
      before[1],
    ]);
  });

  it("waits for the live state", () => {
    render(<GraphPanel />);
    expect(screen.getByText("Waiting for the service…")).toBeTruthy();
  });

  it("says that it may be out of date while the service is not running", async () => {
    window.openfleet.service.status = async () => ({ ...RUNNING, state: "error" });
    show(live([LEAD]));
    expect(await screen.findByText(/may be out of date/)).toBeTruthy();
  });

  it("draws the project's commits and lists its branches with ahead and behind", async () => {
    show(live([LEAD]));
    await screen.findByText("c6 work");
    expect(readGraph).toHaveBeenCalledWith("my-app", undefined);
    for (const message of ["l1 work", "t2 work", "c1 work"]) {
      expect(screen.getByText(message)).toBeTruthy();
    }
    const list = screen.getByRole("list", { name: "Branches of my-app" });
    const task = within(list).getByRole("listitem", { name: "task/m5-git" });
    expect(within(task).getByText("2 ahead, 4 behind main")).toBeTruthy();
    const lead = within(list).getByRole("listitem", { name: "orch/lead-1a2b" });
    expect(within(lead).getByTitle("/work/my-app/.orch/worktrees/lead-1a2b")).toBeTruthy();
  });

  it("puts an agent's badge at its branch's head; a click selects it and shows the session", async () => {
    show(live([LEAD]));
    const selected: string[] = [];
    const stop = onSelectAgent((id) => selected.push(id));
    const badge = await screen.findByRole("button", { name: "Open fix-login's session" });
    // In the head commit's row.
    expect(badge.closest("[data-commit]")?.getAttribute("data-commit")).toBe("l1");
    expect(within(badge).getByTestId("status").getAttribute("data-status")).toBe("running");
    await userEvent.click(badge);
    expect(selected).toEqual(["lead-1a2b"]);
    expect(reveal).toHaveBeenCalledWith("chat");
    stop();
  });

  it("warns when a task branch is far behind the base", async () => {
    readGraph.mockResolvedValue(
      graph({
        branches: graph().branches.map((b) =>
          b.name === "task/m5-git" ? { ...b, behind: FAR_BEHIND + 14 } : b,
        ),
      }),
    );
    show(live([]));
    const warning = await screen.findByRole("alert");
    expect(warning.textContent).toBe(
      `task/m5-git is ${FAR_BEHIND + 14} commits behind main. Merge main into it.`,
    );
  });

  it("gives no warning when the task branch is close to the base", async () => {
    show(live([]));
    await screen.findByText("c6 work");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says when the log was cut short", async () => {
    readGraph.mockResolvedValue(graph({ truncated: true }));
    show(live([]));
    expect(await screen.findByText(/Only the latest \d+ commits are shown/)).toBeTruthy();
  });

  it("shows why the graph can't be read", async () => {
    readGraph.mockRejectedValue(new Error("git log failed"));
    show(live([]));
    expect(await screen.findByText("git log failed")).toBeTruthy();
  });

  it("reads the graph again when an agent's status changes, not on every state", async () => {
    show(live([LEAD]));
    await screen.findByText("c6 work");
    expect(readGraph).toHaveBeenCalledTimes(1);
    act(() => pushState(live([LEAD])));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(readGraph).toHaveBeenCalledTimes(1);
    act(() => pushState(live([{ ...LEAD, status: "done" }])));
    await waitFor(() => expect(readGraph).toHaveBeenCalledTimes(2));
  });

  it("keeps the last graph when reading it again fails", async () => {
    show(live([LEAD]));
    await screen.findByText("c6 work");
    readGraph.mockRejectedValue(new Error("git log failed"));
    act(() => pushState(live([{ ...LEAD, status: "done" }])));
    expect(await screen.findByText("git log failed")).toBeTruthy();
    expect(screen.getByText("c6 work")).toBeTruthy();
  });

  it("switches between projects", async () => {
    const state = live([LEAD]);
    state.projects.push({
      name: "other-app",
      path: "/work/other-app",
      base_branch: "main",
      agents: [],
    });
    show(state);
    await screen.findByText("c6 work");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Project" }), "other-app");
    await waitFor(() => expect(readGraph).toHaveBeenLastCalledWith("other-app", undefined));
  });

  it("shows a branch's pull request with its checks and unresolved threads", async () => {
    show(live([]));
    const list = await screen.findByRole("list", { name: "Branches of my-app" });
    const task = within(list).getByRole("listitem", { name: "task/m5-git" });
    const pr = await within(task).findByText("#7");
    expect(pr.getAttribute("title")).toBe("Graph panel");
    expect(within(task).getByText("checks failed")).toBeTruthy();
    expect(within(task).getByText("2 comments for you")).toBeTruthy();
    expect(readPulls).toHaveBeenCalledWith("my-app", undefined);
    const main = within(list).getByRole("listitem", { name: "main" });
    expect(within(main).queryByText(/^#/)).toBeNull();
  });

  it("draws the graph when the pull requests can't be read, and leaves saying so to the sidebar", async () => {
    readPulls.mockResolvedValue({ ok: false, error: "Sign in with `gh auth login`." });
    show(live([]));
    expect(await screen.findByText("c6 work")).toBeTruthy();
    expect(screen.queryByText("Sign in with `gh auth login`.")).toBeNull();
  });
});
