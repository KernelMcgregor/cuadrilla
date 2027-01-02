// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { changeAppearance, DEFAULT_APPEARANCE } from "../src/renderer/design/appearance";
import type { ServiceStatus } from "../src/main/service";
import { OpenSettingsContext, RevealContext } from "../src/renderer/layout/reveal";
import { selectAgent } from "../src/renderer/session/selection";
import type { ServerView } from "../src/renderer/tasks/state";
import { selectTerminal, terminalSelection } from "../src/renderer/terminal/selection";
import { TerminalPanel } from "../src/renderer/terminal/TerminalPanel";
import { fakeDiagram } from "./fixtures/diagram";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { agent, live } from "./fixtures/live";
import { inChat } from "./fixtures/openChat";
import { fakePreview, type FakePreview } from "./fixtures/preview";
import { fakeTerminal, terminalInfo } from "./fixtures/terminal";
import { noRelease } from "./fixtures/release";
import { noForge } from "./fixtures/signIn";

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
    forge: noForge(),
    dictation: fakeDictation().api,
    diagram: fakeDiagram(),
    issues: noIssues(),
    service: { status: async () => RUNNING, onStatus: () => () => {} },
    layout: { load: async () => null, save: async () => {} },
    appearance: { load: async () => null, save: async () => {}, onChanged: () => () => {} },
    agentd: {
      call: vi.fn(async () => ({})),
      current: async () => state,
      onState: () => () => {},
      watchEvents: () => () => {},
      watchChat: () => () => {},
    },
    terminal: fake.api,
    git: noGit(),
    preview: preview.api,
  };
}

beforeEach(() => {
  selectAgent("fix-login-3f2a");
  selectTerminal("");
  xterm.instances.length = 0;
  bridge(fakeTerminal());
});

afterEach(cleanup);

describe("TerminalPanel", () => {
  it("names the worktree without the folder cuadrilla keeps it in", async () => {
    const cwd = "/srv/state/worktrees/my-app/fix-login-3f2a";
    const state = live([agent("fix-login-3f2a", { name: "fix login", role: "lead", cwd })]);
    bridge(fakeTerminal(), state);
    render(inChat(<TerminalPanel />));
    await waitFor(() => expect(screen.getByTitle(cwd).textContent).toBe("my-app"));
  });

  it("opens a shell in the chat's worktree when none is open", async () => {
    render(inChat(<TerminalPanel />));
    expect(
      await screen.findByText(
        (_, each) =>
          each?.tagName === "SPAN" &&
          each.textContent === "Opens in the worktree: /work/my-app/.orch/worktrees/fix-login-3f2a",
      ),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Open a terminal" }));
    expect(terminal.api.open).toHaveBeenCalledWith("fix-login-3f2a");
  });

  it("opens another terminal beside the first, and says why it could not", async () => {
    const fake = fakeTerminal([terminalInfo("t-1", { title: "pnpm dev", busy: true })]);
    bridge(fake);
    selectTerminal("t-1");
    render(inChat(<TerminalPanel />));
    const first = await screen.findByRole("tab", { name: /pnpm dev/ });
    expect(within(first).getByLabelText("Running")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "+ New terminal" }));
    expect(fake.api.open).toHaveBeenCalledWith("fix-login-3f2a", true);
    act(() =>
      fake.pushList([terminalInfo("t-1", { title: "pnpm dev", busy: true }), terminalInfo("t-new")]),
    );
    expect(screen.getByRole("tab", { name: "zsh" }).getAttribute("aria-selected")).toBe("true");

    fake.api.open.mockRejectedValueOnce(new Error("no agent fix-login-3f2a"));
    await userEvent.click(screen.getByRole("button", { name: "+ New terminal" }));
    expect((await screen.findByRole("alert")).textContent).toBe("no agent fix-login-3f2a");
  });

  it("asks for a chat while none is open", async () => {
    bridge(fakeTerminal([terminalInfo("t-1")]), live([]));
    render(inChat(<TerminalPanel />));
    expect(await screen.findByText("A chat's terminals show here.")).toBeTruthy();
  });

  it("shows the open chat's terminals only", async () => {
    bridge(
      fakeTerminal([
        terminalInfo("t-1"),
        terminalInfo("t-2", { agentId: "w-3f2a", agentName: "tests" }),
        terminalInfo("t-3", { agentId: "dark-mode-7e8f", agentName: "dark mode" }),
      ]),
    );
    selectTerminal("t-3");
    render(inChat(<TerminalPanel />));
    await screen.findByRole("tablist", { name: "Terminals" });
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "zsh",
      "zsh 2 tests",
    ]);
    // The other chat's terminal was selected: the chat's last one shows instead.
    expect(screen.getByRole("tab", { name: "zsh 2 tests" }).getAttribute("aria-selected")).toBe(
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

    const servers = await screen.findByRole("list", { name: "Servers" });
    expect(within(servers).getAllByRole("article").map((card) => card.textContent)).toEqual([
      "Port 20000 is open" +
        "tests's dev server for this chat's worktree.Open in browserShow in a Preview tab",
    ]);
    await userEvent.click(within(servers).getByRole("button", { name: "Open in browser" }));
    expect(preview.calls.at(-1)).toEqual({ name: "external", args: ["http://localhost:20000"] });
    await userEvent.click(within(servers).getByRole("button", { name: "Show in a Preview tab" }));
    expect(preview.calls.at(-1)).toEqual({
      name: "open",
      args: ["/work/my-app/.orch/worktrees/fix-login-3f2a", "http://localhost:20000"],
    });
    await waitFor(() => expect(reveal).toHaveBeenCalledWith("preview"));

    // Closed, its card stays closed, also when the tab is shown again.
    await userEvent.click(within(servers).getByRole("button", { name: "Close this card" }));
    expect(screen.queryByRole("list", { name: "Servers" })).toBeNull();
    cleanup();
    render(inChat(<TerminalPanel />));
    await screen.findByRole("button", { name: "Open a terminal" });
    expect(screen.queryByRole("list", { name: "Servers" })).toBeNull();
  });

  it("shows the selected terminal's output so far, then what comes, and sends keys", async () => {
    bridge(
      fakeTerminal([terminalInfo("t-1"), terminalInfo("t-2", { title: "tests" })], {
        "t-1": "earlier output\r\n",
      }),
    );
    selectTerminal("t-1");
    render(inChat(<TerminalPanel />));

    await screen.findByRole("tablist", { name: "Terminals" });
    expect(screen.getByRole("tab", { name: "zsh" }).getAttribute("aria-selected")).toBe(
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
    expect(xterm.instances[0].options.fontSize).toBe(14.4);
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

    await userEvent.click(screen.getByRole("button", { name: "Close zsh" }));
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
    expect(tab.textContent).toBe("zsh (exited)");
  });
});

describe("Take-over in the Terminal panel", () => {
  it("takes the shown shell's agent over and shows the take-over", async () => {
    bridge(fakeTerminal([terminalInfo("t-1")]));
    selectTerminal("t-1");
    render(inChat(<TerminalPanel />));

    await userEvent.click(await screen.findByRole("button", { name: "Terminal actions" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Take over Lead" }));

    expect(terminal.api.takeOver).toHaveBeenCalledWith("fix-login-3f2a");
    act(() =>
      terminal.pushList([
        terminalInfo("t-1"),
        terminalInfo("t-9", { kind: "takeover", title: "fix login (take-over)" }),
      ]),
    );
    const tab = screen.getByRole("tab", { name: "Lead (take-over)" });
    expect(tab.getAttribute("aria-selected")).toBe("true");
  });

  it("hands a take-over back", async () => {
    bridge(fakeTerminal([terminalInfo("t-9", { kind: "takeover", title: "fix login (take-over)" })]));
    selectTerminal("t-9");
    render(inChat(<TerminalPanel />));

    expect(screen.queryByRole("button", { name: "Terminal actions" })).toBeNull();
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

    await userEvent.click(await screen.findByRole("button", { name: "Terminal actions" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Take over Lead" }));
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

describe("Run commands in the Terminal panel", () => {
  const LEAD = "fix-login-3f2a";
  const ran = (id: string, name: string, fields: object = {}) =>
    terminalInfo(id, { kind: "run", title: name, command: "pnpm dev", busy: true, ...fields });
  const found = ["backend", "frontend"].map((name) => ({
    repo: name,
    name,
    command: "pnpm dev",
    port: null,
  }));

  /** The service's run commands, as they are confirmed. */
  function withRuns(confirmed: boolean, commands: unknown[] = found) {
    const kept = { confirmed, commands, detected: commands, repos: ["", "backend", "frontend"] };
    const call = vi.fn(async (method: string, _path: string, _body?: unknown) => {
      if (method === "POST") kept.confirmed = true;
      return { ...kept };
    });
    window.openfleet.agentd.call = call as unknown as typeof window.openfleet.agentd.call;
    return call;
  }

  it("lists what was found, and runs it only once confirmed", async () => {
    const call = withRuns(false);
    render(inChat(<TerminalPanel />));
    await userEvent.click(await screen.findByRole("button", { name: "Run commands" }));
    expect(screen.getAllByRole("term").map((each) => each.textContent)).toEqual([
      "backend",
      "frontend",
    ]);
    expect(terminal.api.run).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Confirm and run" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/projects/my-app/run-commands", {
      commands: found,
    });
    expect(terminal.api.run).toHaveBeenCalledWith(LEAD);
  });

  it("does not run what could not be confirmed, and says why", async () => {
    const call = withRuns(false);
    render(inChat(<TerminalPanel />));
    await userEvent.click(await screen.findByRole("button", { name: "Run commands" }));
    call.mockRejectedValueOnce(new Error("my-app has no repository backend."));
    await userEvent.click(screen.getByRole("button", { name: "Confirm and run" }));
    expect((await screen.findByRole("alert")).textContent).toBe("my-app has no repository backend.");
    expect(terminal.api.run).not.toHaveBeenCalled();
  });

  it("shows a pane per command, with its port and Restart", async () => {
    const server = {
      chat: LEAD, project: "my-app", port: 3001, url: "http://localhost:3001", name: "node", pid: 7,
      started_by: "user", since: null, run: "backend",
    };
    bridge(
      fakeTerminal([ran("t-1", "backend"), ran("t-2", "frontend", { exited: true, exitCode: 1 })]),
      { ...CHATS, servers: [server] },
    );
    withRuns(true);
    const reveal = vi.fn();
    render(<RevealContext.Provider value={reveal}>{inChat(<TerminalPanel />)}</RevealContext.Provider>);

    const backend = within(await screen.findByRole("region", { name: "backend" }));
    expect(backend.getByLabelText("Running")).toBeTruthy();
    const frontend = within(screen.getByRole("region", { name: "frontend" }));
    expect(frontend.getByLabelText("Ended")).toBeTruthy();
    expect(frontend.queryByRole("button", { name: /^:/ })).toBeNull();
    // Its port is in its pane, not on a card too.
    expect(screen.queryByRole("list", { name: "Servers" })).toBeNull();

    await userEvent.click(backend.getByRole("button", { name: ":3001" }));
    expect(preview.calls.at(-1)).toEqual({
      name: "open",
      args: ["/work/my-app/.orch/worktrees/fix-login-3f2a", "http://localhost:3001"],
    });
    await waitFor(() => expect(reveal).toHaveBeenCalledWith("preview"));

    terminal.api.restart.mockRejectedValueOnce(new Error("backend did not end"));
    await userEvent.click(backend.getByRole("button", { name: "Restart" }));
    expect(terminal.api.restart).toHaveBeenCalledWith("t-1");
    expect((await backend.findByRole("alert")).textContent).toBe("backend did not end");
  });

  it("goes between them and the shells, and stops them all", async () => {
    bridge(fakeTerminal([ran("t-1", "backend"), ran("t-2", "frontend"), terminalInfo("t-3", { repo: "backend" })]));
    withRuns(true);
    selectTerminal("t-3");
    render(inChat(<TerminalPanel />));
    expect((await screen.findByRole("tab", { name: "zsh · backend" })).getAttribute("aria-selected")).toBe("true");
    await userEvent.click(screen.getByRole("tab", { name: /Run commands/ }));
    expect(screen.getByRole("region", { name: "backend" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Stop the run commands" }));
    expect(terminal.api.close.mock.calls.flat()).toEqual(["t-1", "t-2"]);
  });

  it("offers one confirmed since the others started", async () => {
    bridge(fakeTerminal([ran("t-1", "backend")]));
    withRuns(true);
    render(inChat(<TerminalPanel />));
    const frontend = within(await screen.findByRole("region", { name: "frontend" }));
    await userEvent.click(frontend.getByRole("button", { name: "Run" }));
    expect(terminal.api.run).toHaveBeenCalledWith(LEAD);
  });

  it("opens Settings to edit them", async () => {
    bridge(fakeTerminal([ran("t-1", "backend")]));
    const open = vi.fn();
    render(<OpenSettingsContext.Provider value={open}>{inChat(<TerminalPanel />)}</OpenSettingsContext.Provider>);
    await userEvent.click(await screen.findByRole("button", { name: "Edit run commands" }));
    expect(open).toHaveBeenCalledWith("Run commands");
  });

  it("leaves a project that runs nothing its terminals only", async () => {
    withRuns(false, []);
    render(inChat(<TerminalPanel />));
    await screen.findByRole("button", { name: "Open a terminal" });
    expect(screen.queryByRole("button", { name: "Run commands" })).toBeNull();
  });
});
