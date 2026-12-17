import type { Caller, Cdp } from "@openfleet/browser-tools";
import { describe, expect, it } from "vitest";

import {
  BACKGROUND_SIZE,
  normaliseUrl,
  PreviewManager,
  type PreviewDeps,
  type PreviewEvents,
  type PreviewTab,
  type PreviewView,
  type Rect,
} from "../src/main/previews";

const HOME = "/tmp/orch-home";

class FakeView implements PreviewView {
  url = "";
  title = "";
  loading = false;
  bounds: Rect | null = null;
  closed = false;
  back = 0;
  forward = 0;
  reloads = 0;
  /** The CDP methods sent, and the CDP itself: null until it is first asked for, again after a
   *  test detaches it. */
  sent: string[] = [];
  protocol: Cdp | null = null;

  constructor(
    readonly sessionDir: string,
    readonly events: PreviewEvents,
  ) {}

  load(url: string): void {
    this.url = url;
    this.events.changed();
  }
  async loaded(): Promise<void> {}
  cdp(): Cdp {
    this.protocol ??= {
      send: async (method) => {
        this.sent.push(method);
        return {};
      },
      on: () => () => {},
    };
    return this.protocol;
  }
  goBack(): void {
    this.back += 1;
  }
  goForward(): void {
    this.forward += 1;
  }
  reload(): void {
    this.reloads += 1;
  }
  canGoBack(): boolean {
    return this.back === 0 && this.url !== "";
  }
  canGoForward(): boolean {
    return false;
  }
  setBounds(rect: Rect): void {
    this.bounds = rect;
  }
  close(): void {
    this.closed = true;
  }
}

/** A manager on fake views; `prepare` changes each view as it is made. */
function setup(prepare: (view: FakeView) => void = () => {}) {
  const views: FakeView[] = [];
  const shown: FakeView[] = [];
  const lists: PreviewTab[][] = [];
  const logged: string[] = [];
  const deps: PreviewDeps = {
    createView(sessionDir, events) {
      const view = new FakeView(sessionDir, events);
      prepare(view);
      views.push(view);
      return view;
    },
    show(view) {
      shown.push(view as FakeView);
    },
    hide(view) {
      const at = shown.indexOf(view as FakeView);
      if (at !== -1) shown.splice(at, 1);
    },
    changed(tabs) {
      lists.push(tabs);
    },
    logged(id) {
      logged.push(id);
    },
  };
  return { manager: new PreviewManager(deps, HOME), views, shown, lists, logged };
}

const AREA: Rect = { x: 300, y: 80, width: 900, height: 600 };

describe("normaliseUrl", () => {
  it("gives a bare host, with or without a port, http://", () => {
    expect(normaliseUrl("localhost:3000")).toBe("http://localhost:3000/");
    expect(normaliseUrl(" localhost:3000/login?next=1 ")).toBe("http://localhost:3000/login?next=1");
    expect(normaliseUrl("example.com")).toBe("http://example.com/");
  });

  it("keeps http and https URLs, and about:blank", () => {
    expect(normaliseUrl("https://example.com/a")).toBe("https://example.com/a");
    expect(normaliseUrl("http://127.0.0.1:5173")).toBe("http://127.0.0.1:5173/");
    expect(normaliseUrl("about:blank")).toBe("about:blank");
  });

  it("refuses every other scheme, and nonsense", () => {
    for (const input of [
      "file:///etc/hosts",
      "javascript:alert(1)",
      "data:text/html,<b>x</b>",
      "chrome://settings",
      "mailto:someone@example.com",
      "",
      "   ",
      "http://",
    ]) {
      expect(() => normaliseUrl(input), input).toThrow();
    }
  });
});

describe("PreviewManager", () => {
  it("gives each worktree a session of its own, kept under the home", () => {
    const { manager, views } = setup();
    manager.open("/src/my-app/.worktrees/fix-login-3f2a", "localhost:3000");
    manager.open("/src/my-app/.worktrees/fix-login-3f2a", "localhost:3000/about");
    manager.open("/src/my-app/.worktrees/add-search-9c1d", "localhost:3001");
    expect(views[0].sessionDir).toBe(views[1].sessionDir);
    expect(views[2].sessionDir).not.toBe(views[0].sessionDir);
    for (const view of views) {
      expect(view.sessionDir).toMatch(/^\/tmp\/orch-home\/desktop\/previews\/[0-9a-f]{16}$/);
    }
  });

  it("refuses a worktree that isn't an absolute path", () => {
    const { manager, views } = setup();
    expect(() => manager.open("my-app", "localhost:3000")).toThrow(/absolute/);
    expect(views).toHaveLength(0);
  });

  it("opens a tab on the URL, or on a blank page, and makes it the active one", () => {
    const { manager, views } = setup();
    const first = manager.open("/wt/a", "localhost:3000");
    const second = manager.open("/wt/a");
    expect(views[0].url).toBe("http://localhost:3000/");
    expect(views[1].url).toBe("about:blank");
    expect(manager.list().map((tab) => [tab.id, tab.active])).toEqual([
      [first, false],
      [second, true],
    ]);
  });

  it("refuses to open or navigate to a URL it won't load", () => {
    const { manager, views } = setup();
    expect(() => manager.open("/wt/a", "file:///etc/hosts")).toThrow();
    expect(views).toHaveLength(0);
    const id = manager.open("/wt/a", "localhost:3000");
    expect(() => manager.navigate(id, "javascript:alert(1)")).toThrow();
    expect(views[0].url).toBe("http://localhost:3000/");
    manager.navigate(id, "localhost:3000/login");
    expect(views[0].url).toBe("http://localhost:3000/login");
  });

  it("goes back, forward and reloads the tab asked for", () => {
    const { manager, views } = setup();
    const id = manager.open("/wt/a", "localhost:3000");
    manager.back(id);
    manager.forward(id);
    manager.reload(id);
    expect([views[0].back, views[0].forward, views[0].reloads]).toEqual([1, 1, 1]);
    expect(() => manager.back("nope")).toThrow(/no preview tab/);
  });

  it("shows only the active tab, in the area it was placed in", () => {
    const { manager, views, shown } = setup();
    const first = manager.open("/wt/a", "localhost:3000");
    manager.place(AREA, null);
    expect(shown).toEqual([views[0]]);
    expect(views[0].bounds).toEqual(AREA);

    manager.open("/wt/b", "localhost:3001");
    expect(shown).toEqual([views[1]]);
    expect(views[1].bounds).toEqual(AREA);

    manager.select(first);
    expect(shown).toEqual([views[0]]);
  });

  it("fits a device size into the area: centred across, at the top, never larger", () => {
    const { manager, views } = setup();
    manager.open("/wt/a", "localhost:3000");
    manager.place(AREA, { width: 390, height: 844 });
    expect(views[0].bounds).toEqual({ x: 300 + 255, y: 80, width: 390, height: 600 });
    manager.place(AREA, { width: 1280, height: 800 });
    expect(views[0].bounds).toEqual(AREA);
  });

  it("rounds the bounds, which Electron needs as whole pixels", () => {
    const { manager, views } = setup();
    manager.open("/wt/a", "localhost:3000");
    manager.place({ x: 10.4, y: 20.6, width: 500.5, height: 300.2 }, null);
    expect(views[0].bounds).toEqual({ x: 10, y: 21, width: 501, height: 300 });
  });

  it("hides the active tab until it is placed again", () => {
    const { manager, views, shown } = setup();
    manager.open("/wt/a", "localhost:3000");
    manager.place(AREA, null);
    manager.hide();
    expect(shown).toEqual([]);
    // A new tab while hidden stays hidden too.
    manager.open("/wt/a", "localhost:3000/b");
    expect(shown).toEqual([]);
    manager.place(AREA, null);
    expect(shown).toEqual([views[1]]);
  });

  it("closes a tab and makes its neighbour the active one", () => {
    const { manager, views, shown } = setup();
    const a = manager.open("/wt/a", "localhost:3000");
    const b = manager.open("/wt/a", "localhost:3001");
    const c = manager.open("/wt/a", "localhost:3002");
    manager.place(AREA, null);
    manager.select(b);
    manager.close(b);
    expect(views[1].closed).toBe(true);
    expect(manager.list().map((tab) => tab.id)).toEqual([a, c]);
    expect(manager.list().find((tab) => tab.active)?.id).toBe(c);
    expect(shown).toEqual([views[2]]);
    manager.close(c);
    manager.close(a);
    expect(manager.list()).toEqual([]);
    expect(shown).toEqual([]);
  });

  it("opens a page's new window as a tab of the same worktree", () => {
    const { manager, views } = setup();
    manager.open("/wt/a", "localhost:3000");
    views[0].events.open("http://localhost:3000/help");
    expect(views).toHaveLength(2);
    expect(views[1].sessionDir).toBe(views[0].sessionDir);
    expect(views[1].url).toBe("http://localhost:3000/help");
    expect(manager.list()[1]).toMatchObject({ worktree: "/wt/a", active: true });
    // One it won't load is dropped.
    views[0].events.open("file:///etc/hosts");
    expect(views).toHaveLength(2);
  });

  it("lets a page navigate only to what a tab may load", () => {
    const { manager, views } = setup();
    manager.open("/wt/a", "localhost:3000");
    expect(views[0].events.allowed("http://localhost:3000/next")).toBe(true);
    expect(views[0].events.allowed("about:blank")).toBe(true);
    expect(views[0].events.allowed("file:///etc/hosts")).toBe(false);
  });

  it("lists each tab's state and reports every change", () => {
    const { manager, views, lists } = setup();
    const id = manager.open("/wt/a", "localhost:3000");
    views[0].title = "My app";
    views[0].loading = true;
    views[0].events.changed();
    expect(lists.at(-1)).toEqual([
      {
        id,
        worktree: "/wt/a",
        url: "http://localhost:3000/",
        title: "My app",
        loading: true,
        canGoBack: true,
        canGoForward: false,
        active: true,
        owner: null,
        sharedWith: [],
      },
    ]);
  });

  it("closes every tab at once, as when the window goes", () => {
    const { manager, views } = setup();
    manager.open("/wt/a", "localhost:3000");
    manager.open("/wt/b", "localhost:3001");
    manager.closeAll();
    expect(views.every((view) => view.closed)).toBe(true);
    expect(manager.list()).toEqual([]);
  });
});

describe("agents' tabs", () => {
  const ALICE: Caller = { agent: "fix-login-3f2a", worktree: "/wt/fix-login" };
  const BOB: Caller = { agent: "add-search-9c1d", worktree: "/wt/add-search" };

  it("opens an agent's tab in its worktree's session, in the background", async () => {
    const { manager, views, shown } = setup();
    const yours = manager.open("/wt/a", "localhost:3000");
    manager.place(AREA, null);
    const id = await manager.agentHost().open(ALICE, "http://localhost:3001/");
    expect(views[1].sessionDir).toBe(manager.sessionDir(ALICE.worktree));
    expect(manager.list().find((tab) => tab.active)?.id).toBe(yours);
    expect(shown).toEqual([views[0]]);
    expect(views[1].bounds).toEqual({ x: 0, y: 0, ...BACKGROUND_SIZE });
    expect(manager.list().find((tab) => tab.id === id)).toMatchObject({
      owner: ALICE.agent,
      sharedWith: [],
    });
    // Attached before it loaded, with the domains the tools read on.
    expect(views[1].sent).toEqual(["Page.enable", "Runtime.enable", "Log.enable", "DOM.enable"]);
  });

  it("lets an agent see only the tabs it opened and those shared with it", async () => {
    const { manager } = setup();
    const host = manager.agentHost();
    const yours = manager.open("/wt/a", "https://mail.example.com/");
    const alices = await host.open(ALICE, "http://localhost:3001/");
    const bobs = await host.open(BOB, "http://localhost:3002/");
    expect(host.list(ALICE).map((page) => page.id)).toEqual([alices]);
    for (const id of [yours, bobs, "p99"]) {
      expect(() => host.page(ALICE, id)).toThrow(`page ${id} is not shared with you`);
    }
    await expect(host.navigate(ALICE, yours, "http://localhost:3001/")).rejects.toThrow(
      "not shared with you",
    );

    manager.share(yours, ALICE.agent);
    expect(host.list(ALICE).map((page) => page.id)).toEqual([yours, alices]);
    expect(host.page(ALICE, yours).info).toMatchObject({ url: "https://mail.example.com/", owner: null });
    expect(manager.list()[0].sharedWith).toEqual([ALICE.agent]);
    expect(host.list(BOB).map((page) => page.id)).toEqual([bobs]);

    manager.unshare(yours, ALICE.agent);
    expect(() => host.page(ALICE, yours)).toThrow("not shared with you");
  });

  it("refuses what the preview won't load", async () => {
    const { manager, views } = setup();
    await expect(manager.agentHost().open(ALICE, "file:///etc/hosts")).rejects.toThrow();
    expect(views).toHaveLength(0);
  });

  it("gives a new window an agent's page opens to that agent, in the background", async () => {
    const { manager, views } = setup();
    const yours = manager.open("/wt/a", "localhost:3000");
    await manager.agentHost().open(ALICE, "http://localhost:3001/");
    views[1].events.open("http://localhost:3001/help");
    expect(manager.list()[2]).toMatchObject({ owner: ALICE.agent, active: false });
    expect(manager.list().find((tab) => tab.active)?.id).toBe(yours);
  });

  it("starts afresh on a CDP that was detached", async () => {
    const { manager, views } = setup();
    const host = manager.agentHost();
    const id = await host.open(ALICE, "http://localhost:3001/");
    const first = host.page(ALICE, id).state;
    expect(host.page(ALICE, id).state).toBe(first);
    views[0].protocol = null;
    expect(host.page(ALICE, id).state).not.toBe(first);
  });

  it("leaves no tab behind when its page can't be attached", async () => {
    const failing = (): Cdp => ({
      send: async () => {
        throw new Error("attach failed");
      },
      on: () => () => {},
    });
    // Domains that won't turn on: the tab is closed again.
    const refusing = setup((view) => (view.protocol = failing()));
    await expect(refusing.manager.agentHost().open(ALICE, "http://localhost:3001/")).rejects.toThrow(
      "attach failed",
    );
    expect(refusing.manager.list()).toEqual([]);
    expect(refusing.views[0].closed).toBe(true);

    // A debugger that won't attach at all: the view is closed and never listed.
    const throwing = setup((view) => {
      view.cdp = () => {
        throw new Error("attach failed");
      };
    });
    await expect(throwing.manager.agentHost().open(ALICE, "http://localhost:3001/")).rejects.toThrow(
      "attach failed",
    );
    expect(throwing.manager.list()).toEqual([]);
    expect(throwing.views[0].closed).toBe(true);
    // You can still open tabs, which aren't attached.
    expect(() => throwing.manager.open("/wt/a", "localhost:3000")).not.toThrow();
  });

  it("needs an agent to share with", () => {
    const { manager } = setup();
    const id = manager.open("/wt/a", "localhost:3000");
    expect(() => manager.share(id, "")).toThrow();
    expect(() => manager.share("p99", ALICE.agent)).toThrow(/no preview tab/);
  });
});

describe("a tab's console and network log", () => {
  const request = { method: "GET", url: "http://localhost:3000/api", type: "xhr" };

  it("keeps what each tab's page logs and fetches, apart from the other tabs'", () => {
    const { manager, views, logged } = setup();
    const first = manager.open("/wt/a", "localhost:3000");
    const second = manager.open("/wt/a", "localhost:3000");
    views[0].events.console({ level: "info", message: "hello", source: "app.js", line: 3 });
    views[1].events.requestStarted({ id: 1, ...request, timestamp: 10 });
    views[1].events.requestEnded({ id: 1, ...request, timestamp: 15, status: 200 });

    expect(manager.log(first)).toEqual({
      console: [{ level: "info", message: "hello", source: "app.js", line: 3 }],
      network: [],
    });
    expect(manager.log(second).network).toEqual([
      { id: 1, ...request, status: 200, time: 5, error: null },
    ]);
    expect(logged).toEqual([first, second, second]);
  });

  it("clears a tab's log", () => {
    const { manager, views, logged } = setup();
    const id = manager.open("/wt/a", "localhost:3000");
    views[0].events.console({ level: "error", message: "boom", source: "", line: 0 });
    manager.clearLog(id);
    expect(manager.log(id)).toEqual({ console: [], network: [] });
    expect(logged).toEqual([id, id]);
  });

  it("ignores what a closed tab's page still reports", () => {
    const { manager, views, logged } = setup();
    const id = manager.open("/wt/a", "localhost:3000");
    manager.close(id);
    views[0].events.console({ level: "info", message: "late", source: "", line: 0 });
    expect(logged).toEqual([]);
    expect(() => manager.log(id)).toThrow(/no preview tab/);
    expect(() => manager.clearLog(id)).toThrow(/no preview tab/);
  });
});
