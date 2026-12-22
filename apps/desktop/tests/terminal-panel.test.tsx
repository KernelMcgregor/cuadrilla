// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { changeAppearance, DEFAULT_APPEARANCE } from "../src/renderer/design/appearance";
import type { ServiceStatus } from "../src/main/service";
import { RevealContext } from "../src/renderer/layout/reveal";
import { selectAgent } from "../src/renderer/session/selection";
import type { ServerView } from "../src/renderer/tasks/state";
import { TasksPanel } from "../src/renderer/tasks/TasksPanel";
import { selectTerminal, terminalSelection } from "../src/renderer/terminal/selection";
import { TerminalPanel } from "../src/renderer/terminal/TerminalPanel";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { agent, live } from "./fixtures/live";
import { inChat } from "./fixtures/openChat";
import { fakePreview, type FakePreview } from "./fixtures/preview";
import { fakeTerminal, terminalInfo } from "./fixtures/terminal";
import { noRelease } from "./fixtures/release";

// xterm.js needs a canvas and real layout: a stand-in records what it is given.
const xterm = vi.hoisted(() => ({
  instances: [] as {
    written: string[];
    typed: ((data: string) => void) | null;
    disposed: boolean;
    options: { fontSize?: number };
    select: ((text: string) => void) | null;
  }[],
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    record = {
      written: [] as string[],
      typed: null as ((data: string) => void) | null,
      disposed: false,
      options: {} as { fontSize?: number },
      select: null as ((text: string) => void) | null,
    };
    options = this.record.options;
    selection = "";
    constructor() {
      xterm.instances.push(this.record);
    }
    loadAddon() {}
    open() {}
    focus() {}
    write(data: string) {
      this.record.written.push(data);
    }
    onData(listener: (data: string) => void) {
      this.record.typed = listener;
      return { dispose() {} };
    }
    onResize() {
      return { dispose() {} };
    }
    onSelectionChange(listener: () => void) {
      this.record.select = (text: string) => {
        this.selection = text;
        listener();
      };
      return { dispose() {} };
    }
    getSelection() {
      return this.selection;
    }
    dispose() {
      this.record.disposed = true;
    }
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));

const RUNNING: ServiceStatus = {
  state: "running",
  port: 8790,
  version: "0.1.0",
  owned: true,
  pid: 42,
  error: null,
};

let terminal: ReturnType<typeof fakeTerminal>;
let preview: FakePreview;

// The open chat: a lead and its worker; and another chat.
const CHATS = live([
  agent("fix-login-3f2a", { name: "fix login", role: "lead" }),
  agent("w-3f2a", { name: "tests", parent_id: "fix-login-3f2a" }),
  agent("dark-mode-7e8f", { name: "dark mode", role: "lead" }),
]);

function bridge(fake: ReturnType<typeof fakeTerminal>, state: unknown = CHATS) {
  terminal = fake;
  preview = fakePreview();
  window.openfleet = {
    folder: fakeFolder(),
    release: noRelease(),
    dictation: fakeDictation().api,
    issues: noIssues(),
    service: { status: async () => RUNNING, onStatus: () => () => {} },
    layout: { load: async () => null, save: async () => {} },
    appearance: { load: async () => null, save: async () => {}, onChanged: () => () => {} },
    agentd: {
      call: vi.fn(async () => ({})),
      current: async () => state,
      onState: () => () => {},
      watchEvents: () => () => {},
    },
    terminal: fake.api,
    git: noGit(),
    preview: preview.api,
  };
}

beforeEach(() => {
  selectAgent("fix-login-3f2a");
  xterm.instances.length = 0;
  bridge(fakeTerminal());
});

afterEach(cleanup);

describe("TerminalPanel", () => {
  it("opens a shell in the chat's worktree when none is open", async () => {
    render(inChat(<TerminalPanel />));
    expect(
      await screen.findByText(
        "No terminal open in this chat. Its shells start in /work/my-app/.orch/worktrees/fix-login-3f2a.",
      ),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Open a terminal" }));
    expect(terminal.api.open).toHaveBeenCalledWith("fix-login-3f2a");
  });

  it("asks for a chat while none is open", async () => {
    bridge(fakeTerminal([terminalInfo("t-1")]), live([]));
    render(inChat(<TerminalPanel />));
    expect(await screen.findByText("Open a chat to use its terminal.")).toBeTruthy();
  });

  it("shows the open chat's terminals only", async () => {
    bridge(
      fakeTerminal([
        terminalInfo("t-1"),
        terminalInfo("t-2", { agentId: "w-3f2a", title: "tests" }),
        terminalInfo("t-3", { agentId: "dark-mode-7e8f", title: "dark mode" }),
      ]),
    );
    selectTerminal("t-3");
    render(inChat(<TerminalPanel />));
    const tabs = await screen.findByRole("tablist", { name: "Terminals" });
    expect(within(tabs).getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "fix login",
      "tests",
    ]);
    // The other chat's terminal was selected: the chat's last one shows instead.
    expect(within(tabs).getByRole("tab", { name: "tests" }).getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  it("opens a server of the chat in the browser or in the Preview tab", async () => {
    const server: ServerView = {
      chat: "fix-login-3f2a",
      project: "my-app",
      port: 20000,
      url: "http://localhost:20000",
      name: "node",
      pid: 7,
      started_by: "w-3f2a",
      since: null,
    };
    const other = { ...server, chat: "dark-mode-7e8f", port: 20010, url: "http://localhost:20010" };
    bridge(fakeTerminal(), { ...CHATS, servers: [server, other] });
    const reveal = vi.fn();
    render(<RevealContext.Provider value={reveal}>{inChat(<TerminalPanel />)}</RevealContext.Provider>);

    const servers = await screen.findByRole("region", { name: "Servers" });
    expect(within(servers).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "node on http://localhost:20000Open in browserShow in Preview",
    ]);
    await userEvent.click(within(servers).getByRole("button", { name: "Open in browser" }));
    expect(preview.calls.at(-1)).toEqual({ name: "external", args: ["http://localhost:20000"] });
    await userEvent.click(within(servers).getByRole("button", { name: "Show in Preview" }));
    expect(preview.calls.at(-1)).toEqual({
      name: "open",
      args: ["/work/my-app/.orch/worktrees/fix-login-3f2a", "http://localhost:20000"],
    });
    await waitFor(() => expect(reveal).toHaveBeenCalledWith("preview"));
  });

  it("shows the selected terminal's output so far, then what comes, and sends keys", async () => {
    bridge(
      fakeTerminal([terminalInfo("t-1"), terminalInfo("t-2", { title: "tests" })], {
        "t-1": "earlier output\r\n",
      }),
    );
    selectTerminal("t-1");
    render(inChat(<TerminalPanel />));

    const tabs = await screen.findByRole("tablist", { name: "Terminals" });
    expect(within(tabs).getByRole("tab", { name: "fix login" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    await waitFor(() => expect(xterm.instances[0].written).toEqual(["earlier output\r\n"]));

    act(() => {
      terminal.pushData("t-1", "next\r\n");
      terminal.pushData("t-2", "not this one");
    });
    expect(xterm.instances[0].written).toEqual(["earlier output\r\n", "next\r\n"]);

    xterm.instances[0].typed!("ls\r");
    expect(terminal.api.write).toHaveBeenCalledWith("t-1", "ls\r");
  });

  it("notes a terminal's selection and keeps it after its view closes", async () => {
    bridge(fakeTerminal([terminalInfo("t-1"), terminalInfo("t-2", { title: "tests" })]));
    selectTerminal("t-1");
    render(inChat(<TerminalPanel />));
    await waitFor(() => expect(xterm.instances[0]?.select).toBeTruthy());

    act(() => xterm.instances[0].select!("$ npm test\n1 failed"));
    expect(terminalSelection("t-1")).toBe("$ npm test\n1 failed");
    await userEvent.click(await screen.findByRole("tab", { name: "tests" }));
    expect(xterm.instances[0].disposed).toBe(true);
    expect(terminalSelection("t-1")).toBe("$ npm test\n1 failed");
    expect(terminalSelection("t-2")).toBe("");

    // A cleared selection is forgotten.
    await waitFor(() => expect(xterm.instances[1]?.select).toBeTruthy());
    act(() => xterm.instances[1].select!("x"));
    act(() => xterm.instances[1].select!(""));
    expect(terminalSelection("t-2")).toBe("");
  });

  it("follows a change of text size without losing the terminal", async () => {
    // jsdom does not compute the root's size from the token.
    const root = document.documentElement;
    bridge(fakeTerminal([terminalInfo("t-1")]));
    render(inChat(<TerminalPanel />));
    await waitFor(() => expect(xterm.instances[0]?.options.fontSize).toBeTruthy());

    root.style.fontSize = "15px";
    act(() => changeAppearance({ textSize: 15 }));
    expect(xterm.instances[0].options.fontSize).toBe(15);
    expect(xterm.instances[0].disposed).toBe(false);
    act(() => changeAppearance(DEFAULT_APPEARANCE));
    root.style.fontSize = "";
  });

  it("switches terminals and closes one", async () => {
    bridge(fakeTerminal([terminalInfo("t-1"), terminalInfo("t-2", { title: "tests" })]));
    selectTerminal("t-1");
    render(inChat(<TerminalPanel />));

    await userEvent.click(await screen.findByRole("tab", { name: "tests" }));
    expect(screen.getByRole("tab", { name: "tests" }).getAttribute("aria-selected")).toBe("true");
    expect(xterm.instances[0].disposed).toBe(true);
    await waitFor(() => expect(terminal.api.attach).toHaveBeenLastCalledWith("t-2"));

    await userEvent.click(screen.getByRole("button", { name: "Close the terminal of fix login" }));
    expect(terminal.api.close).toHaveBeenCalledWith("t-1");
  });

  it("marks a terminal that asks for attention, and the shown one as seen", async () => {
    bridge(fakeTerminal([terminalInfo("t-1"), terminalInfo("t-2", { title: "tests" })]));
    selectTerminal("t-1");
    render(inChat(<TerminalPanel />));
    await screen.findByRole("tablist", { name: "Terminals" });

    act(() =>
      terminal.pushList([
        terminalInfo("t-1"),
        terminalInfo("t-2", { title: "tests", attention: "Build finished" }),
      ]),
    );
    const other = screen.getByRole("tab", { name: /tests/ });
    expect(within(other).getByLabelText("Needs attention")).toBeTruthy();
    expect(other.getAttribute("title")).toBe("Build finished");
    expect(terminal.api.seen).not.toHaveBeenCalled();

    act(() =>
      terminal.pushList([
        terminalInfo("t-1", { attention: "Done" }),
        terminalInfo("t-2", { title: "tests" }),
      ]),
    );
    expect(terminal.api.seen).toHaveBeenCalledWith("t-1");
  });

  it("marks a terminal whose shell has exited", async () => {
    bridge(fakeTerminal([terminalInfo("t-1", { exited: true, exitCode: 0 })]));
    render(inChat(<TerminalPanel />));
    const tab = await screen.findByRole("tab");
    expect(tab.textContent).toBe("fix login (exited)");
  });
});

describe("Take-over in the Terminal panel", () => {
  it("takes the shown shell's agent over and shows the take-over", async () => {
    bridge(fakeTerminal([terminalInfo("t-1")]));
    selectTerminal("t-1");
    render(inChat(<TerminalPanel />));

    await userEvent.click(await screen.findByRole("button", { name: "Take over" }));

    expect(terminal.api.takeOver).toHaveBeenCalledWith("fix-login-3f2a");
    act(() =>
      terminal.pushList([
        terminalInfo("t-1"),
        terminalInfo("t-9", { kind: "takeover", title: "fix login (take-over)" }),
      ]),
    );
    const tab = screen.getByRole("tab", { name: "fix login (take-over)" });
    expect(tab.getAttribute("aria-selected")).toBe("true");
  });

  it("hands a take-over back", async () => {
    bridge(fakeTerminal([terminalInfo("t-9", { kind: "takeover", title: "fix login (take-over)" })]));
    selectTerminal("t-9");
    render(inChat(<TerminalPanel />));

    expect(screen.queryByRole("button", { name: "Take over" })).toBeNull();
    await userEvent.click(await screen.findByRole("button", { name: "Hand back" }));
    expect(terminal.api.handBack).toHaveBeenCalledWith("t-9");
  });

  it("says why agentd refused, and when handing back failed", async () => {
    const fake = fakeTerminal([
      terminalInfo("t-1"),
      terminalInfo("t-8", {
        agentId: "w-3f2a",
        kind: "takeover",
        title: "tests (take-over)",
        exited: true,
        exitCode: 0,
        problem: "could not hand back: agentd is not reachable",
      }),
    ]);
    fake.api.takeOver.mockRejectedValueOnce(new Error("cannot take over: a turn is running"));
    bridge(fake);
    selectTerminal("t-1");
    render(inChat(<TerminalPanel />));

    await userEvent.click(await screen.findByRole("button", { name: "Take over" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "cannot take over: a turn is running",
    );

    await userEvent.click(screen.getByRole("tab", { name: /tests \(take-over\)/ }));
    expect(screen.getByRole("alert").textContent).toBe(
      "could not hand back: agentd is not reachable",
    );
    expect(screen.queryByRole("button", { name: "Hand back" })).toBeNull();
  });
});

describe("Take-over in the agent tree", () => {
  it("takes an agent over from its menu and shows the Terminal panel", async () => {
    bridge(fakeTerminal(), live([agent("fix-login-3f2a", { name: "fix login" })]));
    const reveal = vi.fn();
    render(
      <RevealContext.Provider value={reveal}>
        <TasksPanel />
      </RevealContext.Provider>,
    );

    await userEvent.click(await screen.findByRole("button", { name: "Actions for fix login" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Take over" }));

    await waitFor(() => expect(reveal).toHaveBeenCalledWith("terminal"));
    expect(terminal.api.takeOver).toHaveBeenCalledWith("fix-login-3f2a");
  });

  it("marks an agent the user has taken over", async () => {
    bridge(
      fakeTerminal(),
      live([agent("fix-login-3f2a", { name: "fix login", paused_by_user: true })]),
    );
    render(<TasksPanel />);
    const row = await screen.findByRole("listitem", { name: "fix login" });
    expect(within(row).getByText("Taken over")).toBeTruthy();
  });
});

describe("Open terminal in the agent tree", () => {
  it("opens the agent's terminal and shows the Terminal panel", async () => {
    bridge(fakeTerminal(), live([agent("fix-login-3f2a", { name: "fix login" })]));
    const reveal = vi.fn();
    render(
      <RevealContext.Provider value={reveal}>
        <TasksPanel />
      </RevealContext.Provider>,
    );

    await userEvent.click(await screen.findByRole("button", { name: "Actions for fix login" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Open terminal" }));

    await waitFor(() => expect(reveal).toHaveBeenCalledWith("terminal"));
    expect(terminal.api.open).toHaveBeenCalledWith("fix-login-3f2a");
  });

  it("says why a terminal could not open", async () => {
    const fake = fakeTerminal();
    fake.api.open.mockRejectedValueOnce(new Error("/gone is not a directory"));
    bridge(fake, live([agent("fix-login-3f2a", { name: "fix login" })]));
    render(<TasksPanel />);

    await userEvent.click(await screen.findByRole("button", { name: "Actions for fix login" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Open terminal" }));

    expect((await screen.findByRole("alert")).textContent).toBe("/gone is not a directory");
  });
});
