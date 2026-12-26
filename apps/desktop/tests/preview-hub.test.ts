// The previews of several folders' windows (src/main/previewHub.ts): each folder has its own
// tabs, and an agent reaches its tabs whichever folder they are in.

import type { Cdp } from "@openfleet/browser-tools";
import { describe, expect, it } from "vitest";

import { PreviewHub } from "../src/main/previewHub";
import type { PreviewDeps, PreviewEvents, PreviewView } from "../src/main/previews";

const AREA = { x: 0, y: 0, width: 800, height: 600 };
const LEAD = { agent: "lead-1a2b", worktree: "/work/a" };
const OTHER = { agent: "lead-3c4d", worktree: "/work/b" };

function view(events: PreviewEvents): PreviewView {
  const cdp: Cdp = { send: async () => ({}), on: () => () => {} };
  let url = "";
  return {
    get url() {
      return url;
    },
    title: "",
    loading: false,
    load(next) {
      url = next;
      events.changed();
    },
    loaded: async () => {},
    cdp: () => cdp,
    goBack() {},
    goForward() {},
    reload() {},
    canGoBack: () => false,
    canGoForward: () => false,
    setBounds() {},
    capture: async () => null,
    close() {},
  };
}

function hub() {
  /** What is on each folder's window, and the folders whose dependencies were disposed of. */
  const shown: Record<string, string[]> = {};
  const disposed: string[] = [];
  const made = new PreviewHub("/tmp/orch-home", (folder): PreviewDeps & { dispose(): void } => ({
    createView: (_dir, events) => view(events),
    show: (each) => void (shown[folder] = [...(shown[folder] ?? []), each.url]),
    hide: (each) => void (shown[folder] = shown[folder].filter((url) => url !== each.url)),
    changed() {},
    logged() {},
    dispose: () => void disposed.push(folder),
  }));
  return { hub: made, shown, disposed };
}

describe("PreviewHub", () => {
  it("keeps each folder's tabs, active tab and place apart", () => {
    const { hub: previews, shown } = hub();
    previews.of("/src/a").open("/work/a", "http://localhost:3000");
    previews.of("/src/b").open("/work/b", "http://localhost:4000");
    previews.of("/src/a").place(AREA, null);
    previews.of("/src/b").place(AREA, null);
    expect(shown).toEqual({
      "/src/a": ["http://localhost:3000/"],
      "/src/b": ["http://localhost:4000/"],
    });
    previews.of("/src/a").hide();
    expect(shown["/src/b"]).toEqual(["http://localhost:4000/"]);
    const ids = ["/src/a", "/src/b"].flatMap((f) => previews.of(f).list().map((tab) => tab.id));
    expect(new Set(ids).size).toBe(2);
  });

  it("takes a folder's preview off its window when its page reloads, until the next place", () => {
    const { hub: previews, shown, disposed } = hub();
    previews.of("/src/a").open("/work/a", "http://localhost:3000");
    previews.of("/src/b").open("/work/b", "http://localhost:4000");
    previews.of("/src/a").place(AREA, null);
    previews.of("/src/b").place(AREA, null);
    previews.hide("/src/a");
    expect(shown).toEqual({ "/src/a": [], "/src/b": ["http://localhost:4000/"] });
    previews.of("/src/a").place(AREA, null);
    expect(shown["/src/a"]).toEqual(["http://localhost:3000/"]);
    // A folder with no tabs yet gets none for it.
    previews.hide("/src/c");
    expect(shown["/src/c"]).toBeUndefined();
    previews.closeAll();
    expect(disposed).not.toContain("/src/c");
  });

  it("opens an agent's tab in its folder, and finds it by its id", async () => {
    const { hub: previews } = hub();
    const host = previews.agentHost(({ agent }) => (agent === LEAD.agent ? "/src/a" : "/src/b"));
    const mine = await host.open(LEAD, "http://localhost:3000");
    const theirs = await host.open(OTHER, "http://localhost:4000");
    expect(previews.of("/src/a").list().map((tab) => tab.id)).toEqual([mine]);
    expect(host.list(LEAD).map((page) => page.id)).toEqual([mine]);
    expect(host.page(LEAD, mine).info.url).toBe("http://localhost:3000/");
    await host.navigate(LEAD, mine, "http://localhost:3000/login");
    expect(host.page(LEAD, mine).info.url).toBe("http://localhost:3000/login");
    // Another agent's tab and one that isn't there read the same.
    expect(() => host.page(LEAD, theirs)).toThrow(`page ${theirs} is not shared with you`);
    expect(() => host.page(LEAD, "p99")).toThrow("page p99 is not shared with you");
    await expect(host.navigate(LEAD, "p99", "http://localhost")).rejects.toThrow("not shared");
  });

  it("refuses an agent's tab when there is no folder for it", async () => {
    const host = hub().hub.agentHost(() => {
      throw new Error("no folder is open");
    });
    await expect(host.open(LEAD, "http://localhost:3000")).rejects.toThrow("no folder is open");
    expect(host.list(LEAD)).toEqual([]);
  });

  it("closes one folder's tabs with its window, and all of them at the end", () => {
    const { hub: previews, disposed } = hub();
    previews.of("/src/a").open("/work/a");
    previews.of("/src/b").open("/work/b");
    previews.close("/src/a");
    expect(disposed).toEqual(["/src/a"]);
    expect(previews.of("/src/a").list()).toEqual([]);
    expect(previews.of("/src/b").list()).toHaveLength(1);
    previews.closeAll();
    expect(disposed).toContain("/src/b");
    expect(previews.of("/src/b").list()).toEqual([]);
  });
});
