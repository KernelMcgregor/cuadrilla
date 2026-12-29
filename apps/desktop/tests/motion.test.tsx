// @vitest-environment jsdom
// The app's motion (design/motion.ts): when things may move, a list whose rows come and go, and
// the tabs' underline. jsdom draws nothing, so the tests say where each row and tab is.

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { changeAppearance, DEFAULT_APPEARANCE, lessMotion } from "../src/renderer/design/appearance";
import { Rows } from "../src/renderer/design/List";
import { inMs, slideAway } from "../src/renderer/design/motion";
import { Tab, Tabs } from "../src/renderer/design/Tabs";

const ROW = 30;
const TAB = 80;

/** What was animated: the row's or tab's text, and from what. */
let animated: { text: string; from: Keyframe; options: KeyframeAnimationOptions }[];
const moves = () => animated.filter(({ from }) => from.translate !== undefined);
const fades = () => animated.filter(({ from }) => from.opacity !== undefined);

const PLACES = ["offsetTop", "offsetLeft", "offsetWidth", "offsetHeight"] as const;
const own = new Map(
  PLACES.map((name) => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)!]),
);
const at = (element: Element) => [...(element.parentElement?.children ?? [])].indexOf(element);

/** The system asks for less motion. */
function systemAsks() {
  window.matchMedia = ((query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)",
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  window.openfleet = {
    appearance: { save: async () => {} },
  } as unknown as typeof window.openfleet;
  changeAppearance(DEFAULT_APPEARANCE);
  animated = [];
  HTMLElement.prototype.animate = function (this: HTMLElement, frames, options) {
    const from = (frames as Keyframe[])[0];
    animated.push({ text: this.textContent!, from, options: options as KeyframeAnimationOptions });
    return {} as Animation;
  };
  const place = (name: (typeof PLACES)[number], get: (this: HTMLElement) => number) =>
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get });
  place("offsetTop", function () {
    return this.tagName === "LI" ? at(this) * ROW : 0;
  });
  place("offsetLeft", function () {
    return this.role === "tab" ? at(this) * TAB : 0;
  });
  place("offsetWidth", () => TAB);
  place("offsetHeight", () => ROW);
});

afterEach(() => {
  cleanup();
  delete (HTMLElement.prototype as { animate?: unknown }).animate;
  delete (window as { matchMedia?: unknown }).matchMedia;
  for (const [name, property] of own) Object.defineProperty(HTMLElement.prototype, name, property);
});

describe("less motion", () => {
  it("is what the switch or the system asks for", () => {
    expect(lessMotion()).toBe(false);
    changeAppearance({ motion: "reduced" });
    expect(lessMotion()).toBe(true);
    changeAppearance({ motion: "full" });
    expect(lessMotion()).toBe(false);
    systemAsks();
    expect(lessMotion()).toBe(true);
  });
});

describe("a token's duration", () => {
  it("is read in milliseconds, however the build wrote it", () => {
    expect(inMs("200ms")).toBe(200);
    expect(inMs(" .2s")).toBe(200);
    expect(inMs("0s")).toBe(0);
    expect(inMs("")).toBe(0);
  });
});

describe("a list's rows", () => {
  const list = (names: string[], extra?: string) => (
    <Rows>
      {names.map((name) => (
        <li key={name}>
          {name}
          {name === extra && <div role="menu" />}
        </li>
      ))}
    </Rows>
  );

  it("stay still when the list first shows, and while its rows are the same", () => {
    const { rerender } = render(list(["a", "b"]));
    rerender(list(["a", "b"]));
    expect(animated).toEqual([]);
  });

  it("fade in when they are new, and the others make room", () => {
    const { rerender } = render(list(["a", "b"]));
    rerender(list(["new", "a", "b"]));
    expect(fades().map(({ text }) => text)).toEqual(["new"]);
    expect(moves().map(({ text, from }) => [text, from.translate])).toEqual([
      ["a", `0px ${-ROW}px`],
      ["b", `0px ${-ROW}px`],
    ]);
  });

  it("close the gap of one that is removed, which is gone at once", () => {
    const { rerender } = render(list(["a", "b", "c"]));
    rerender(list(["b", "c"]));
    expect(screen.queryByText("a")).toBeNull();
    expect(moves().map(({ text, from }) => [text, from.translate])).toEqual([
      ["b", `0px ${ROW}px`],
      ["c", `0px ${ROW}px`],
    ]);
  });

  it("only fade with less motion", () => {
    changeAppearance({ motion: "reduced" });
    const { rerender } = render(list(["a", "b"]));
    rerender(list(["b", "new"]));
    expect(fades().map(({ text }) => text)).toEqual(["new"]);
    expect(moves()).toEqual([]);
  });

  it("stay under the pointer while a menu of theirs is open", () => {
    const { rerender } = render(list(["a", "b"], "b"));
    rerender(list(["b"], "b"));
    expect(animated).toEqual([]);
  });
});

describe("the tabs' underline", () => {
  const tabs = (selected: string) => (
    <Tabs label="Tabs">
      {["One", "Two", "Three"].map((name) => (
        <Tab key={name} selected={name === selected}>
          {name}
        </Tab>
      ))}
    </Tabs>
  );

  it("slides from the tab selected before", () => {
    const { rerender } = render(tabs("One"));
    expect(animated).toEqual([]);
    rerender(tabs("Three"));
    expect(moves()).toHaveLength(1);
    expect(moves()[0]).toMatchObject({
      text: "Three",
      from: { translate: `${-2 * TAB}px`, width: `${TAB}px` },
      options: { pseudoElement: "::after" },
    });
    rerender(tabs("Three"));
    expect(moves()).toHaveLength(1);
  });

  it("is at the new tab at once with less motion", () => {
    systemAsks();
    const { rerender } = render(tabs("One"));
    rerender(tabs("Two"));
    expect(animated).toEqual([]);
  });
});

describe("a details pane that closes", () => {
  it("leaves a picture of itself, which takes no input and goes when it has slid out", async () => {
    let done = () => {};
    HTMLElement.prototype.animate = function (this: HTMLElement, frames, options) {
      animated.push({
        text: this.textContent!,
        from: (frames as Keyframe[])[0],
        options: options as KeyframeAnimationOptions,
      });
      return { finished: new Promise<void>((resolve) => (done = resolve)) } as unknown as Animation;
    };
    const { container } = render(<section>Details</section>);
    slideAway(container.querySelector("section")!);
    const picture = container.querySelector("section:nth-of-type(2)")!;
    expect(picture.getAttribute("aria-hidden")).toBe("true");
    expect((picture as HTMLElement).inert).toBe(true);
    expect(animated).toMatchObject([
      { text: "Details", from: { opacity: 0 }, options: { direction: "reverse" } },
    ]);
    done();
    await Promise.resolve();
    await Promise.resolve();
    expect(container.querySelectorAll("section")).toHaveLength(1);
  });
});
