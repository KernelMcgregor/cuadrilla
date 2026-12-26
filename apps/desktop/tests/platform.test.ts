// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { markWindow } from "../src/renderer/layout/platform";
import { fakeFolder } from "./fixtures/folder";

const root = document.documentElement;
let push: (full: boolean) => void;
let full: Promise<boolean>;

beforeEach(() => {
  full = Promise.resolve(false);
  window.openfleet = {
    folder: {
      ...fakeFolder(),
      isFullScreen: () => full,
      onFullScreen: (callback: typeof push) => {
        push = callback;
        return () => {};
      },
    },
  } as unknown as typeof window.openfleet;
});

afterEach(() => {
  vi.restoreAllMocks();
  delete root.dataset.platform;
  root.removeAttribute("data-full-screen");
});

const onMac = () => vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");

describe("the window's marks", () => {
  it("leave room for macOS's buttons, but not in full screen", async () => {
    onMac();
    markWindow();
    await full;
    expect(root.dataset.platform).toBe("mac");
    expect(root.hasAttribute("data-full-screen")).toBe(false);
    push(true);
    expect(root.hasAttribute("data-full-screen")).toBe(true);
    push(false);
    expect(root.hasAttribute("data-full-screen")).toBe(false);
  });

  it("are right for a page loaded in full screen, and keep a newer change", async () => {
    onMac();
    full = Promise.resolve(true);
    markWindow();
    await vi.waitFor(() => expect(root.hasAttribute("data-full-screen")).toBe(true));
    markWindow();
    push(false);
    await full;
    await Promise.resolve();
    expect(root.hasAttribute("data-full-screen")).toBe(false);
  });

  it("are none elsewhere", () => {
    markWindow();
    expect(root.dataset.platform).toBeUndefined();
  });
});
