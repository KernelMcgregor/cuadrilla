// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Folder, OpenResult } from "../src/main/folders";
import { App } from "../src/renderer/App";
import { fakeFolder } from "./fixtures/folder";
import { noRelease } from "./fixtures/release";

let recent: Folder[];
let folder: ReturnType<typeof fakeFolder>;

beforeEach(() => {
  recent = [];
  folder = { ...fakeFolder(null), recent: async () => recent };
  window.openfleet = {
    folder,
    release: noRelease(),
    service: { status: () => new Promise(() => {}), onStatus: () => () => {} },
  } as unknown as typeof window.openfleet;
});

afterEach(cleanup);

const openButton = () => screen.findByRole<HTMLButtonElement>("button", { name: "Open Folder…" });

describe("the welcome screen", () => {
  it("shows in a window without a folder, with no recent folders on a fresh home", async () => {
    render(<App />);
    expect(await openButton()).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Recent folders" })).toBeNull();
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
    recent = [{ path: "/src/my-app", name: "my-app" }];
    folder.openRecent = vi.fn(async () => {
      recent = [];
      return { state: "refused", error: "my-app is no longer there." } as const;
    });
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: /my-app/ }));
    expect(folder.openRecent).toHaveBeenCalledWith("/src/my-app");
    expect((await screen.findByRole("alert")).textContent).toContain("no longer there");
    await waitFor(() => expect(screen.queryByRole("button", { name: /my-app/ })).toBeNull());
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
