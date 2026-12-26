// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { OpenResult, ShownFolder } from "../src/main/folders";
import { App } from "../src/renderer/App";
import { fakeFolder } from "./fixtures/folder";
import { noRelease } from "./fixtures/release";

let recent: ShownFolder[];
let current: unknown;

const MY_APP: ShownFolder = {
  path: "/home/dev/src/my-app",
  name: "my-app",
  shown: "~/src/my-app",
  working: 0,
  openedAt: null,
};
let folder: ReturnType<typeof fakeFolder>;

beforeEach(() => {
  recent = [];
  current = null;
  folder = { ...fakeFolder(null), recent: async () => recent };
  window.openfleet = {
    folder,
    release: noRelease(),
    service: { status: () => new Promise(() => {}), onStatus: () => () => {} },
    agentd: { current: async () => current, onState: () => () => {}, call: async () => ({}) },
  } as unknown as typeof window.openfleet;
});

afterEach(cleanup);

const openButton = () => screen.findByRole<HTMLButtonElement>("button", { name: "Open folder…" });

describe("the welcome screen", () => {
  it("shows in a window without a folder, with no recent folders on a fresh home", async () => {
    render(<App />);
    expect(await openButton()).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Recent" })).toBeNull();
    expect(document.title).toBe("cuadrilla");
  });

  it("says why a folder can't be opened", async () => {
    folder.pick = async () => ({
      state: "refused",
      error: "agentd is not reachable",
    });
    render(<App />);
    await userEvent.click(await openButton());
    expect((await screen.findByRole("alert")).textContent).toBe("agentd is not reachable");
  });

  it("says nothing when the picker is cancelled, and waits while a folder opens", async () => {
    let answer: (result: OpenResult) => void = () => {};
    folder.pick = () => new Promise((resolve) => (answer = resolve));
    render(<App />);
    await userEvent.click(await openButton());
    expect(screen.getByRole("status").textContent).toContain("Opening…");
    expect((await openButton()).disabled).toBe(true);
    await act(async () => answer({ state: "cancelled" }));
    expect((await openButton()).disabled).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("opens a recent folder, and drops one that is gone", async () => {
    recent = [MY_APP];
    folder.openRecent = vi.fn(async () => {
      recent = [];
      return { state: "refused", error: "my-app is no longer there." } as const;
    });
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: /my-app/ }));
    expect(folder.openRecent).toHaveBeenCalledWith(MY_APP.path);
    expect((await screen.findByRole("alert")).textContent).toContain("no longer there");
    await waitFor(() => expect(screen.queryByRole("button", { name: /my-app/ })).toBeNull());
  });

  it("says of a recent folder where it is, and its chats at work or when it was opened", async () => {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    recent = [
      { ...MY_APP, working: 3 },
      { ...MY_APP, path: "/src/one", name: "one", shown: "/src/one", working: 1 },
      { ...MY_APP, path: "/src/two", name: "two", shown: "/src/two", openedAt: yesterday.getTime() },
    ];
    render(<App />);
    await screen.findByRole("button", { name: /my-app/ });
    const rows = screen.getAllByRole("listitem").map((row) => row.textContent);
    expect(rows).toEqual([
      "my-app~/src/my-app3 chats working",
      "one/src/one1 chat working",
      "two/src/twoyesterday",
    ]);
  });

  it("has the service and the programs found, and the Inbox", async () => {
    current = {
      projects: [],
      decisions: [],
      providers: [
        { name: "claude", label: "Claude Code", models: [], efforts: [] },
        { name: "codex", label: "Codex", models: [], efforts: [], usable: false },
        { name: "opencode", label: "OpenCode", models: [], efforts: [], usable: true },
      ],
    };
    window.openfleet.service.status = async () => ({
      state: "running",
      port: 8790,
      version: "0.1.0",
      owned: true,
      pid: 42,
      error: null,
    });
    render(<App />);
    expect((await screen.findByTestId("programs")).textContent).toBe(
      "Claude Code and OpenCode found",
    );
    expect(screen.getByTestId("service-state").textContent).toBe("Service running");
    expect(screen.getByRole("button", { name: "Inbox" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Overnight/ })).toBeNull();
  });

  it("searches its own commands, without a folder's files", async () => {
    recent = [MY_APP];
    folder.files = vi.fn(folder.files);
    folder.openRecent = vi.fn(async () => ({ state: "cancelled" }) as const);
    render(<App />);
    await screen.findByRole("button", { name: /my-app/ });
    await userEvent.click(screen.getByRole("button", { name: /^Search chats/ }));
    const options = screen.getAllByRole("option").map((option) => option.textContent);
    expect(options).toEqual([
      "Open folder…",
      "Clone repository…",
      "New project",
      "Open my-app~/src/my-app",
    ]);
    expect(folder.files).not.toHaveBeenCalled();
    await userEvent.keyboard("my-app{Enter}");
    expect(folder.openRecent).toHaveBeenCalledWith(MY_APP.path);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("clones a URL, and keeps it beside the reason when that fails", async () => {
    let answer: (result: OpenResult) => void = () => {};
    folder.clone = vi.fn(() => new Promise<OpenResult>((resolve) => (answer = resolve)));
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: "Clone repository…" }));
    const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Clone into…" });
    expect(submit.disabled).toBe(true);
    const url = screen.getByRole<HTMLInputElement>("textbox", { name: "Repository URL" });
    expect(document.activeElement).toBe(url);
    await userEvent.type(url, "https://example.com/my-app.git{Enter}");
    expect(folder.clone).toHaveBeenCalledWith("https://example.com/my-app.git");
    expect(screen.getByRole("status").textContent).toContain("Cloning…");
    await userEvent.keyboard("{Escape}"); // the answer would be lost
    expect(screen.getByRole("dialog")).toBeTruthy();

    await act(async () => answer({ state: "refused", error: "Can't clone my-app: not found" }));
    expect(screen.getByRole("alert").textContent).toBe("Can't clone my-app: not found");
    expect(url.value).toBe("https://example.com/my-app.git");
    await userEvent.click(submit);
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => answer({ state: "opened" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("creates a project, with Git unless you turn it off", async () => {
    folder.create = vi.fn(async () => ({ state: "cancelled" }) as const);
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: "New project" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "my-app");
    const submit = screen.getByRole("button", { name: "Create in…" });
    await userEvent.click(submit);
    expect(folder.create).toHaveBeenLastCalledWith("my-app", true);
    // The picker was cancelled: the dialog is as it was.
    expect(screen.queryByRole("alert")).toBeNull();
    await userEvent.click(screen.getByRole("checkbox", { name: "Use Git" }));
    await userEvent.click(submit);
    expect(folder.create).toHaveBeenLastCalledWith("my-app", false);
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
