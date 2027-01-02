// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppearanceSettings } from "../src/renderer/design/AppearanceSettings";
import {
  type Appearance,
  changeAppearance,
  DEFAULT_APPEARANCE,
  parseAppearance,
  startAppearance,
} from "../src/renderer/design/appearance";

const root = document.documentElement;

let stored: unknown;
let changeElsewhere: (appearance: unknown) => void;
const save = vi.fn(async (_appearance: unknown) => {});
const saved = () => save.mock.lastCall?.[0] as Appearance | undefined;

beforeEach(() => {
  stored = null;
  window.openfleet = {
    appearance: {
      load: async () => stored,
      save,
      onChanged: (listener: typeof changeElsewhere) => {
        changeElsewhere = listener;
        return () => {};
      },
    },
  } as unknown as typeof window.openfleet;
  changeAppearance(DEFAULT_APPEARANCE);
  save.mockClear();
});
afterEach(cleanup);

describe("the saved appearance", () => {
  it("falls back to the default for what is missing or not a choice", () => {
    expect(parseAppearance(null)).toEqual(DEFAULT_APPEARANCE);
    expect(parseAppearance("dark")).toEqual(DEFAULT_APPEARANCE);
    expect(
      parseAppearance({ theme: "dark", accent: "url(x)", density: "huge", textSize: 40, codeFont: "x", motion: "none" }),
    ).toEqual({ ...DEFAULT_APPEARANCE, theme: "dark" });
  });

  it("is on the root element once started, and follows another window", async () => {
    stored = { theme: "dark", density: "roomy", textSize: 15 };
    await startAppearance();
    expect(root.dataset).toMatchObject({ theme: "dark", density: "roomy" });
    expect(root.style.getPropertyValue("--text-size")).toBe("15px");

    act(() => changeElsewhere({ theme: "light" }));
    expect(root.dataset).toMatchObject({ theme: "light", density: "comfortable" });
    // The window that made the change saved it.
    expect(save).not.toHaveBeenCalled();
  });

  it("is the default when it can't be read", async () => {
    window.openfleet.appearance.load = () => Promise.reject(new Error("no such file"));
    await startAppearance();
    expect(root.dataset).toMatchObject({ theme: "system", density: "comfortable" });
  });
});

describe("the Appearance settings", () => {
  const choose = (group: string, name: string) =>
    userEvent.click(within(screen.getByRole("group", { name: group })).getByRole("button", { name }));

  it("changes and keeps the theme, the density and the text size", async () => {
    render(<AppearanceSettings />);
    await choose("Theme", "Dark");
    await choose("Density", "Compact");
    await choose("Text size", "14");
    expect(root.dataset).toMatchObject({ theme: "dark", density: "compact" });
    expect(root.style.getPropertyValue("--text-size")).toBe("14px");
    await userEvent.selectOptions(screen.getByLabelText("Code font"), "Menlo");
    expect(root.dataset.codeFont).toBe("menlo");
    expect(saved()).toEqual({
      theme: "dark",
      accent: DEFAULT_APPEARANCE.accent,
      density: "compact",
      textSize: 14,
      codeFont: "menlo",
      motion: "full",
    });
    const dark = screen.getByRole("button", { name: "Dark" });
    expect(dark.getAttribute("aria-pressed")).toBe("true");
  });

  it("turns movement off, and on again", async () => {
    render(<AppearanceSettings />);
    const less = screen.getByRole("switch", { name: "Reduce motion" });
    expect(less.getAttribute("aria-checked")).toBe("false");
    expect(root.dataset.motion).toBe("full");
    await userEvent.click(less);
    expect(less.getAttribute("aria-checked")).toBe("true");
    expect(root.dataset.motion).toBe("reduced");
    expect(saved()?.motion).toBe("reduced");
    await userEvent.click(less);
    expect(saved()?.motion).toBe("full");
  });

  it("shows Reduce motion on, for the system to turn off, while the system asks for it", () => {
    window.matchMedia = ((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    try {
      render(<AppearanceSettings />);
      const less = screen.getByRole<HTMLButtonElement>("switch", { name: "Reduce motion" });
      expect(less.getAttribute("aria-checked")).toBe("true");
      expect(less.disabled).toBe(true);
      // The user's own choice is as it was.
      expect(save).not.toHaveBeenCalled();
    } finally {
      delete (window as { matchMedia?: unknown }).matchMedia;
    }
  });

  it("offers nine accents, and marks the one chosen", async () => {
    render(<AppearanceSettings />);
    const picker = within(screen.getByRole("group", { name: "Accent colour" }));
    expect(picker.getAllByRole("button")).toHaveLength(9);
    expect(picker.getByRole("button", { name: "Graphite" }).getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(picker.getByRole("button", { name: "Violet" }));
    expect(picker.getByRole("button", { name: "Violet" }).getAttribute("aria-pressed")).toBe("true");
    expect(root.style.getPropertyValue("--accent-light")).toBe("#7c3aed");
    expect(saved()?.accent).toBe("#7c3aed");
  });

  it("takes any hue from the slider", () => {
    render(<AppearanceSettings />);
    fireEvent.change(screen.getByRole("slider", { name: "Any hue" }), { target: { value: "120" } });
    expect(saved()?.accent).toBe("#20df20");
    expect(screen.getByLabelText<HTMLInputElement>("Hex colour").value).toBe("#20DF20");
  });

  it("takes a hex colour once it is complete, and drops one that isn't", async () => {
    render(<AppearanceSettings />);
    const hex = screen.getByLabelText<HTMLInputElement>("Hex colour");
    await userEvent.clear(hex);
    await userEvent.type(hex, "#0d94");
    expect(save).not.toHaveBeenCalled();
    expect(hex.getAttribute("aria-invalid")).toBe("true");
    await userEvent.type(hex, "88");
    expect(saved()?.accent).toBe("#0d9488");
    await userEvent.clear(hex);
    await userEvent.type(hex, "nope");
    await userEvent.tab();
    expect(hex.value).toBe("#0D9488");
  });
});
