// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GitGraph } from "../src/main/git";
import type { ServiceStatus } from "../src/main/service";
import { GraphPanel } from "../src/renderer/graph/GraphPanel";
import { FAR_BEHIND } from "../src/renderer/graph/overlay";
import type { PanelId } from "../src/renderer/layout/model";
import { RevealContext } from "../src/renderer/layout/reveal";
import { onSelectAgent } from "../src/renderer/session/selection";
import type { LiveState } from "../src/renderer/tasks/state";
import { graph } from "./fixtures/graph";
import { agent, live } from "./fixtures/live";
import { fakeTerminal } from "./fixtures/terminal";

const RUNNING: ServiceStatus = {
  state: "running",
  port: 8790,
  version: "0.1.0",
  owned: true,
  pid: 42,
  error: null,
};

let pushState: (state: unknown) => void;
let current: LiveState | null;
let readGraph: ReturnType<typeof vi.fn<(project: string) => Promise<GitGraph>>>;
let reveal: ReturnType<typeof vi.fn<(id: PanelId) => void>>;

beforeEach(() => {
  current = null;
  readGraph = vi.fn(async () => graph());
  reveal = vi.fn<(id: PanelId) => void>();
  window.openfleet = {
    service: { status: async () => RUNNING, onStatus: () => () => {} },
    layout: { load: async () => null, save: async () => {} },
    agentd: {
      call: async () => ({}),
      current: async () => current,
      onState: (callback) => {
        pushState = callback;
        return () => {};
      },
    },
    terminal: fakeTerminal().api,
    git: { graph: readGraph },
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
  it("waits for the live state", () => {
    render(<GraphPanel />);
    expect(screen.getByText("Waiting for the service…")).toBeTruthy();
  });

  it("draws the project's commits and lists its branches with ahead and behind", async () => {
    show(live([LEAD]));
    await screen.findByText("c6 work");
    expect(readGraph).toHaveBeenCalledWith("my-app");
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
    expect(reveal).toHaveBeenCalledWith("session");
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
    await waitFor(() => expect(readGraph).toHaveBeenLastCalledWith("other-app"));
  });
});
