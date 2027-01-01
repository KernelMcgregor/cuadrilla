// @vitest-environment jsdom
// The app's motion (design/motion.ts): when things may move, a list whose rows come and go, a
// count that rolls, the tabs' underline, a live dot and the new lines of a diff. jsdom draws nothing, so the tests say where each row and tab is.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { changeAppearance, DEFAULT_APPEARANCE, lessMotion } from "../src/renderer/design/appearance";
import { Dot } from "../src/renderer/design/Badge";
import { Count } from "../src/renderer/design/Counts";
import { DiffTable } from "../src/renderer/design/DiffTable";
import { Rows } from "../src/renderer/design/List";
import { inMs, newTexts, slideAway } from "../src/renderer/design/motion";
import { Tab, Tabs } from "../src/renderer/design/Tabs";
import { tokens } from "./fixtures/tokens";

const ROW = 30;
const TAB = 80;

/** What was animated: the row's or tab's text, and from what. */
let animated: { text: string; from: Keyframe; to: Keyframe; options: KeyframeAnimationOptions }[];
/** Ends what was animated, as the browser does when its time is over. */
let finish: (() => void)[];
const moves = () => animated.filter(({ from }) => from.translate !== undefined);
const fades = () => animated.filter(({ from }) => from.opacity !== undefined);
const fadesOut = () => animated.filter(({ to }) => to.opacity === 0);
/** What only shows that something goes. */
const pictures = (container: HTMLElement) => [...container.querySelectorAll('[aria-hidden="true"]')];
async function finishAll() {
  for (const done of finish) done();
  await Promise.resolve();
  await Promise.resolve();
}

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
  finish = [];
  for (const [name, value] of Object.entries(tokens.light)) {
    if (/^--(motion|ease)-/.test(name)) document.documentElement.style.setProperty(name, value);
  }
  HTMLElement.prototype.animate = function (this: HTMLElement, frames, options) {
    const [from, to] = frames as Keyframe[];
    animated.push({ text: this.textContent!, from, to, options: options as KeyframeAnimationOptions });
    return { finished: new Promise<void>((resolve) => finish.push(resolve)) } as unknown as Animation;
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
  document.documentElement.removeAttribute("style");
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

  it("close the gap of one that is removed once its picture has faded out", async () => {
    const { container, rerender } = render(list(["a", "b", "c"]));
    rerender(list(["b", "c"]));
    expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual(["b", "c"]);
    expect(fadesOut()).toMatchObject([{ text: "a", options: { duration: 160 } }]);
    for (const { options } of moves()) {
      expect(options).toMatchObject({ duration: 160, delay: 160, fill: "backwards" });
    }
    expect(pictures(container)[0]).toMatchObject({ inert: true, tagName: "UL" });
    await finishAll();
    expect(pictures(container)).toEqual([]);
    expect(moves().map(({ text, from }) => [text, from.translate])).toEqual([
      ["b", `0px ${ROW}px`],
      ["c", `0px ${ROW}px`],
    ]);
  });

  it("only fade in when none of the rows before is left: it is another list", () => {
    const { rerender } = render(list(["a", "b"]));
    rerender(list(["c"]));
    expect(animated).toMatchObject([{ text: "c", from: { opacity: 0 } }]);
  });

  it("only fade with less motion", () => {
    changeAppearance({ motion: "reduced" });
    const { rerender } = render(list(["a", "b"]));
    rerender(list(["b", "new"]));
    expect(fades().map(({ text }) => text)).toEqual(["new"]);
    expect(fades()[0].options.delay).toBeUndefined();
    expect(fadesOut().map(({ text }) => text)).toEqual(["a"]);
    expect(moves()).toEqual([]);
  });

  it("stay under the pointer while a menu of theirs is open", () => {
    const { rerender } = render(list(["a", "b"], "b"));
    rerender(list(["b"], "b"));
    expect(animated).toEqual([]);
  });
});

describe("a count", () => {
  it("rolls to its new value, up when it grew and down when it shrank", async () => {
    const { container, rerender } = render(<Count value={4} />);
    expect(animated).toEqual([]);
    rerender(<Count value={5} />);
    const [up, down] = ["0 calc(-1 * 1em)", "0 1em"];
    expect(animated).toMatchObject([
      { text: "5", from: { translate: down, opacity: 0 }, options: { duration: 200 } },
      { text: "4", to: { translate: up, opacity: 0 }, options: { duration: 200 } },
    ]);
    rerender(<Count value={3} />);
    expect(animated.slice(2)).toMatchObject([
      { text: "3", from: { translate: up } },
      { text: "5", to: { translate: down } },
    ]);
    expect(pictures(container)).toHaveLength(1);
    await finishAll();
    expect(container.textContent).toBe("3");
  });

  it("adds no text to the page when it is drawn", () => {
    const { container, rerender } = render(<Count value={4} drawn />);
    rerender(<Count value={5} drawn />);
    const drawn = [...container.querySelectorAll<HTMLElement>("[data-count]")];
    expect(drawn.map((each) => each.dataset.count)).toEqual(["5", "4"]);
    expect(container.textContent).toBe("");
  });

  it("stays still while it shows the same", () => {
    const { container, rerender } = render(<Count value={100} most={99} />);
    rerender(<Count value={101} most={99} />);
    expect(container.textContent).toBe("99+");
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
    const { container } = render(<section>Details</section>);
    slideAway(container.querySelector("section")!);
    const picture = container.querySelector("section:nth-of-type(2)")!;
    expect(picture.getAttribute("aria-hidden")).toBe("true");
    expect((picture as HTMLElement).inert).toBe(true);
    expect(animated).toMatchObject([
      { text: "Details", from: { opacity: 0 }, options: { direction: "reverse" } },
    ]);
    await finishAll();
    expect(container.querySelectorAll("section")).toHaveLength(1);
  });
});

describe("a live dot", () => {
  it("is marked to pulse only where it is an agent's, a chat's or a run's", () => {
    const { container } = render(
      <>
        <Dot pulses tone="working" />
        <Dot tone="working" />
      </>,
    );
    const dots = [...container.querySelectorAll(".ui-dot")];
    expect(dots.map((dot) => dot.hasAttribute("data-pulses"))).toEqual([true, false]);
  });

  it("dips with the others, whenever it came, and leaves its colour's fade alone", () => {
    class Pulse {
      startTime = 1234;
    }
    vi.stubGlobal("CSSAnimation", Pulse);
    const [pulse, fade] = [new Pulse(), { startTime: 1234 }];
    const { container } = render(<Dot pulses tone="working" />);
    const dot = container.firstElementChild!;
    dot.getAnimations = () => [pulse, fade] as unknown as Animation[];
    // jsdom has no AnimationEvent, so React listens for the event's older name.
    fireEvent(dot, new Event("webkitAnimationStart", { bubbles: true }));
    vi.unstubAllGlobals();
    expect([pulse.startTime, fade.startTime]).toEqual([0, 1234]);
  });
});

describe("a diff's new lines", () => {
  const added = (...texts: string[]) => texts.map((text) => ({ kind: "add" as const, text }));
  const table = (texts: string[], props: { grows?: boolean; split?: boolean } = { grows: true }) => (
    <DiffTable lines={[{ kind: "del", text: "old" }, ...added(...texts)]} {...props} />
  );
  /** The text of each cell that fades in; a line has three. */
  const faded = () => animated.filter(({ from }) => from.color === "transparent").map(({ text }) => text);

  it("are those put in between, also among equal ones", () => {
    expect(newTexts(["a", "}"], ["a", "}", "b", "}"])).toEqual([2, 3]);
    expect(newTexts(["a", "c"], ["a", "b", "c"])).toEqual([1]);
    expect(newTexts(["a", "b", "c"], ["b", "x", "a"])).toEqual([1]);
    expect(newTexts(["a", "b"], ["a"])).toEqual([]);
    expect(newTexts([], ["a"])).toEqual([0]);
  });

  it.each([false, true])("fade in from their tint while the diff shows (split: %s)", (split) => {
    const props = { grows: true, split };
    const { rerender } = render(table(["a", "c"], props));
    rerender(table(["a", "c"], props));
    expect(animated).toEqual([]);
    rerender(table(["a", "b", "c"], props));
    expect(faded()).toEqual(["", "+", "b"]);
    expect(animated[0].options.duration).toBe(320);
    // Only their text: nothing moves, and the tint is there at once.
    expect(animated.every(({ from }) => Object.keys(from).join() === "color")).toBe(true);
  });

  it("show at once in a diff that nobody is writing", () => {
    const { rerender } = render(table(["a"], {}));
    rerender(table(["a", "b"], {}));
    expect(animated).toEqual([]);
  });

  it("fade no more than a hundred", () => {
    const { rerender } = render(table([]));
    rerender(table(Array.from({ length: 150 }, (_, n) => `line ${n}`)));
    expect(faded()).toHaveLength(300);
  });
});
