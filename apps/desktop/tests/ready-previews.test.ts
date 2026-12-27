import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { PreviewManager } from "../src/main/previews";
import { PAGE_WAIT_MS, ReadyPreviews, servesPage, type ReadyDeps } from "../src/main/readyPreviews";

const TREE = "/src/my-app/.worktrees/fix-login-3f2a";
const START = Date.parse("2026-12-27T10:00:00Z");

const entry = (fields: object = {}) => ({
  ...{ chat: "lead-1a2b", agent: "lead-1a2b", round: 1, since: "2026-12-27T10:05:00+00:00" },
  ...{ preview: true, ...fields },
});
const server = (port: number, run: string | null = "web") => ({
  ...{ chat: "lead-1a2b", port, url: `http://localhost:${port}`, run },
});

/** The tabs of one folder, as PreviewManager keeps them. */
function fakeTabs(urls: { url: string; owner?: string }[] = []) {
  const tabs = urls.map(({ url, owner = null }: { url: string; owner?: string | null }, at) => ({
    ...{ id: `p${at + 1}`, worktree: TREE, url, owner },
  }));
  return {
    list: () => tabs,
    open: vi.fn((worktree: string, url: string, _options: object) => {
      tabs.push({ id: `p${tabs.length + 1}`, worktree, url: `${url}/`, owner: null });
    }),
    reload: vi.fn(),
  };
}

function setup(state: object, over: Partial<ReadyDeps> = {}, tabs = fakeTabs()) {
  const live = {
    projects: [{ path: "/src/my-app", agents: [{ id: "lead-1a2b", name: "lead", cwd: TREE }] }],
    ready: [entry()],
    servers: [server(5173)],
    ...state,
  };
  const run = vi.fn(async (_id: string) => {});
  const deps: ReadyDeps = {
    state: () => live,
    run,
    previews: () => tabs as unknown as PreviewManager,
    isPage: async () => true,
    wait: async () => {},
    startedAt: START,
    ...over,
  };
  return { live, run, tabs, ready: new ReadyPreviews(deps) };
}

/** Lets the promises under way settle. */
const settle = () => new Promise((done) => setTimeout(done, 5));

describe("the Preview of a chat that is ready to test", () => {
  it("runs its commands once per change, and opens its page behind what you look at", async () => {
    const { live, run, tabs, ready } = setup({});
    ready.update();
    ready.update();
    await ready.start("lead-1a2b");
    await settle();
    expect(run.mock.calls).toEqual([["lead-1a2b"]]);
    expect(tabs.open.mock.calls).toEqual([[TREE, "http://localhost:5173", { background: true }]]);

    // The same agents changed it again: the page it has loads again.
    live.ready = [entry({ round: 2 })];
    ready.update();
    await settle();
    expect(run).toHaveBeenCalledTimes(2);
    expect(tabs.open).toHaveBeenCalledTimes(1);
    expect(tabs.reload.mock.calls).toEqual([["p1"]]);
  });

  it("starts nothing when the profile says no, or in a folder no window shows", async () => {
    const off = setup({ ready: [entry({ preview: false })] });
    off.ready.update();
    await off.ready.start("lead-1a2b");
    const closed = setup({}, { previews: () => null });
    closed.ready.update();
    expect([off.run, closed.run].map((run) => run.mock.calls.length)).toEqual([0, 0]);
  });

  it("leaves a change from before the app started until you open its chat", async () => {
    const { run, ready } = setup({ ready: [entry({ since: "2026-12-27T09:00:00+00:00" })] });
    ready.update();
    expect(run).not.toHaveBeenCalled();
    await ready.start("lead-1a2b");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("says why its commands could not be run, and runs them once they can be", async () => {
    const run = vi.fn(async (_id: string) => {});
    run.mockRejectedValueOnce(new Error("Confirm the project's run commands first."));
    run.mockRejectedValueOnce(new Error("Confirm the project's run commands first."));
    const { tabs, ready } = setup({ servers: [server(20000, null)] }, { run });
    ready.update();
    await settle();
    expect(tabs.open).toHaveBeenCalledTimes(1); // an agent's server is opened all the same
    ready.update(); // not again with each live state
    expect(run).toHaveBeenCalledTimes(1);
    await expect(ready.start("lead-1a2b")).rejects.toThrow("Confirm the project's run commands");
    await settle();
    await ready.start("lead-1a2b");
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("opens the run command that serves a page, once it answers, and only once", async () => {
    let up = false;
    let waits = 0;
    const { tabs, ready } = setup(
      { servers: [server(20001, null), server(3001, "api"), server(5173)] },
      {
        isPage: async (url) => up && !url.includes(":3001"),
        wait: async () => {
          await settle();
          if (++waits === 3) up = true;
        },
      },
    );
    ready.update();
    await vi.waitFor(() => expect(tabs.open).toHaveBeenCalled());
    await settle();
    expect(tabs.open.mock.calls.map(([, url]) => url)).toEqual(["http://localhost:5173"]);
  });

  it("gives up when the chat goes on, or no page ever answers", async () => {
    let waited = 0;
    const never = setup({}, { isPage: async () => false, wait: async (ms) => void (waited += ms) });
    never.ready.update();
    await vi.waitFor(() => expect(waited).toBeGreaterThan(PAGE_WAIT_MS));
    expect(never.tabs.open).not.toHaveBeenCalled();

    let looks = 0;
    const on = setup({}, { isPage: async () => (looks++, false), wait: async () => void (on.live.ready = []) });
    on.ready.update();
    await settle();
    expect(looks).toBe(1);
  });

  it("leaves an agent's page and pages of elsewhere alone", async () => {
    const tabs = fakeTabs([
      { url: "http://localhost:5173/", owner: "w-3f2a" },
      { url: "https://example.com/" },
    ]);
    const { ready } = setup({}, {}, tabs);
    ready.update();
    await settle();
    expect(tabs.reload).not.toHaveBeenCalled();
    expect(tabs.open).toHaveBeenCalledTimes(1);
  });
});

describe("servesPage", () => {
  let http: Server | null = null;
  afterEach(() => http?.close());

  async function answers(status: number, headers: Record<string, string>): Promise<boolean> {
    http?.close();
    http = createServer((_request, reply) => reply.writeHead(status, headers).end("x"));
    await new Promise<void>((done) => http!.listen(0, "127.0.0.1", done));
    return servesPage(`http://127.0.0.1:${(http.address() as AddressInfo).port}`);
  }

  it("tells a page from an API's answer, an error and nothing at all", async () => {
    expect(await answers(200, { "content-type": "text/html; charset=utf-8" })).toBe(true);
    expect(await answers(302, { location: "/login" })).toBe(true);
    expect(await answers(200, { "content-type": "application/json" })).toBe(false);
    expect(await answers(404, { "content-type": "text/html" })).toBe(false);
    expect(await servesPage("http://127.0.0.1:1")).toBe(false);
  });
});
