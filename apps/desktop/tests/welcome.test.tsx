// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Folder, OpenResult } from "../src/main/folders";
import { App } from "../src/renderer/App";
import { fakeFolder } from "./fixtures/folder";
import { noRelease } from "./fixtures/release";

const NOT_A_REPO: OpenResult = {
  state: "refused",
  error: "notes is not in a git repository.",
  canInit: true,
};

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

  it("says why a folder can't be opened, and offers git init", async () => {
    folder.pick = async () => NOT_A_REPO;
    folder.init = vi.fn(async () => ({ state: "opened" }) as const);
    render(<App />);
    const user = userEvent.setup();
    await user.click(await openButton());
    expect((await screen.findByRole("alert")).textContent).toContain(NOT_A_REPO.error);
    await user.click(screen.getByRole("button", { name: "Run git init" }));
    expect(folder.init).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("shows an error git init can't help with, without offering it", async () => {
    folder.pick = async () => ({
      state: "refused",
      error: "agentd is not reachable",
      canInit: false,
    });
    render(<App />);
    await userEvent.click(await openButton());
    expect((await screen.findByRole("alert")).textContent).toBe("agentd is not reachable");
    expect(screen.queryByRole("button", { name: "Run git init" })).toBeNull();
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
      return { state: "refused", error: "my-app is no longer there.", canInit: false } as const;
    });
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: /my-app/ }));
    expect(folder.openRecent).toHaveBeenCalledWith("/src/my-app");
    expect((await screen.findByRole("alert")).textContent).toContain("no longer there");
    await waitFor(() => expect(screen.queryByRole("button", { name: /my-app/ })).toBeNull());
  });
});
