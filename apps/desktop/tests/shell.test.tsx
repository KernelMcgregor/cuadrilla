// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServiceStatus } from "../src/main/service";
import { App } from "../src/renderer/App";
import { DEFAULT_LAYOUT, movePanel, resize, type Layout } from "../src/renderer/layout/model";
import { noGit } from "./fixtures/git";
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

beforeEach(() => {
  stored = null;
  saved = [];
  window.openfleet = {
    service: {
      status: async () => RUNNING,
      onStatus: () => () => {},
    },
    layout: {
      load: vi.fn(async () => stored),
      save: vi.fn(async (repo: string, layout: unknown) => {
        saved.push({ repo, layout: layout as Layout });
      }),
    },
    agentd: {
      watchEvents: () => () => {},
      call: vi.fn(async () => ({})),
      current: async () => null,
      onState: () => () => {},
    },
    terminal: fakeTerminal().api,
    git: noGit(),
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
    expect(window.openfleet.layout.load).toHaveBeenCalledWith("default");
    expect(area("Left").getByRole("region", { name: "Tasks" })).toBeTruthy();
    expect(area("Left").getByRole("region", { name: "Issues" })).toBeTruthy();
    const tabs = area("Centre")
      .getAllByRole("tab")
      .map((tab) => tab.textContent);
    expect(tabs).toEqual(["Session", "Terminal", "Preview", "Graph", "Pull request", "Skills", "Workflows"]);
    for (const name of ["Message bus", "Token ledger", "Questions", "Memory"]) {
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
    expect(saved.at(-1)?.repo).toBe("default");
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
    expect(area("Centre").getAllByRole("tab")[3].textContent).toBe("Graph");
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
});
