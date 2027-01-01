// A stand-in for `window.openfleet.preview`: it keeps tabs as the main process would, records
// every call, and pushes the tabs to the panel after each change.

import { vi } from "vitest";

import type { PickedElement } from "../../src/main/elementPick";
import type { PreviewLog } from "../../src/main/previewLog";
import type { PreviewTab, Rect, Size } from "../../src/main/previews";
import type { OpenfleetApi } from "../../src/preload";

export interface FakePreview {
  api: OpenfleetApi["preview"];
  tabs: PreviewTab[];
  calls: { name: string; args: unknown[] }[];
  /** The last `place` since the last `hide`, or null while hidden. */
  placed: { area: Rect; device: Size | null } | null;
  /** Each tab's log, as `log` answers; empty for a tab not in it. */
  logs: Record<string, PreviewLog>;
  /** Tells the panel these tabs' logs changed, as the main process does. */
  logged(ids: string[]): void;
  /** Ends the pick under way: the element clicked, null for a cancel, or a failure. */
  choose(element: PickedElement | null | Error): void;
}

export function fakePreview(): FakePreview {
  let listener: ((tabs: PreviewTab[]) => void) | null = null;
  let logListener: ((ids: string[]) => void) | null = null;
  let next = 1;
  const fake: FakePreview = {
    api: null as never,
    tabs: [],
    calls: [],
    placed: null,
    logs: {},
    logged: (ids) => logListener?.(ids),
    choose: () => {},
  };
  const push = () => listener?.(fake.tabs.map((tab) => ({ ...tab })));
  const record = (name: string, args: unknown[]) => fake.calls.push({ name, args });
  const find = (id: string) => {
    const tab = fake.tabs.find((tab) => tab.id === id);
    if (!tab) throw new Error(`no preview tab ${id}`);
    return tab;
  };
  const activate = (id: string) => {
    for (const tab of fake.tabs) tab.active = tab.id === id;
  };
  const load = (input: string) => {
    if (/^(javascript|file|data):/.test(input)) {
      throw new Error("the preview opens only http and https URLs");
    }
    return input.includes("://") || input === "about:blank" ? input : `http://${input}/`;
  };

  fake.api = {
    list: vi.fn(async () => fake.tabs.map((tab) => ({ ...tab }))),
    open: vi.fn(async (worktree: string, url?: string) => {
      record("open", [worktree, url]);
      const id = `p${next++}`;
      fake.tabs.push({
        id,
        worktree,
        url: load(url ?? "about:blank"),
        title: "",
        loading: false,
        canGoBack: false,
        canGoForward: false,
        active: true,
        owner: null,
        sharedWith: [],
        picking: false,
      });
      activate(id);
      push();
      return id;
    }),
    start: vi.fn(async (chatId: string) => void record("start", [chatId])),
    navigate: vi.fn(async (id: string, url: string) => {
      record("navigate", [id, url]);
      find(id).url = load(url);
      push();
    }),
    back: vi.fn(async (id: string) => void record("back", [id])),
    forward: vi.fn(async (id: string) => void record("forward", [id])),
    reload: vi.fn(async (id: string) => void record("reload", [id])),
    select: vi.fn(async (id: string) => {
      record("select", [id]);
      activate(find(id).id);
      push();
    }),
    close: vi.fn(async (id: string) => {
      record("close", [id]);
      const at = fake.tabs.indexOf(find(id));
      const wasActive = fake.tabs[at].active;
      fake.tabs.splice(at, 1);
      const next = fake.tabs[at] ?? fake.tabs[at - 1];
      if (wasActive && next) activate(next.id);
      push();
    }),
    pick: vi.fn((id: string) => {
      record("pick", [id]);
      const tab = find(id);
      tab.picking = true;
      push();
      return new Promise<PickedElement | null>((resolve, reject) => {
        fake.choose = (element) => {
          fake.choose = () => {};
          tab.picking = false;
          push();
          if (element instanceof Error) reject(element);
          else resolve(element);
        };
      });
    }),
    still: vi.fn(async () => null),
    redraw: vi.fn(async (id: string, area: Rect, device: Size | null) => {
      record("redraw", [id, area, device]);
      return null;
    }),
    cancelPick: vi.fn(async () => {
      record("cancelPick", []);
      fake.choose(null);
    }),
    log: vi.fn(async (id: string) => {
      find(id);
      const log = fake.logs[id] ?? { console: [], network: [] };
      return { console: [...log.console], network: [...log.network] };
    }),
    clearLog: vi.fn(async (id: string) => {
      record("clearLog", [id]);
      find(id);
      fake.logs[id] = { console: [], network: [] };
      logListener?.([id]);
    }),
    share: vi.fn(async (id: string, agent: string) => {
      record("share", [id, agent]);
      const tab = find(id);
      if (!tab.sharedWith.includes(agent)) tab.sharedWith = [...tab.sharedWith, agent];
      push();
    }),
    unshare: vi.fn(async (id: string, agent: string) => {
      record("unshare", [id, agent]);
      const tab = find(id);
      tab.sharedWith = tab.sharedWith.filter((other) => other !== agent);
      push();
    }),
    place: vi.fn(async (area: Rect, device: Size | null) => {
      record("place", [area, device]);
      fake.placed = { area, device };
    }),
    hide: vi.fn(async () => {
      record("hide", []);
      fake.placed = null;
    }),
    external: vi.fn(async (url: string) => {
      record("external", [url]);
    }),
    onTabs: (callback) => {
      listener = callback;
      return () => {
        listener = null;
      };
    },
    onLogged: (callback) => {
      logListener = callback;
      return () => {
        logListener = null;
      };
    },
  };
  return fake;
}
