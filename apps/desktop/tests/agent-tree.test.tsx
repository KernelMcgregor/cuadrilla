// @vitest-environment jsdom

import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServiceStatus } from "../src/main/service";
import { RevealContext } from "../src/renderer/layout/reveal";
import { onSelectAgent } from "../src/renderer/session/selection";
import { TasksPanel } from "../src/renderer/tasks/TasksPanel";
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

let pushState: (state: unknown) => void;
let pushStatus: (status: ServiceStatus) => void;
let call: ReturnType<typeof vi.fn>;
let current: unknown;

beforeEach(() => {
  current = null;
  call = vi.fn(async () => ({}));
  window.openfleet = {
    folder: fakeFolder(),
    release: noRelease(),
    dictation: fakeDictation().api,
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
      watchEvents: () => () => {},
      call: call as unknown as typeof window.openfleet.agentd.call,
      current: async () => current,
      onState: (callback) => {
        pushState = callback;
        return () => {};
      },
    },
    terminal: fakeTerminal().api,
    git: noGit(),
    preview: fakePreview().api,
  };
});

afterEach(cleanup);

const TEAM = live(
  [
    agent("lead-1a2b", {
      name: "fix-login",
      role: "lead",
      model: "opus",
      status: "running",
      context: { tokens: 48_000, window: 200_000, percent: 24, compacted: false },
    }),
    agent("w-3f2a", { name: "tests", parent_id: "lead-1a2b", status: "waiting" }),
  ],
  { decisions: [{ id: 7, agent_id: "w-3f2a", state: "open" }] },
);

function row(name: string): HTMLElement {
  return screen.getByRole("listitem", { name });
}

async function showTeam() {
  current = TEAM;
  render(<TasksPanel />);
  return screen.findByRole("list", { name: "Agents of my-app" });
}

describe("TasksPanel", () => {
  it("waits for the first state", () => {
    render(<TasksPanel />);
    expect(screen.getByText("Waiting for the service…")).toBeTruthy();
  });

  it("shows each agent with its status, model, context and whether it waits on you", async () => {
    await showTeam();
    const lead = row("fix-login");
    expect(lead.dataset.depth).toBe("0");
    expect(within(lead).getByTestId("status").getAttribute("data-status")).toBe("running");
    expect(within(lead).getByText("lead")).toBeTruthy();
    expect(within(lead).getByText("opus")).toBeTruthy();
    expect(within(lead).getByText("ctx 24% · 48k of 200k")).toBeTruthy();
    expect(within(lead).queryByText("Waiting on you")).toBeNull();

    const worker = row("tests");
    expect(worker.dataset.depth).toBe("1");
    expect(within(worker).getByTestId("status").getAttribute("data-status")).toBe("waiting");
    expect(within(worker).getByText("Waiting on you")).toBeTruthy();
  });

  it("follows the live state", async () => {
    await showTeam();
    act(() =>
      pushState(live([agent("lead-1a2b", { name: "fix-login", status: "done", role: "lead" })])),
    );
    expect(within(row("fix-login")).getByTestId("status").getAttribute("data-status")).toBe(
      "done",
    );
    expect(screen.queryByRole("listitem", { name: "tests" })).toBeNull();
  });

  it("marks the tree stale while the service is not running", async () => {
    const list = await showTeam();
    act(() => pushStatus({ ...RUNNING, state: "restarting" }));
    expect(screen.getByText("The service is not running; this may be out of date.")).toBeTruthy();
    expect(list.closest("[data-stale]")?.getAttribute("data-stale")).toBe("true");
  });

  it("opens the New task dialog, which can't start while the service is down", async () => {
    await showTeam();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "New task" }));
    expect(screen.getByRole("dialog", { name: "New task" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => pushStatus({ ...RUNNING, state: "restarting" }));
    expect(
      (screen.getByRole("button", { name: "New task" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("says so when there is no project", async () => {
    current = live([], { projects: [] });
    render(<TasksPanel />);
    expect(await screen.findByText("No projects yet.")).toBeTruthy();
  });

  it("opens an agent's session from its name or its menu", async () => {
    current = TEAM;
    const reveal = vi.fn();
    const opened: string[] = [];
    const stop = onSelectAgent((id) => opened.push(id));
    render(
      <RevealContext.Provider value={reveal}>
        <TasksPanel />
      </RevealContext.Provider>,
    );
    await screen.findByRole("list", { name: "Agents of my-app" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "tests" }));
    await user.click(screen.getByRole("button", { name: "Actions for fix-login" }));
    await user.click(screen.getByRole("menuitem", { name: "Open session" }));
    stop();
    expect(opened).toEqual(["w-3f2a", "lead-1a2b"]);
    expect(reveal.mock.calls).toEqual([["session"], ["session"]]);
  });

  it("stops and compacts an agent", async () => {
    await showTeam();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Actions for fix-login" }));
    await user.click(screen.getByRole("menuitem", { name: "Stop" }));
    expect(call).toHaveBeenLastCalledWith("POST", "/api/agents/lead-1a2b/stop", {});

    await user.click(screen.getByRole("button", { name: "Actions for tests" }));
    await user.click(screen.getByRole("menuitem", { name: "Compact" }));
    expect(call).toHaveBeenLastCalledWith("POST", "/api/agents/w-3f2a/compact", {});
  });

  it("asks before archiving an agent with unmerged work", async () => {
    await showTeam();
    call.mockResolvedValueOnce({ confirm: "2 commits not merged" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Actions for tests" }));
    await user.click(screen.getByRole("menuitem", { name: "Archive" }));
    expect(call).toHaveBeenLastCalledWith("POST", "/api/agents/w-3f2a/archive", {});

    const ask = await screen.findByRole("alertdialog", { name: "Archive tests?" });
    expect(within(ask).getByText(/2 commits not merged/)).toBeTruthy();
    await user.click(within(ask).getByRole("button", { name: "Archive anyway" }));
    expect(call).toHaveBeenLastCalledWith("POST", "/api/agents/w-3f2a/archive", {
      confirm: true,
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("changes an agent's model and effort", async () => {
    await showTeam();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Actions for tests" }));
    await user.click(screen.getByRole("menuitem", { name: "Change model" }));
    const form = screen.getByRole("form", { name: "Model of tests" });
    const model = within(form).getByLabelText("Model");
    expect((model as HTMLInputElement).value).toBe("sonnet");
    await user.clear(model);
    await user.type(model, "opus");
    await user.selectOptions(within(form).getByLabelText("Effort"), "high");
    await user.click(within(form).getByRole("button", { name: "Save" }));
    expect(call).toHaveBeenLastCalledWith("POST", "/api/agents/w-3f2a/model", {
      model: "opus",
      effort: "high",
    });
    expect(screen.queryByRole("form", { name: "Model of tests" })).toBeNull();
  });

  it("clears the model to the default when left empty, and keeps what wasn't edited", async () => {
    await showTeam();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Actions for tests" }));
    await user.click(screen.getByRole("menuitem", { name: "Change model" }));
    const form = screen.getByRole("form", { name: "Model of tests" });
    await user.clear(within(form).getByLabelText("Model"));
    await user.click(within(form).getByRole("button", { name: "Save" }));
    // A missing key keeps the value: the effort stays whatever the agent inherits.
    expect(call).toHaveBeenLastCalledWith("POST", "/api/agents/w-3f2a/model", { model: null });
  });

  it("sends nothing when saved unchanged, so an inherited model stays inherited", async () => {
    await showTeam();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Actions for tests" }));
    await user.click(screen.getByRole("menuitem", { name: "Change model" }));
    const form = screen.getByRole("form", { name: "Model of tests" });
    await user.click(within(form).getByRole("button", { name: "Save" }));
    expect(call).not.toHaveBeenCalled();
    expect(screen.queryByRole("form", { name: "Model of tests" })).toBeNull();
  });

  it("keeps waiting when the bridge fails, without an unhandled rejection", async () => {
    window.openfleet.agentd.current = async () => {
      throw new Error("no main process");
    };
    window.openfleet.service.status = async () => {
      throw new Error("no main process");
    };
    render(<TasksPanel />);
    await act(async () => {});
    expect(screen.getByText("Waiting for the service…")).toBeTruthy();
  });

  it("shows agentd's error on the row", async () => {
    await showTeam();
    call.mockRejectedValueOnce(new Error("nothing to compact"));
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Actions for fix-login" }));
    await user.click(screen.getByRole("menuitem", { name: "Compact" }));
    expect((await within(row("fix-login")).findByRole("alert")).textContent).toBe(
      "nothing to compact",
    );
  });
});
