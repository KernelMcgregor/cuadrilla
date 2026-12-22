// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RELEASES, type ReleaseStatus } from "../src/main/release";
import type { SyncStatus } from "../src/main/pullSync";
import type { ServiceStatus } from "../src/main/service";
import { App } from "../src/renderer/App";
import {
  DEFAULT_LAYOUT,
  movePanel,
  resize,
  setActive,
  type Layout,
} from "../src/renderer/layout/model";
import type { LiveState } from "../src/renderer/tasks/state";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder, MY_APP } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { agent, live } from "./fixtures/live";
import { fakePreview } from "./fixtures/preview";
import { fakeTerminal } from "./fixtures/terminal";

const RUNNING: ServiceStatus = {
  state: "running",
  port: 8790,
  version: "0.1.0",
  owned: true,
  pid: 42,
  error: null,
};

let stored: unknown;
let saved: { repo: string; layout: Layout }[];
let current: unknown;
let preview: ReturnType<typeof fakePreview>;
let release: ReleaseStatus;
let releaseListener: ((status: ReleaseStatus) => void) | null;

beforeEach(() => {
  stored = null;
  saved = [];
  current = null;
  preview = fakePreview();
  release = { state: "idle" };
  releaseListener = null;
  window.openfleet = {
    dictation: fakeDictation().api,
    issues: noIssues(),
    folder: fakeFolder(),
    service: {
      status: async () => RUNNING,
      onStatus: () => () => {},
    },
    release: {
      status: async () => release,
      onStatus: (callback) => {
        releaseListener = callback;
        return () => {
          releaseListener = null;
        };
      },
      open: vi.fn(async () => {}),
    },
    appearance: { load: async () => null, save: async () => {}, onChanged: () => () => {} },
    layout: {
      load: vi.fn(async () => stored),
      save: vi.fn(async (repo: string, layout: unknown) => {
        saved.push({ repo, layout: layout as Layout });
      }),
    },
    agentd: {
      watchEvents: () => () => {},
      call: vi.fn(async () => ({})),
      current: async () => current,
      onState: () => () => {},
    },
    terminal: fakeTerminal().api,
    git: noGit(),
    preview: preview.api,
  };
});

afterEach(cleanup);

async function renderApp() {
  render(<App />);
  // The shell appears once the saved layout has loaded.
  return screen.findByTestId("shell");
}

function area(name: "Left" | "Centre" | "Right") {
  return within(screen.getByRole("region", { name }));
}

/** Drops the panel `id` on `target`, as a drag of its header or tab would. */
function drag(id: string, target: HTMLElement) {
  const data = { "application/x-openfleet-panel": id };
  const dataTransfer = {
    types: Object.keys(data),
    getData: (type: string) => data[type as keyof typeof data] ?? "",
    dropEffect: "none",
  };
  fireEvent.dragOver(target, { dataTransfer });
  fireEvent.drop(target, { dataTransfer });
}

describe("the IDE shell", () => {
  it("shows tasks on the left, tabs in the centre, bus and ledger on the right", async () => {
    await renderApp();
    expect(window.openfleet.layout.load).toHaveBeenCalledWith(MY_APP.path);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("my-app");
    expect(document.title).toBe("my-app · cuadrilla");
    expect(area("Left").getByRole("region", { name: "Tasks" })).toBeTruthy();
    expect(area("Left").getByRole("region", { name: "Issues" })).toBeTruthy();
    const tabs = area("Centre")
      .getAllByRole("tab")
      .map((tab) => tab.textContent);
    // No worktree has a launch config: no preview.
    expect(tabs).toEqual([
      "Session",
      "Terminal",
      "Graph",
      "Pull request",
      "Skills",
      "Workflows",
      "Plan review",
    ]);
    for (const name of ["Message bus", "Token ledger", "Inbox", "Memory"]) {
      expect(area("Right").getByRole("region", { name })).toBeTruthy();
    }
  });

  it("switches the centre panel when a tab is clicked", async () => {
    await renderApp();
    const user = userEvent.setup();
    expect(area("Centre").getByRole("tab", { name: "Session" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    await user.click(area("Centre").getByRole("tab", { name: "Terminal" }));
    expect(area("Centre").getByRole("tab", { name: "Terminal" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(area("Centre").getByRole("tabpanel").getAttribute("aria-label")).toBe("Terminal");
  });

  it("moves a panel to another area from its menu, and saves the layout", async () => {
    await renderApp();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Move Token ledger" }));
    await user.click(screen.getByRole("menuitem", { name: "To the left" }));
    expect(area("Left").getByRole("region", { name: "Token ledger" })).toBeTruthy();
    expect(area("Right").queryByRole("region", { name: "Token ledger" })).toBeNull();
    await waitFor(() => expect(saved.at(-1)?.layout.areas.left.panels).toContain("ledger"));
    expect(saved.at(-1)?.repo).toBe(MY_APP.path);
  });

  it("moves a panel into the centre as a tab, and reorders within an area", async () => {
    await renderApp();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Move Message bus" }));
    await user.click(screen.getByRole("menuitem", { name: "To the centre" }));
    expect(area("Centre").getByRole("tab", { name: "Message bus" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    await user.click(screen.getByRole("button", { name: "Move Issues" }));
    await user.click(screen.getByRole("menuitem", { name: "Earlier" }));
    const left = area("Left")
      .getAllByRole("region")
      .map((panel) => panel.getAttribute("aria-label"));
    expect(left).toEqual(["Issues", "Tasks"]);
  });

  it("moves a dragged panel before the one it is dropped on, or last in an area", async () => {
    await renderApp();
    const header = (name: string) =>
      screen.getByRole("region", { name }).querySelector("header") as HTMLElement;
    const leftPanels = () =>
      area("Left")
        .getAllByRole("region")
        .map((panel) => panel.getAttribute("aria-label"));

    drag("ledger", header("Issues"));
    expect(leftPanels()).toEqual(["Tasks", "Token ledger", "Issues"]);
    drag("terminal", screen.getByRole("region", { name: "Right" }));
    expect(area("Right").getAllByRole("region").at(-1)?.getAttribute("aria-label")).toBe(
      "Terminal",
    );
    drag("bus", area("Centre").getByRole("tab", { name: "Session" }));
    expect(area("Centre").getAllByRole("tab")[0].textContent).toBe("Message bus");
  });

  it("leaves a panel in place when it is dropped on itself", async () => {
    await renderApp();
    const issues = screen.getByRole("region", { name: "Issues" }).querySelector("header")!;
    drag("issues", issues);
    const left = area("Left")
      .getAllByRole("region")
      .map((panel) => panel.getAttribute("aria-label"));
    expect(left).toEqual(["Tasks", "Issues"]);
    drag("graph", area("Centre").getByRole("tab", { name: "Graph" }));
    expect(area("Centre").getAllByRole("tab")[2].textContent).toBe("Graph");
  });

  it("moves between the items of a panel's menu with the arrow keys", async () => {
    await renderApp();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Move Issues" }));
    const items = screen.getAllByRole("menuitem").map((item) => item.textContent);
    expect(items).toEqual(["Earlier", "To the centre", "To the right"]);
    expect(document.activeElement?.textContent).toBe("Earlier");
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toBe("To the centre");
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(document.activeElement?.textContent).toBe("To the right");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("resizes a column with the arrow keys on its splitter", async () => {
    const shell = await renderApp();
    const user = userEvent.setup();
    const splitter = screen.getByRole("separator", { name: "Resize the left column" });
    expect(splitter.getAttribute("aria-valuenow")).toBe(String(DEFAULT_LAYOUT.widths.left));
    splitter.focus();
    await user.keyboard("{ArrowRight}{ArrowRight}");
    const width = DEFAULT_LAYOUT.widths.left + 32;
    expect(splitter.getAttribute("aria-valuenow")).toBe(String(width));
    expect(shell.style.gridTemplateColumns).toContain(`${width}px`);

    const right = screen.getByRole("separator", { name: "Resize the right column" });
    right.focus();
    await user.keyboard("{ArrowLeft}");
    expect(right.getAttribute("aria-valuenow")).toBe(String(DEFAULT_LAYOUT.widths.right + 16));
    await waitFor(() => expect(saved.at(-1)?.layout.widths.left).toBe(width));
  });

  it("folds a side panel", async () => {
    await renderApp();
    const user = userEvent.setup();
    const toggle = area("Left").getByRole("button", { name: "Issues" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await waitFor(() => expect(saved.at(-1)?.layout.collapsed).toEqual(["issues"]));
  });

  it("applies the saved layout, and does not save it back unchanged", async () => {
    stored = resize(movePanel(DEFAULT_LAYOUT, "ledger", "left", 0), "left", 333);
    await renderApp();
    expect(area("Left").getAllByRole("region")[0].getAttribute("aria-label")).toBe("Token ledger");
    expect(
      screen.getByRole("separator", { name: "Resize the left column" }).getAttribute("aria-valuenow"),
    ).toBe("333");
    await act(() => new Promise((done) => setTimeout(done, 400)));
    expect(saved).toEqual([]);
  });

  it("uses the default layout when the saved one is damaged", async () => {
    stored = { version: 1, areas: "garbage" };
    await renderApp();
    expect(area("Centre").getAllByRole("tab")).toHaveLength(7);
  });

  it("resets the layout", async () => {
    stored = movePanel(DEFAULT_LAYOUT, "ledger", "left", 0);
    await renderApp();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Reset layout" }));
    expect(area("Right").getByRole("region", { name: "Token ledger" })).toBeTruthy();
    await waitFor(() => expect(saved.at(-1)?.layout).toEqual(DEFAULT_LAYOUT));
  });

  it("still shows the service's status", async () => {
    await renderApp();
    const state = await screen.findByTestId("service-state");
    expect(state.getAttribute("data-state")).toBe("running");
    expect(screen.getByTestId("service-version").textContent).toBe("0.1.0");
    expect(screen.getByText("by this app")).toBeTruthy();
  });

  it("says when the host's rate limit delays the pull requests, and only then", async () => {
    let push: (status: SyncStatus) => void = () => {};
    window.openfleet.git.onSyncStatus = (callback) => {
      push = callback;
      return () => {};
    };
    await renderApp();
    await screen.findByTestId("service-state");
    expect(screen.queryByTestId("sync-delayed")).toBeNull();
    act(() => push({ delayed: true, until: null }));
    expect(screen.getByTestId("sync-delayed").textContent).toBe(
      "delayed by the host's rate limit",
    );
    act(() => push({ delayed: true, until: Date.UTC(2026, 11, 22, 14, 5) }));
    expect(screen.getByTestId("sync-delayed").textContent).toMatch(/^delayed until .*05.* by the host's rate limit$/);
    act(() => push({ delayed: false, until: null }));
    expect(screen.queryByTestId("sync-delayed")).toBeNull();
  });

  it("shows no update notice until a check finds a newer release", async () => {
    await renderApp();
    await screen.findByTestId("service-state");
    expect(screen.queryByTestId("release-notice")).toBeNull();
    for (const status of [
      { state: "error", error: "could not reach GitHub: offline" },
      { state: "current", installed: "0.2.0", latest: "0.2.0", url: RELEASES },
    ] as ReleaseStatus[]) {
      act(() => releaseListener?.(status));
      expect(screen.queryByTestId("release-notice")).toBeNull();
    }
  });

  it("links a newer release to its page, opened outside the app", async () => {
    const url = `${RELEASES}/tag/v0.3.0`;
    release = { state: "newer", installed: "0.2.0", latest: "0.3.0", url };
    await renderApp();
    const notice = await screen.findByTestId("release-notice");
    expect(notice.textContent).toBe("cuadrilla 0.3.0 is out");
    expect(notice.getAttribute("href")).toBe(url);
    await userEvent.setup().click(notice);
    expect(window.openfleet.release.open).toHaveBeenCalledWith(url);
  });
});

describe("the preview, an add-on", () => {
  const centreTabs = () =>
    area("Centre")
      .getAllByRole("tab")
      .map((tab) => tab.textContent);

  it("shows no preview UI for a repo without a launch config", async () => {
    current = live([agent("web-1a2b", { cwd: "~/src/my-app/.worktrees/web-1a2b" })]);
    // A saved layout with the preview in front still hides it.
    stored = setActive(DEFAULT_LAYOUT, "preview");
    await renderApp();
    await act(() => new Promise((done) => setTimeout(done, 50)));
    expect(centreTabs()).not.toContain("Preview");
    expect(area("Centre").getByRole("tabpanel").getAttribute("aria-label")).toBe("Session");
    expect(screen.queryByTestId("preview-viewport")).toBeNull();
    expect(screen.queryByRole("button", { name: "New preview tab" })).toBeNull();
    expect(preview.placed).toBeNull();
  });

  it("shows the Preview tab, in its place, when a worktree has a launch config", async () => {
    current = live([
      agent("api-3c4d", { cwd: "~/src/my-app/.worktrees/api-3c4d" }),
      agent("web-1a2b", { cwd: "~/src/my-app/.worktrees/web-1a2b", launch_config: true }),
    ]);
    await renderApp();
    await screen.findByRole("tab", { name: "Preview" });
    expect(centreTabs()).toEqual([
      "Session",
      "Terminal",
      "Preview",
      "Graph",
      "Pull request",
      "Skills",
      "Workflows",
      "Plan review",
    ]);
  });

  it("keeps the Preview tab while a preview tab is open, as one an agent opened", async () => {
    current = live([agent("web-1a2b", { cwd: "~/src/my-app/.worktrees/web-1a2b" })]);
    await preview.api.open("~/src/my-app/.worktrees/web-1a2b", "http://localhost:3000");
    await renderApp();
    expect(await screen.findByRole("tab", { name: "Preview" })).toBeTruthy();
  });

  it("hides Graph and Pull request in a folder without Git", async () => {
    current = live([]);
    Object.assign((current as LiveState).projects[0], { base_branch: "", git: false });
    await renderApp();
    await waitFor(() =>
      expect(centreTabs()).toEqual([
        "Session",
        "Terminal",
        "Skills",
        "Workflows",
        "Plan review",
      ]),
    );
  });

  it("keeps a hidden panel's place when another moves past it", async () => {
    await renderApp();
    const user = userEvent.setup();
    await user.click(area("Centre").getByRole("tab", { name: "Graph" }));
    await user.click(screen.getByRole("button", { name: "Move Graph" }));
    await user.click(screen.getByRole("menuitem", { name: "Earlier" }));
    expect(centreTabs()).toEqual([
      "Session",
      "Graph",
      "Terminal",
      "Pull request",
      "Skills",
      "Workflows",
      "Plan review",
    ]);
    await waitFor(() =>
      expect(saved.at(-1)?.layout.areas.centre.panels).toEqual([
        "session",
        "graph",
        "terminal",
        "preview",
        "pr",
        "skills",
        "workflows",
        "plan",
      ]),
    );
  });
});
