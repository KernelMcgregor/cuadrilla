// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ServiceStatus } from "../src/main/service";
import { PreviewPanel } from "../src/renderer/preview/PreviewPanel";
import { agent, live } from "./fixtures/live";
import { fakePreview, type FakePreview } from "./fixtures/preview";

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
  agent("lead-9c1d", {
    name: "add-search",
    role: "lead",
    cwd: "/src/my-app/.worktrees/add-search-9c1d",
    branch: "orch/add-search-9c1d",
  }),
  agent("new-0000", { name: "not-started" }),
]);

let preview: FakePreview;
let current: unknown;

beforeEach(() => {
  preview = fakePreview();
  current = TEAM;
  window.openfleet = {
    service: { status: async () => RUNNING, onStatus: () => () => {} },
    layout: { load: async () => null, save: async () => {} },
    agentd: { call: async () => ({}), current: async () => current, onState: () => () => {} },
    preview: preview.api,
  };
});

afterEach(cleanup);

const names = (calls: FakePreview["calls"]) => calls.map((call) => call.name);

async function showPanel() {
  render(<PreviewPanel />);
  await screen.findByRole("option", { name: /add-search/ });
}

describe("PreviewPanel", () => {
  it("lists each worktree of the live state once, with its branch", async () => {
    await showPanel();
    const options = within(screen.getByRole("combobox", { name: "Worktree" }))
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(options).toEqual([
      "my-app / fix-login (orch/fix-login-3f2a)",
      "my-app / add-search (orch/add-search-9c1d)",
    ]);
  });

  it("says so when no agent has a worktree yet", async () => {
    current = live([agent("new-0000")]);
    render(<PreviewPanel />);
    expect(await screen.findByText(/No agent has a worktree yet/)).toBeTruthy();
  });

  it("opens the typed URL in a tab on the chosen worktree", async () => {
    const user = userEvent.setup();
    await showPanel();
    await user.selectOptions(screen.getByRole("combobox", { name: "Worktree" }), "my-app / add-search (orch/add-search-9c1d)");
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
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "http://localhost:3001/",
    ]);
  });

  it("opens a blank tab on the chosen worktree with the + button", async () => {
    const user = userEvent.setup();
    await showPanel();
    await user.click(screen.getByRole("button", { name: "New preview tab" }));
    expect(preview.calls.at(-1)).toEqual({
      name: "open",
      args: ["/src/my-app/.worktrees/fix-login-3f2a", undefined],
    });
    expect(await screen.findByRole("tab", { name: "New tab" })).toBeTruthy();
  });

  it("places the preview at the chosen device size", async () => {
    const user = userEvent.setup();
    await showPanel();
    await waitFor(() => expect(preview.placed).not.toBeNull());
    expect(preview.placed?.device).toBeNull();
    await user.selectOptions(screen.getByRole("combobox", { name: "Device size" }), "Phone");
    expect(preview.placed?.device).toEqual({ width: 390, height: 844 });
    await user.selectOptions(screen.getByRole("combobox", { name: "Device size" }), "Responsive");
    expect(preview.placed?.device).toBeNull();
  });

  it("hides the preview while a menu or a modal dialog is open, and when it goes", async () => {
    await showPanel();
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
