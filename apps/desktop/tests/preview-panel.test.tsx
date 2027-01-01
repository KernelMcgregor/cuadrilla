// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PickedElement } from "../src/main/elementPick";
import type { ServiceStatus } from "../src/main/service";
import { PreviewPanel } from "../src/renderer/preview/PreviewPanel";
import { boxPlace, elementName } from "../src/renderer/preview/PickBox";
import { noteChats } from "../src/renderer/chats/open";
import type { TabId } from "../src/renderer/layout/model";
import { RevealContext } from "../src/renderer/layout/reveal";
import { selectAgent, takeWriting } from "../src/renderer/session/selection";
import { selectedTerminal } from "../src/renderer/terminal/selection";
import { fakeDiagram } from "./fixtures/diagram";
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
let call: ReturnType<typeof vi.fn>;

beforeEach(() => {
  selectAgent("lead-1a2b");
  preview = fakePreview();
  current = TEAM;
  call = vi.fn(async () => ({}));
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
      call: call as unknown as typeof window.openfleet.agentd.call,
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

/** Opens the menu of the page's size, history and sharing, and picks an item of it. */
async function choose(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole("button", { name: /▾$/ }));
  await user.click(screen.getByRole("menuitem", { name }).closest("button")!);
}
async function toggle(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
  await user.click(screen.getByRole("button", { name: /▾$/ }));
  await user.click(screen.getByRole("menuitemcheckbox", { name }));
}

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
      "Lead (fix-login-3f2a)",
      "add-search (add-search-9c1d)",
    ]);
  });

  it("asks for a chat while none is open", async () => {
    current = live([]);
    render(inChat(<PreviewPanel />));
    expect(await screen.findByText("The app a chat runs shows here.")).toBeTruthy();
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
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "URL" }).value).toBe(
      "http://localhost:20000/",
    );
    expect(preview.tabs.find((tab) => tab.active)?.id).toBe("p2");
  });

  it("opens the chat's server in one click, and says whose it is and its port", async () => {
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
    await userEvent.click(screen.getByRole("button", { name: "Open localhost:20000" }));
    expect(preview.calls.find((call) => call.name === "open")?.args).toEqual([
      "/src/my-app/.worktrees/fix-login-3f2a",
      "http://localhost:20000",
    ]);
    expect(await screen.findByText("tests's dev server")).toBeTruthy();
    expect(screen.getByText("Port 20000")).toBeTruthy();
  });

  it("says when no server runs", async () => {
    await showPanel();
    expect(screen.getByText("No dev server runs for this chat.")).toBeTruthy();
  });

  it("opens the typed URL in a tab on the chosen worktree", async () => {
    const user = userEvent.setup();
    await showPanel();
    await user.selectOptions(screen.getByRole("combobox", { name: "Worktree" }), "add-search (add-search-9c1d)");
    await user.type(screen.getByRole("textbox", { name: "URL" }), "localhost:3000{Enter}");
    expect(preview.calls.find((call) => call.name === "open")?.args).toEqual([
      "/src/my-app/.worktrees/add-search-9c1d",
      "localhost:3000",
    ]);
    // One page needs no tabs.
    await screen.findByDisplayValue("http://localhost:3000/");
    expect(screen.queryByRole("tablist", { name: "Preview tabs" })).toBeNull();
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
    await choose(user, "Back");
    await choose(user, "Forward");
    await user.click(screen.getByRole("button", { name: "Reload" }));
    expect(names(preview.calls).filter((name) => /back|ward|reload/.test(name))).toEqual([
      "back",
      "forward",
      "reload",
    ]);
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
    await screen.findByDisplayValue("http://localhost:3001/");
    expect(screen.queryByRole("tablist", { name: "Preview tabs" })).toBeNull();

    await choose(user, "Close this page");
    expect(preview.calls.filter((call) => call.name === "close").at(-1)?.args).toEqual(["p2"]);
  });

  it("opens a blank page on the chosen worktree from the menu", async () => {
    const user = userEvent.setup();
    await showPanel();
    await choose(user, "New page");
    expect(preview.calls.find((call) => call.name === "open")).toEqual({
      name: "open",
      args: ["/src/my-app/.worktrees/fix-login-3f2a", undefined],
    });
    await choose(user, "New page");
    expect(await screen.findAllByRole("tab", { name: "New tab" })).toHaveLength(2);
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
    await toggle(user, /^Phone/);
    await waitFor(() => expect(preview.placed?.device).toEqual({ width: 390, height: 844 }));
    await toggle(user, /^Desktop/);
    await waitFor(() => expect(preview.placed).toMatchObject({ device: null }));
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
    expect(screen.getByText("Page opened by tests")).toBeTruthy();
    await act(() => preview.api.open("/src/my-app/.worktrees/fix-login-3f2a", "localhost:4000"));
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
    await act(() => preview.api.open("/src/my-app/.worktrees/fix-login-3f2a", "localhost:3000"));

    await user.click(screen.getByRole("button", { name: "Desktop ▾" }));
    const items = screen.getAllByRole("menuitemcheckbox", { name: /^Share/ });
    expect(items.map((item) => [item.textContent, item.getAttribute("aria-checked")])).toEqual([
      ["Share with Lead", "false"],
      ["Share with tests", "false"],
      ["Share with add-search", "false"],
      ["Share with not-started", "false"],
    ]);
    // The menu took the preview off while it was open; closing it places it again.
    const sharing = (name: string) => preview.calls.filter((call) => call.name === name);
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Share with tests" }));
    expect(sharing("share")).toEqual([{ name: "share", args: ["p1", "w-3f2a"] }]);

    await user.click(screen.getByRole("button", { name: "Desktop ▾" }));
    const tests = screen.getByRole("menuitemcheckbox", { name: "Share with tests" });
    expect(tests.getAttribute("aria-checked")).toBe("true");
    await user.click(tests);
    expect(sharing("unshare")).toEqual([{ name: "unshare", args: ["p1", "w-3f2a"] }]);
  });

  it("keeps an agent that is gone in the menu while the tab is shared with it", async () => {
    const user = userEvent.setup();
    await showPanel();
    await act(async () => {
      await preview.api.open("/src/my-app/.worktrees/fix-login-3f2a", "localhost:3000");
      await preview.api.share("p1", "gone-7e7e");
    });
    await user.click(screen.getByRole("button", { name: "Desktop ▾" }));
    const gone = screen.getByRole("menuitemcheckbox", { name: "Share with gone-7e7e" });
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
    await user.click(screen.getByRole("button", { name: "Desktop ▾" }));
    const offered = screen.getAllByRole("menuitemcheckbox").map((item) => item.textContent);
    expect(offered).not.toContain("Share with tests");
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

  /** The panel with a page on `worktree`, opened by `owner`. */
  async function withTab(worktree: string, owner: string | null = null) {
    await showPanel();
    await act(async () => {
      await preview.api.open(worktree, "localhost:3000");
      preview.tabs[0].owner = owner;
      await preview.api.select("p1");
    });
  }

  const selectButton = () => screen.getByRole("button", { name: "Pick an element" });
  const box = () => screen.findByRole("dialog", { name: "Change this element" });
  const sent = () => call.mock.calls.filter(([method]) => method === "POST");

  it("asks what to change beside the element, and sends it to the agent that owns its file", async () => {
    const user = userEvent.setup();
    current = live(
      TEAM.projects[0].agents.map((each) =>
        each.id === "w-3f2a" ? { ...each, owned_paths: ["src"] } : each,
      ),
    );
    await withTab(FIX_LOGIN);
    await user.click(selectButton());
    expect(preview.calls.at(-1)).toEqual({ name: "pick", args: ["p1"] });
    expect(selectButton().getAttribute("aria-pressed")).toBe("true");
    await act(async () => preview.choose({ ...ELEMENT, components: ["SaveButton"] }));

    const ask = await box();
    expect(within(ask).getByText("SaveButton · Save.tsx:4")).toBeTruthy();
    // The page's own view is off: a still of it stands in.
    await waitFor(() => expect(preview.placed).toBeNull());
    const send = within(ask).getByRole("button", { name: "Send to tests" });
    await user.click(send);
    expect(sent()).toEqual([]);
    expect(document.activeElement).toBe(within(ask).getByRole("textbox"));

    await user.keyboard("Make it bigger{Enter}");
    expect(sent()).toHaveLength(1);
    const [, path, { message }] = sent()[0];
    expect(path).toBe("/api/agents/w-3f2a/messages");
    expect(message).toMatch(/^Make it bigger\n\nAn element selected in the preview/);
    expect(message).toContain("Source: `src/Save.tsx:4:7`");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(preview.placed).not.toBeNull());
  });

  it("sends it to the agent that opened the page, else to the worktree's lead", async () => {
    const user = userEvent.setup();
    await withTab(FIX_LOGIN, "w-3f2a");
    await user.click(selectButton());
    await act(async () => preview.choose(ELEMENT));
    expect(within(await box()).getByRole("button", { name: "Send to tests" })).toBeTruthy();
    cleanup();

    preview.tabs[0].owner = null;
    await showPanel();
    await user.click(selectButton());
    await act(async () => preview.choose(ELEMENT));
    expect(within(await box()).getByRole("button", { name: "Send to Lead" })).toBeTruthy();
  });

  it("keeps your words when sending fails, and closes on Escape or with its page", async () => {
    const user = userEvent.setup();
    await withTab(FIX_LOGIN);
    const pick = async () => {
      await user.click(selectButton());
      await act(async () => preview.choose(ELEMENT));
      return box();
    };
    const ask = await pick();
    call.mockRejectedValueOnce(new Error("the service is not running"));
    await user.type(within(ask).getByRole("textbox"), "Bigger");
    await user.click(within(ask).getByRole("button", { name: /^Send/ }));
    expect((await within(ask).findByRole("alert")).textContent).toBe("the service is not running");
    expect(within(ask).getByRole<HTMLTextAreaElement>("textbox").value).toBe("Bigger");
    // A click beside it doesn't lose them.
    await user.click(ask.parentElement!);
    expect(screen.getByRole("dialog")).toBe(ask);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();

    await pick();
    await act(() => preview.api.navigate("p1", "localhost:3000/login"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("takes the still again when the page's place changes size, and keeps your words", async () => {
    const user = userEvent.setup();
    // jsdom lays nothing out and decodes no image.
    let width = 1086;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(354, 116, width, 700),
    );
    vi.stubGlobal("createImageBitmap", () => new Promise(() => {}));
    try {
      await withTab(FIX_LOGIN);
      await user.click(selectButton());
      await act(async () => preview.choose({ ...ELEMENT, box: { x: 40, y: 120, width: 120, height: 40 } }));
      await user.type(within(await box()).getByRole("textbox"), "Make it bigger");
      expect(preview.api.redraw).not.toHaveBeenCalled();

      // Two sizes in a row: the second is asked for once the first has answered.
      const answers: ((width: number) => void)[] = [];
      vi.mocked(preview.api.redraw).mockImplementation(
        (_id, area) =>
          new Promise((done) =>
            answers.push((x) =>
              done({
                still: { png: new Uint8Array(), at: { x: 0, y: 0, width: area.width, height: 700 } },
                box: { x, y: 120, width: 120, height: 40 },
              }),
            ),
          ),
      );
      const resize = (to: number) => {
        width = to;
        window.dispatchEvent(new Event("resize"));
      };
      await act(async () => resize(1600));
      await act(async () => resize(2206));
      expect(answers).toHaveLength(1);
      await act(async () => answers[0](500));
      expect(answers).toHaveLength(2);
      await act(async () => answers[1](900));
      expect(vi.mocked(preview.api.redraw).mock.calls.map(([, area]) => area.width)).toEqual([1600, 2206]);

      // One that fails changes nothing, and is asked for again at the next event.
      vi.mocked(preview.api.redraw).mockRejectedValueOnce(new Error("no preview tab p1"));
      await act(async () => resize(1800));
      expect(document.querySelector<HTMLElement>(".preview-pick canvas")?.style.width).toBe("2206px");
      await act(async () => resize(1800));
      await act(async () => answers[2](700));
      expect(document.querySelector<HTMLElement>(".preview-pick canvas")?.style.width).toBe("1800px");
      await act(async () => resize(2206));
      await act(async () => answers[3](900));

      const ask = await box();
      expect(document.querySelector<HTMLElement>(".preview-pick canvas")?.style.width).toBe("2206px");
      expect(document.querySelector<HTMLElement>(".preview-picked")?.style.left).toBe("895px");
      expect(ask.style.left).toBe(`${900 + 120 + 69}px`);
      expect(within(ask).getByRole<HTMLTextAreaElement>("textbox").value).toBe("Make it bigger");
      expect(preview.placed).toBeNull();
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });

  it("puts the box beside the element, or under or over it, inside the page", () => {
    const area = { width: 1000, height: 600 };
    const at = (x: number, y: number, width = 100, height = 40) =>
      boxPlace({ x, y, width, height }, area);
    expect(at(100, 200)).toEqual({ left: 269, top: 194 });
    expect(at(500, 590)).toEqual({ left: 666, top: 500 });
    expect(at(10, 100, 980)).toEqual({ left: 12, top: 152 });
    expect(at(10, 550, 980)).toEqual({ left: 12, top: 450 });
  });

  it("names an element without a component or a source by its tag and selector", () => {
    expect(elementName({ ...ELEMENT, source: null })).toBe("<button> · main > button");
  });

  it("stops pointing when clicked again, and asks nothing", async () => {
    await withTab(FIX_LOGIN);
    const user = userEvent.setup();
    await user.click(selectButton());
    await user.click(selectButton());
    expect(preview.calls.at(-1)?.name).toBe("cancelPick");
    expect(selectButton().getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByRole("dialog")).toBeNull();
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

describe("a chat that is ready to test", () => {
  const TREE = "/src/my-app/.worktrees/fix-login-3f2a";
  const READY = {
    ...{ chat: "lead-1a2b", project: "my-app", round: 4, since: "2026-12-27T10:00:00+00:00" },
    ...{ preview: true, commits: "you" },
  };
  const server = (port: number, run: string | null) => ({
    ...{ chat: "lead-1a2b", project: "my-app", port, url: `http://localhost:${port}`, name: "node" },
    ...{ pid: port, started_by: "user", run, since: null },
  });
  const COMMANDS = [{ repo: "", name: "web", command: "pnpm dev", port: 5173 }];
  let confirmed: boolean;
  let reveal: ReturnType<typeof vi.fn<(tab: TabId) => void>>;

  beforeEach(() => {
    confirmed = true;
    reveal = vi.fn();
    current = live(TEAM.projects[0].agents, {
      ready: [READY],
      servers: [server(3001, "api"), server(5173, "web"), server(9229, null)],
    });
    call.mockImplementation(async (_method: string, path: string) =>
      path.endsWith("/run-commands")
        ? { confirmed, commands: COMMANDS, detected: COMMANDS, repos: [""] }
        : {},
    );
    noteChats("my-app", [
      { id: "lead-1a2b", title: "Fix login", state: "waiting", workflow: "default", branch: "chat/fix-login" },
    ]);
  });
  afterEach(() => noteChats("my-app", []));

  const show = () =>
    render(<RevealContext.Provider value={reveal}>{inChat(<PreviewPanel />)}</RevealContext.Provider>);
  const bar = () => screen.findByRole("region", { name: "Ready to test" });
  const starts = () => preview.calls.filter(({ name }) => name === "start");

  it("says where it runs, and has its Preview started once the commands are confirmed", async () => {
    show();
    expect((await bar()).textContent).toContain("api :3001 · web :5173 · chat/fix-login");
    await waitFor(() => expect(starts()).toEqual([{ name: "start", args: ["lead-1a2b"] }]));
    expect(within(await bar()).queryByRole("button", { name: "Run commands" })).toBeNull();
  });

  it("leads to the commands to confirm, and starts nothing", async () => {
    confirmed = false;
    current = live(TEAM.projects[0].agents, { ready: [READY] });
    show();
    await userEvent.click(await within(await bar()).findByRole("button", { name: "Run commands" }));
    expect(reveal).toHaveBeenCalledWith("terminal");
    expect(selectedTerminal()).toBe("runs:lead-1a2b");
    expect(starts()).toEqual([]);
  });

  it("says why the commands could not be run", async () => {
    vi.mocked(preview.api.start).mockRejectedValue(new Error("web: there is no folder /src/web."));
    show();
    expect((await within(await bar()).findByRole("alert")).textContent).toBe(
      "web: there is no folder /src/web.",
    );
  });

  it("takes your OK, then shows what is yours to commit", async () => {
    show();
    await userEvent.click(within(await bar()).getByRole("button", { name: "Looks good" }));
    const path = "/api/projects/my-app/chats/lead-1a2b/looks-good";
    expect(call).toHaveBeenCalledWith("POST", path, { round: 4 });
    await waitFor(() => expect(reveal).toHaveBeenCalledWith("changes"));
  });

  it("stays where you are when the profile commits, and says what was refused", async () => {
    current = live(TEAM.projects[0].agents, { ready: [{ ...READY, commits: "step" }] });
    show();
    const good = within(await bar()).getByRole("button", { name: "Looks good" });
    await userEvent.click(good);
    expect(reveal).not.toHaveBeenCalled();
    call.mockRejectedValueOnce(new Error("The chat went on"));
    await userEvent.click(good);
    expect((await screen.findByRole("alert")).textContent).toBe("The chat went on");
  });

  it("sends you to the chat's composer when something is off", async () => {
    show();
    await userEvent.click(within(await bar()).getByRole("button", { name: "Something is off" }));
    expect(reveal).toHaveBeenCalledWith("chat");
    expect(takeWriting("lead-1a2b")).toBe(true);
    expect(takeWriting("lead-1a2b")).toBe(false);
  });

  it("takes a comment on an element, with a way back", async () => {
    show();
    await bar();
    await act(async () => void (await preview.api.open(TREE, "localhost:5173")));
    const pick = async () => {
      await userEvent.click(screen.getByRole("button", { name: "Pick an element" }));
      await act(async () =>
        preview.choose({
          ...{ url: "http://localhost:5173/", tag: "button", selector: "button", text: "Export" },
          ...{ html: "<button>Export</button>", styles: {}, components: [], screenshot: null },
          ...{ box: { x: 0, y: 0, width: 10, height: 10 }, source: "src/List.tsx:58:3" },
        }),
      );
      return screen.findByRole("dialog", { name: "Change this element" });
    };
    await userEvent.click(within(await pick()).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.type(within(await pick()).getByRole("textbox"), "Only the filtered ones");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    const sent = call.mock.calls.filter(([, path]) => path.endsWith("/messages"));
    expect(sent.map(([, path]) => path)).toEqual(["/api/agents/lead-1a2b/messages"]);
  });

  it("shows nothing for a chat that is not", async () => {
    current = live(TEAM.projects[0].agents, { ready: [{ ...READY, chat: "lead-7e8f" }] });
    show();
    await screen.findByRole("button", { name: "Pick an element" });
    expect(screen.queryByRole("region", { name: "Ready to test" })).toBeNull();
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
    await user.click(await screen.findByRole("button", { name: "Console 2" }));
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
    await user.click(await screen.findByRole("button", { name: "Console 2" }));
    await user.click(screen.getByRole("tab", { name: "Network 2" }));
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
    await user.click(await screen.findByRole("button", { name: "Console 2" }));
    preview.logs.p1 = {
      console: [...LOG.console, { ...LOG.console[0], message: "again" }],
      network: [],
    };
    await act(async () => preview.logged(["p9"]));
    expect(screen.getByRole("tab", { name: "Console 2" })).toBeTruthy();
    await act(async () => preview.logged(["p1"]));
    expect(await screen.findByText("again")).toBeTruthy();

    // Another tab in front: its own, empty, log.
    await act(() => preview.api.open("/src/my-app/.worktrees/fix-login-3f2a", "localhost:3001"));
    expect(await screen.findByText("Nothing logged yet.")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Network 0" })).toBeTruthy();
  });

  it("clears the log, and closes when its button is clicked again", async () => {
    const user = userEvent.setup();
    await withTab();
    await user.click(await screen.findByRole("button", { name: "Console 2" }));
    await user.click(screen.getByRole("button", { name: "Clear the log" }));
    expect(preview.calls.at(-1)).toEqual({ name: "clearLog", args: ["p1"] });
    expect(await screen.findByRole("tab", { name: "Console 0" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Console 0" }));
    expect(screen.queryByRole("tabpanel", { name: "Console" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear the log" })).toBeNull();
  });

  it("isn't there without a tab", async () => {
    await showPanel();
    expect(screen.getByRole("button", { name: "Console 0" })).toHaveProperty("disabled", true);
  });
});
