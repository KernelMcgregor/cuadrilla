// The motion that CSS can't do alone (motion.css has the rest): a list whose rows come and go, and
// whatever slides or rolls from what it was. The page has already changed when any of it plays, so nothing
// waits on it. Its durations and easings are the tokens' (tokens.css).

import { useLayoutEffect, useRef, type RefObject } from "react";

import type { DiffLine } from "../../main/diff";
import { lessMotion } from "./appearance";

/** A CSS time in milliseconds: the build may write a token's `200ms` as `.2s`. */
export const inMs = (time: string): number =>
  (parseFloat(time) || 0) * (/\ds\s*$/.test(time) ? 1000 : 1);

type Speed = "quick" | "base" | "slow";

function timing(speed: Speed, easing: "out" | "in-out"): KeyframeAnimationOptions {
  const tokens = getComputedStyle(document.documentElement);
  return {
    duration: inMs(tokens.getPropertyValue(`--motion-${speed}`)),
    easing: tokens.getPropertyValue(`--ease-${easing}`).trim() || "ease",
  };
}

/** Plays from `from` to how the element is. jsdom has no Web Animations. */
function play(element: Element, from: Keyframe, options: KeyframeAnimationOptions) {
  if (typeof element.animate === "function") element.animate([from, {}], options);
}

/** A picture of an element that goes, with what it holds or only its box: it takes no input, and
 *  nothing reads it. */
function pictureOf(element: HTMLElement, style: Partial<CSSStyleDeclaration>, deep = true) {
  const picture = element.cloneNode(deep) as HTMLElement;
  picture.inert = true;
  picture.setAttribute("aria-hidden", "true");
  Object.assign(picture.style, { position: "absolute", animation: "none", ...style });
  return picture;
}

/** Plays a picture's last motion, then takes it away. */
function leave(
  picture: HTMLElement,
  frames: Keyframe[],
  options: KeyframeAnimationOptions,
) {
  const gone = () => picture.remove();
  picture.animate(frames, { ...options, fill: "forwards" }).finished.then(gone, gone);
}

/** Slides an element from where it was, `x` and `y` pixels away, unless less motion is asked for. */
export function slideFrom(element: Element, x: number, y: number, speed: Speed = "base") {
  if (lessMotion()) return;
  play(element, { translate: `${x}px ${y}px` }, timing(speed, "in-out"));
}

/** Slides a details pane out as it came in (`.details-pane`), just before it closes. What moves is a
 *  picture of it, over what shows next, so the pane itself is gone at once. */
export function slideAway(pane: HTMLElement) {
  if (typeof pane.animate !== "function" || pane.parentElement === null) return;
  const tokens = getComputedStyle(document.documentElement);
  const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = pane;
  const picture = pictureOf(pane, {
    ...{ left: `${offsetLeft}px`, top: `${offsetTop}px` },
    ...{ width: `${offsetWidth}px`, height: `${offsetHeight}px` },
  });
  pane.parentElement.append(picture);
  // A copy starts at its top.
  const copies = picture.querySelectorAll("[data-scrolls]");
  pane.querySelectorAll("[data-scrolls]").forEach((each, n) => {
    copies[n].scrollTop = each.scrollTop;
  });
  const from = { translate: tokens.getPropertyValue("--motion-slide").trim() || "0px", opacity: 0 };
  leave(picture, [from, {}], { ...timing("quick", "out"), direction: "reverse" });
}

interface Place {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** More rows than this change without motion: nobody follows them, and each would cost. */
const MOST = 100;

/** Fades out the rows a list no longer has, where they were. Their pictures are in one of the list,
 *  for its styles, beside it: React has the list's own children. */
function fadeAway(list: HTMLElement, rows: [HTMLElement, Place][]) {
  if (typeof list.animate !== "function" || list.parentElement === null) return;
  const box = {
    ...{ left: "0", top: "0", width: `${list.offsetWidth}px`, margin: "0" },
    ...{ background: "none", borderColor: "transparent" },
    // One that scrolls cuts off the rows out of its view.
    ...(getComputedStyle(list).overflowY === "auto"
      ? { overflow: "clip", height: `${list.offsetHeight}px`, boxSizing: "border-box" }
      : { overflow: "visible", boxSizing: "border-box" }),
  };
  const holder = pictureOf(list, box, false);
  holder.append(
    ...rows.map(([row, { left, top, width, height }]) =>
      pictureOf(row, {
        ...{ left: `${left - list.scrollLeft}px`, top: `${top - list.scrollTop}px` },
        ...{ width: `${width}px`, height: `${height}px`, margin: "0", boxSizing: "border-box" },
      }),
    ),
  );
  list.parentElement.append(holder);
  // Over the list, however what holds them has scrolled.
  const [is, at] = [list.getBoundingClientRect(), holder.getBoundingClientRect()];
  holder.style.left = `${is.left - at.left}px`;
  holder.style.top = `${is.top - at.top}px`;
  leave(holder, [{}, { opacity: 0 }], timing("quick", "in-out"));
}

/** Moves a list's rows, its element's children, when some come or go: a new one fades in as the
 *  others make room, and one that is gone fades out, then the others close its gap. The first rows
 *  it has don't: they come with their view. Nor do the same rows in another order. */
export function useListMotion<E extends HTMLElement>() {
  const ref = useRef<E>(null);
  const before = useRef<ReadonlyMap<HTMLElement, Place> | null>(null);
  useLayoutEffect(() => {
    const list = ref.current;
    if (list === null) return;
    const was = before.current;
    const rows = [...list.children] as HTMLElement[];
    // In a hidden view the rows have no places.
    if (list.offsetHeight === 0 || rows.length > MOST) {
      before.current = null;
      return;
    }
    // Their places in the list, which neither a scroll nor what is above the list changes.
    const now = new Map(
      rows.map((row) => {
        const inList = row.offsetParent !== null && row.offsetParent === list;
        const left = row.offsetLeft - (inList ? 0 : list.offsetLeft);
        const top = row.offsetTop - (inList ? 0 : list.offsetTop);
        return [row, { left, top, width: row.offsetWidth, height: row.offsetHeight }];
      }),
    );
    before.current = now;
    if (was === null || (was.size === now.size && rows.every((row) => was.has(row)))) return;
    // A row that moves would take its open menu from under the pointer.
    if (list.querySelector('[role="menu"]') !== null) return;
    const gone = [...was].filter(([row]) => !now.has(row));
    // With none of its rows left it is another list, such as another filter's.
    const closes = gone.length > 0 && gone.length < was.size;
    if (closes) fadeAway(list, gone);
    const less = lessMotion();
    const close = timing("quick", "in-out");
    // The others hold their old places until what is gone has faded.
    const held: KeyframeAnimationOptions =
      closes && !less ? { delay: close.duration as number, fill: "backwards" } : {};
    for (const [row, { left, top }] of now) {
      const from = was.get(row);
      if (from === undefined) play(row, { opacity: 0 }, { ...timing("base", "out"), ...held });
      else if (!less && (from.left !== left || from.top !== top)) {
        const translate = `${from.left - left}px ${from.top - top}px`;
        play(row, { translate }, { ...(closes ? close : timing("base", "out")), ...held });
      }
    }
  });
  return ref;
}

/** Slides the underline of a bar's selected tab from the tab selected before. The bar is the
 *  element that holds the tabs; the underline is the tab's `::after`. */
export function useUnderlineMotion(bar: { readonly current: HTMLElement | null }) {
  const before = useRef<{ tab: Element; left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const tab = bar.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    const was = before.current;
    before.current = tab ? { tab, left: tab.offsetLeft, width: tab.offsetWidth } : null;
    if (!tab || was === null || was.tab === tab || lessMotion()) return;
    play(
      tab,
      { translate: `${was.left - tab.offsetLeft}px`, width: `${was.width}px` },
      { ...timing("base", "out"), pseudoElement: "::after" },
    );
  });
}

/** Rolls a count to its new value, up when it grew: the old number leaves as the new one comes. The
 *  element holds one child, which holds the number. */
export function useCountMotion<E extends HTMLElement>(value: number, shown: string) {
  const ref = useRef<E>(null);
  const before = useRef({ value, shown });
  useLayoutEffect(() => {
    const was = before.current;
    before.current = { value, shown };
    const count = ref.current;
    const number = count?.firstElementChild as HTMLElement | null | undefined;
    if (!count || !number || was.shown === shown || typeof number.animate !== "function") return;
    // One that still rolls gives way.
    while (count.children.length > 1) count.lastElementChild!.remove();
    const picture = pictureOf(number, { left: "0", top: "0" });
    if (number.dataset.count === undefined) picture.textContent = was.shown;
    else picture.dataset.count = was.shown;
    count.append(picture);
    const roll = getComputedStyle(count).getPropertyValue("--motion-roll").trim() || "0px";
    const [below, above] = [`0 ${roll}`, `0 calc(-1 * ${roll})`];
    const grew = value > was.value;
    const options = timing("base", "out");
    play(number, { translate: grew ? below : above, opacity: 0 }, options);
    leave(picture, [{}, { translate: grew ? above : below, opacity: 0 }], options);
  }, [value, shown]);
  return ref;
}

/** Fades in the text of a diff's added lines from their green tint. Of very many the first do: more
 *  than that are hardly in view. */
function fadeLines(lines: readonly (readonly Element[])[]) {
  const options = timing("slow", "out");
  for (const cell of lines.slice(0, MOST).flat()) play(cell, { color: "transparent" }, options);
}

/** Which of the texts `now` were not in `was`. What both start and end with stays, so of equal
 *  lines, such as braces, it is the one put in between that is new. */
export function newTexts(was: readonly string[], now: readonly string[]): number[] {
  const most = Math.min(was.length, now.length);
  let start = 0;
  while (start < most && was[start] === now[start]) start++;
  let end = 0;
  while (end < most - start && was.at(-1 - end) === now.at(-1 - end)) end++;
  const left = new Map<string, number>();
  for (const text of was.slice(start, was.length - end)) left.set(text, (left.get(text) ?? 0) + 1);
  return now.slice(start, now.length - end).flatMap((text, n) => {
    const same = left.get(text) ?? 0;
    left.set(text, same - 1);
    return same > 0 ? [] : [start + n];
  });
}

/** Fades in the lines added to a diff's table (DiffTable.tsx) while it shows; those it first has
 *  don't. `lines` is null for one that doesn't grow. */
export function useNewLines<E extends HTMLElement>(lines: readonly DiffLine[] | null) {
  const ref = useRef<E>(null);
  const before = useRef<readonly string[] | null>(null);
  useLayoutEffect(() => {
    const was = before.current;
    const now = lines && lines.filter(({ kind }) => kind === "add").map(({ text }) => text);
    before.current = now;
    if (was === null || now === null || ref.current === null) return;
    const fresh = newTexts(was, now);
    if (fresh.length === 0) return;
    // A line is a row, or in the split view three cells of one.
    const cells = [...ref.current.querySelectorAll('tr[data-kind="add"] > td, td[data-kind="add"]')];
    fadeLines(fresh.map((n) => cells.slice(3 * n, 3 * n + 3)));
  }, [lines]);
  return ref;
}

/** Fades in the added lines of the edits that come while a conversation shows, in every card of
 *  theirs in `root` that is unfolded. Those of its first read, or of an earlier page, don't.
 *  `entries` is null until they are read; `settled`: whether an entry is an edit that is done. */
export function useNewEdits<T extends { readonly id: number }>(
  root: RefObject<HTMLElement | null>,
  entries: readonly T[] | null,
  settled: (entry: T) => boolean,
) {
  // Every edit seen so far: a read that answers late may take one out and the next bring it back.
  const seen = useRef<{ first: number; edits: Set<number> } | null>(null);
  useLayoutEffect(() => {
    if (entries === null) return;
    const [was, first] = [seen.current, entries[0]?.id ?? 0];
    const edits = entries.filter(settled).map(({ id }) => id);
    if (was === null) {
      seen.current = { first, edits: new Set(edits) };
      return;
    }
    for (const id of edits) {
      if (was.edits.has(id)) continue;
      was.edits.add(id);
      if (id < was.first) continue;
      const lines = root.current?.querySelectorAll(`[data-entry="${id}"] [data-line="add"]`) ?? [];
      fadeLines([...lines].map((line) => [...line.children]));
    }
    was.first = Math.min(was.first, first);
  }, [root, entries, settled]);
}
