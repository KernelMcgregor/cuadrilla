import { describe, expect, it } from "vitest";

import {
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

  constructor(
    readonly sessionDir: string,
    readonly events: PreviewEvents,
  ) {}

  load(url: string): void {
    this.url = url;
    this.events.changed();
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

function setup() {
  const views: FakeView[] = [];
  const shown: FakeView[] = [];
  const lists: PreviewTab[][] = [];
  const deps: PreviewDeps = {
    createView(sessionDir, events) {
      const view = new FakeView(sessionDir, events);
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
  };
  return { manager: new PreviewManager(deps, HOME), views, shown, lists };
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
