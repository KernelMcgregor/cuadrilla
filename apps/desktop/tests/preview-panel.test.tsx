// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { PickedElement } from "../src/main/elementPick";
import type { ServiceStatus } from "../src/main/service";
import { RevealContext } from "../src/renderer/layout/reveal";
import { PreviewPanel } from "../src/renderer/preview/PreviewPanel";
import { takeOffered } from "../src/renderer/session/offered";
import { selectAgent, selectedAgent } from "../src/renderer/session/selection";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { agent, live } from "./fixtures/live";
import { inChat } from "./fixtures/openChat";
import { fakePreview, type FakePreview } from "./fixtures/preview";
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

const TEAM = live([
  agent("lead-1a2b", {
    name: "fix-login",
    role: "lead",
    cwd: "/src/my-app/.worktrees/fix-login-3f2a",
    branch: "orch/fix-login-3f2a",
  }),
  // A worker in its lead's worktree: the worktree is listed once.
  agent("w-3f2a", {
    name: "tests",
    parent_id: "lead-1a2b",
    cwd: "/src/my-app/.worktrees/fix-login-3f2a",
    branch: "orch/fix-login-3f2a",
  }),
  // A worker with a worktree of its own.
  agent("lead-9c1d", {
    name: "add-search",
    parent_id: "lead-1a2b",
    cwd: "/src/my-app/.worktrees/add-search-9c1d",
    branch: "orch/add-search-9c1d",
  }),
  // Not started: no working directory yet.
  agent("new-0000", { name: "not-started", parent_id: "lead-1a2b", cwd: "" }),
  // Another chat.
  agent("lead-7e8f", {
    name: "dark-mode",
    role: "lead",
    cwd: "/src/my-app/.worktrees/dark-mode-7e8f",
    branch: "orch/dark-mode-7e8f",
  }),
]);

let preview: FakePreview;
let current: unknown;

beforeEach(() => {
  selectAgent("lead-1a2b");
  preview = fakePreview();
  current = TEAM;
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
      onState: () => () => {},
      watchEvents: () => () => {},
      watchChat: () => () => {},
    },
    terminal: fakeTerminal().api,
    git: noGit(),
    preview: preview.api,
  };
});

afterEach(cleanup);

const names = (calls: FakePreview["calls"]) => calls.map((call) => call.name);

async function showPanel() {
  render(inChat(<PreviewPanel />));
  await screen.findByRole("option", { name: /add-search/ });
}

describe("PreviewPanel", () => {
  it("lists each worktree of the open chat once, with its branch", async () => {
    await showPanel();
    const options = within(screen.getByRole("combobox", { name: "Worktree" }))
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(options).toEqual([
      "fix-login (orch/fix-login-3f2a)",
      "add-search (orch/add-search-9c1d)",
    ]);
  });

  it("asks for a chat while none is open", async () => {
    current = live([]);
    render(inChat(<PreviewPanel />));
    expect(await screen.findByText("Open a chat to preview its app.")).toBeTruthy();
  });

  it("shows the open chat's pages only, and never draws another chat's", async () => {
    await act(async () => {
      await preview.api.open("/src/my-app/.worktrees/dark-mode-7e8f", "localhost:20010");
    });
    await showPanel();
    expect(screen.queryByRole("tab", { name: "http://localhost:20010/" })).toBeNull();
    expect(preview.placed).toBeNull();

    // The chat's own page comes in front, and is drawn.
    await act(async () => {
      await preview.api.open("/src/my-app/.worktrees/add-search-9c1d", "localhost:20000");
      await preview.api.select("p1");
    });
    await waitFor(() => expect(preview.calls.at(-1)?.name).toBe("place"));
    expect(screen.getByRole("tab", { name: "http://localhost:20000/" })).toBeTruthy();
    expect(preview.tabs.find((tab) => tab.active)?.id).toBe("p2");
  });

  it("offers the chat's server as the address to type", async () => {
    const server = {
      chat: "lead-1a2b",
      project: "my-app",
      port: 20000,
      url: "http://localhost:20000",
      name: "node",
      pid: 7,
      started_by: "w-3f2a",
      since: null,
    };
    current = { ...TEAM, servers: [server, { ...server, chat: "lead-7e8f", port: 20010 }] };
    await showPanel();
    expect(screen.getByText("Type the address of the chat's app, as localhost:20000.")).toBeTruthy();
  });

  it("opens the typed URL in a tab on the chosen worktree", async () => {
    const user = userEvent.setup();
    await showPanel();
    await user.selectOptions(screen.getByRole("combobox", { name: "Worktree" }), "add-search (orch/add-search-9c1d)");
    await user.type(screen.getByRole("textbox", { name: "URL" }), "localhost:3000{Enter}");
    expect(preview.calls.find((call) => call.name === "open")?.args).toEqual([
      "/src/my-app/.worktrees/add-search-9c1d",
      "localhost:3000",
    ]);
    const tab = await screen.findByRole("tab", { name: "http://localhost:3000/" });
    expect(tab.getAttribute("aria-selected")).toBe("true");
  });

  it("navigates the active tab from the URL bar, and shows a refusal", async () => {
    const user = userEvent.setup();
    await showPanel();
    await act(() => preview.api.open("/src/my-app/.worktrees/fix-login-3f2a", "localhost:3000"));
    const bar = screen.getByRole("textbox", { name: "URL" });
    await waitFor(() => expect((bar as HTMLInputElement).value).toBe("http://localhost:3000/"));

    await user.clear(bar);
    await user.type(bar, "localhost:3000/login{Enter}");
    expect(preview.calls.at(-1)).toEqual({ name: "navigate", args: ["p1", "localhost:3000/login"] });

    await user.clear(bar);
    await user.type(bar, "javascript:alert(1){Enter}");
    expect((await screen.findByRole("alert")).textContent).toMatch(/only http and https/);
  });

  it("goes back, forward and reloads the active tab", async () => {
    const user = userEvent.setup();
    await showPanel();
    await act(() => preview.api.open("/src/my-app/.worktrees/fix-login-3f2a", "localhost:3000"));
    await act(async () => {
      preview.tabs[0].canGoBack = true;
      preview.tabs[0].canGoForward = true;
      await preview.api.select("p1");
    });
    await user.click(screen.getByRole("button", { name: "Back" }));
    await user.click(screen.getByRole("button", { name: "Forward" }));
    await user.click(screen.getByRole("button", { name: "Reload" }));
    expect(names(preview.calls).slice(-3)).toEqual(["back", "forward", "reload"]);
  });

  it("switches and closes tabs", async () => {
    const user = userEvent.setup();
    await showPanel();
    await act(() => preview.api.open("/src/my-app/.worktrees/fix-login-3f2a", "localhost:3000"));
    await act(() => preview.api.open("/src/my-app/.worktrees/add-search-9c1d", "localhost:3001"));

    await user.click(screen.getByRole("tab", { name: "http://localhost:3000/" }));
    expect(preview.calls.at(-1)).toEqual({ name: "select", args: ["p1"] });
    // The worktree picker follows the active tab.
    expect(
      (screen.getByRole("combobox", { name: "Worktree" }) as HTMLSelectElement).value,
    ).toBe("/src/my-app/.worktrees/fix-login-3f2a");

    await user.click(screen.getByRole("button", { name: "Close http://localhost:3000/" }));
    expect(preview.calls.at(-1)).toEqual({ name: "close", args: ["p1"] });
    expect(screen.getAllByRole("tab", { name: /^http/ }).map((tab) => tab.textContent)).toEqual([
      "http://localhost:3001/",
    ]);
  });

  it("opens a blank tab on the chosen worktree with the + button", async () => {
    const user = userEvent.setup();
    await showPanel();
    await user.click(screen.getByRole("button", { name: "New preview tab" }));
    expect(preview.calls.find((call) => call.name === "open")).toEqual({
      name: "open",
      args: ["/src/my-app/.worktrees/fix-login-3f2a", undefined],
    });
    expect(await screen.findByRole("tab", { name: "New tab" })).toBeTruthy();
  });

  /** The panel, with a page of the chat open. */
  async function showPage() {
    await showPanel();
    await act(async () => {
      await preview.api.open("/src/my-app/.worktrees/fix-login-3f2a", "localhost:3000");
    });
  }

  it("places the preview at the chosen device size", async () => {
    const user = userEvent.setup();
    await showPage();
    await waitFor(() => expect(preview.placed).not.toBeNull());
    expect(preview.placed?.device).toBeNull();
    await user.selectOptions(screen.getByRole("combobox", { name: "Device size" }), "Phone");
    expect(preview.placed?.device).toEqual({ width: 390, height: 844 });
    await user.selectOptions(screen.getByRole("combobox", { name: "Device size" }), "Responsive");
    expect(preview.placed?.device).toBeNull();
  });

  it("hides the preview while a menu or a modal dialog is open, and when it goes", async () => {
    await showPage();
    await waitFor(() => expect(preview.placed).not.toBeNull());

    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    document.body.append(menu);
    await waitFor(() => expect(preview.placed).toBeNull());
    menu.remove();
    await waitFor(() => expect(preview.placed).not.toBeNull());

    const dialog = document.createElement("div");
    dialog.setAttribute("aria-modal", "true");
    document.body.append(dialog);
    await waitFor(() => expect(preview.placed).toBeNull());
    dialog.remove();
    await waitFor(() => expect(preview.placed).not.toBeNull());

    cleanup();
    expect(preview.placed).toBeNull();
  });
});

describe("sharing with agents", () => {
  it("names the agent that opened a tab", async () => {
    await showPanel();
    await act(async () => {
      await preview.api.open("/src/my-app/.worktrees/fix-login-3f2a", "localhost:3000");
      preview.tabs[0].owner = "w-3f2a";
      await preview.api.select("p1");
    });
    const tab = screen.getByRole("tab", { name: /localhost:3000/ });
    expect(tab.textContent).toBe("http://localhost:3000/tests");
    expect(tab.getAttribute("title")).toBe("http://localhost:3000/, opened by tests");
    // An agent the live state no longer has: its id.
    await act(async () => {
      preview.tabs[0].owner = "gone-7e7e";
      await preview.api.select("p1");
    });
    expect(screen.getByRole("tab", { name: /localhost:3000/ }).textContent).toContain("gone-7e7e");
  });

  it("shares the active tab with an agent, and stops", async () => {
    const user = userEvent.setup();
    await showPanel();
    expect(screen.getByRole("button", { name: "Share" }).hasAttribute("disabled")).toBe(true);
    await act(() => preview.api.open("/src/my-app/.worktrees/fix-login-3f2a", "localhost:3000"));

    await user.click(screen.getByRole("button", { name: "Share" }));
    const items = screen.getAllByRole("menuitemcheckbox");
    expect(items.map((item) => [item.textContent, item.getAttribute("aria-checked")])).toEqual([
      ["my-app / fix-login", "false"],
      ["my-app / tests", "false"],
      ["my-app / add-search", "false"],
      ["my-app / not-started", "false"],
    ]);
    // The menu took the preview off while it was open; closing it places it again.
    const sharing = (name: string) => preview.calls.filter((call) => call.name === name);
    await user.click(screen.getByRole("menuitemcheckbox", { name: "my-app / tests" }));
    expect(sharing("share")).toEqual([{ name: "share", args: ["p1", "w-3f2a"] }]);

    await user.click(await screen.findByRole("button", { name: "Shared (1)" }));
    const tests = screen.getByRole("menuitemcheckbox", { name: "my-app / tests" });
    expect(tests.getAttribute("aria-checked")).toBe("true");
    await user.click(tests);
    expect(sharing("unshare")).toEqual([{ name: "unshare", args: ["p1", "w-3f2a"] }]);
    expect(await screen.findByRole("button", { name: "Share" })).toBeTruthy();
  });

  it("keeps an agent that is gone in the menu while the tab is shared with it", async () => {
    const user = userEvent.setup();
    await showPanel();
    await act(async () => {
      await preview.api.open("/src/my-app/.worktrees/fix-login-3f2a", "localhost:3000");
      await preview.api.share("p1", "gone-7e7e");
    });
    await user.click(screen.getByRole("button", { name: "Shared (1)" }));
    const gone = screen.getByRole("menuitemcheckbox", { name: "gone-7e7e" });
    expect(gone.getAttribute("aria-checked")).toBe("true");
    await user.click(gone);
    expect(preview.calls.filter((call) => call.name === "unshare")).toEqual([
      { name: "unshare", args: ["p1", "gone-7e7e"] },
    ]);
  });

  it("doesn't offer a tab to the agent that opened it", async () => {
    const user = userEvent.setup();
    await showPanel();
    await act(async () => {
      await preview.api.open("/src/my-app/.worktrees/fix-login-3f2a", "localhost:3000");
      preview.tabs[0].owner = "w-3f2a";
      await preview.api.select("p1");
    });
    await user.click(screen.getByRole("button", { name: "Share" }));
    const offered = screen.getAllByRole("menuitemcheckbox").map((item) => item.textContent);
    expect(offered).not.toContain("my-app / tests");
  });
});

describe("selecting an element", () => {
  const ELEMENT: PickedElement = {
    url: "http://localhost:3000/",
    tag: "button",
    selector: "main > button",
    text: "Save",
    html: "<button>Save</button>",
    styles: {},
    box: { x: 0, y: 0, width: 10, height: 10 },
    source: "src/Save.tsx:4:7",
    components: [],
    screenshot: null,
  };
  const FIX_LOGIN = "/src/my-app/.worktrees/fix-login-3f2a";

  /** The panel, with what it reveals; a tab on `worktree`, opened by `owner`. */
  async function withTab(worktree: string, owner: string | null = null) {
    const revealed: string[] = [];
    render(
      <RevealContext.Provider value={(id) => revealed.push(id)}>
        {inChat(<PreviewPanel />)}
      </RevealContext.Provider>,
    );
    await screen.findByRole("option", { name: /add-search/ });
    await act(async () => {
      await preview.api.open(worktree, "localhost:3000");
      preview.tabs[0].owner = owner;
      await preview.api.select("p1");
    });
    return revealed;
  }

  const selectButton = () => screen.getByRole("button", { name: "Select an element" });

  it("offers the element to the agent that opened the tab, and opens its session", async () => {
    const revealed = await withTab(FIX_LOGIN, "w-3f2a");
    await userEvent.setup().click(selectButton());
    expect(preview.calls.at(-1)).toEqual({ name: "pick", args: ["p1"] });
    expect(selectButton().getAttribute("aria-pressed")).toBe("true");
    await act(async () => preview.choose(ELEMENT));
    expect(selectButton().getAttribute("aria-pressed")).toBe("false");
    expect(takeOffered("w-3f2a")).toEqual([{ kind: "element", ...ELEMENT }]);
    expect(selectedAgent()).toBe("w-3f2a");
    expect(revealed).toEqual(["chat"]);
  });

  it("offers it to the agent of the tab's worktree when you opened the tab", async () => {
    const revealed = await withTab(FIX_LOGIN);
    await userEvent.setup().click(selectButton());
    await act(async () => preview.choose(ELEMENT));
    // The lead, not the worker that shares its worktree.
    expect(takeOffered("lead-1a2b")).toHaveLength(1);
    expect(selectedAgent()).toBe("lead-1a2b");
    expect(revealed).toEqual(["chat"]);
  });

  it("stops pointing when clicked again, and offers nothing", async () => {
    const revealed = await withTab(FIX_LOGIN);
    const user = userEvent.setup();
    await user.click(selectButton());
    await user.click(selectButton());
    expect(preview.calls.at(-1)?.name).toBe("cancelPick");
    expect(selectButton().getAttribute("aria-pressed")).toBe("false");
    expect(takeOffered("lead-1a2b")).toEqual([]);
    expect(revealed).toEqual([]);
  });

  it("says why when the pick fails", async () => {
    const user = userEvent.setup();
    await withTab(FIX_LOGIN);
    await user.click(selectButton());
    await act(async () => preview.choose(new Error("the element is gone")));
    expect((await screen.findByRole("alert")).textContent).toBe("the element is gone");
  });

  it("can't select without a tab", async () => {
    await showPanel();
    expect(selectButton().hasAttribute("disabled")).toBe(true);
  });
});

describe("the console and network drawer", () => {
  const LOG = {
    console: [
      { level: "info", message: "hello from my-app", source: "http://localhost:3000/app.js", line: 4 },
      // The page's text: shown as text, never as markup.
      { level: "error", message: '<img src="x" onerror="alert(1)">', source: "", line: 0 },
    ],
    network: [
      {
        id: 1,
        method: "GET",
        url: "http://localhost:3000/api/ping",
        type: "xhr",
        status: 200,
        time: 12,
        error: null,
      },
      {
        id: 2,
        method: "POST",
        url: "http://localhost:3000/api/save",
        type: "xhr",
        status: null,
        time: 3,
        error: "net::ERR_CONNECTION_REFUSED",
      },
    ],
  };

  async function withTab() {
    await showPanel();
    await act(() => preview.api.open("/src/my-app/.worktrees/fix-login-3f2a", "localhost:3000"));
    preview.logs.p1 = LOG;
    await act(async () => preview.logged(["p1"]));
  }

  it("shows the active tab's console, with level and source, as text", async () => {
    const user = userEvent.setup();
    await withTab();
    await user.click(await screen.findByRole("tab", { name: "Console (2)" }));
    const panel = screen.getByRole("tabpanel", { name: "Console" });
    const rows = within(panel).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      "infohello from my-apphttp://localhost:3000/app.js:4",
      'error<img src="x" onerror="alert(1)">',
    ]);
    expect(rows[1].getAttribute("data-level")).toBe("error");
    expect(panel.querySelector("img")).toBeNull();
  });

  it("shows the active tab's requests: method, URL, status, type and time", async () => {
    const user = userEvent.setup();
    await withTab();
    await user.click(await screen.findByRole("tab", { name: "Network (2)" }));
    const panel = screen.getByRole("tabpanel", { name: "Network" });
    const rows = within(panel)
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell").map((cell) => cell.textContent));
    expect(rows).toEqual([
      ["GET", "http://localhost:3000/api/ping", "200", "xhr", "12 ms"],
      ["POST", "http://localhost:3000/api/save", "net::ERR_CONNECTION_REFUSED", "xhr", "3 ms"],
    ]);
  });

  it("follows the log as it changes, and only the active tab's", async () => {
    const user = userEvent.setup();
    await withTab();
    await user.click(await screen.findByRole("tab", { name: "Console (2)" }));
    preview.logs.p1 = {
      console: [...LOG.console, { ...LOG.console[0], message: "again" }],
      network: [],
    };
    await act(async () => preview.logged(["p9"]));
    expect(screen.getByRole("tab", { name: "Console (2)" })).toBeTruthy();
    await act(async () => preview.logged(["p1"]));
    expect(await screen.findByText("again")).toBeTruthy();

    // Another tab in front: its own, empty, log.
    await act(() => preview.api.open("/src/my-app/.worktrees/fix-login-3f2a", "localhost:3001"));
    expect(await screen.findByText("Nothing logged yet.")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Network (0)" })).toBeTruthy();
  });

  it("clears the log, and closes when its open tab is clicked again", async () => {
    const user = userEvent.setup();
    await withTab();
    await user.click(await screen.findByRole("tab", { name: "Console (2)" }));
    await user.click(screen.getByRole("button", { name: "Clear the log" }));
    expect(preview.calls.at(-1)).toEqual({ name: "clearLog", args: ["p1"] });
    expect(await screen.findByRole("tab", { name: "Console (0)" })).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: "Console (0)" }));
    expect(screen.queryByRole("tabpanel", { name: "Console" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear the log" })).toBeNull();
  });

  it("isn't there without a tab", async () => {
    await showPanel();
    expect(screen.queryByRole("tab", { name: /Console/ })).toBeNull();
  });
});
