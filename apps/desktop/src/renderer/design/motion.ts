// The motion that CSS can't do alone (motion.css has the rest): a list whose rows come and go, and
// whatever slides from where it was. The page has already changed when any of it plays, so nothing
// waits on it. Its durations and easings are the tokens' (tokens.css).

import { useLayoutEffect, useRef } from "react";

import { lessMotion } from "./appearance";

/** A CSS time in milliseconds: the build may write a token's `200ms` as `.2s`. */
export const inMs = (time: string): number =>
  (parseFloat(time) || 0) * (/\ds\s*$/.test(time) ? 1000 : 1);

type Speed = "fast" | "base" | "slow";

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
  const picture = pane.cloneNode(true) as HTMLElement;
  picture.inert = true;
  picture.setAttribute("aria-hidden", "true");
  const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = pane;
  Object.assign(picture.style, {
    ...{ position: "absolute", animation: "none" },
    ...{ left: `${offsetLeft}px`, top: `${offsetTop}px` },
    ...{ width: `${offsetWidth}px`, height: `${offsetHeight}px` },
  });
  pane.parentElement.append(picture);
  // A copy starts at its top.
  const copies = picture.querySelectorAll("[data-scrolls]");
  pane.querySelectorAll("[data-scrolls]").forEach((each, n) => {
    copies[n].scrollTop = each.scrollTop;
  });
  const gone = () => picture.remove();
  picture
    .animate([{ translate: tokens.getPropertyValue("--motion-slide").trim() || "0px", opacity: 0 }, {}], {
      duration: inMs(tokens.getPropertyValue("--motion-close")),
      easing: tokens.getPropertyValue("--ease-out").trim() || "ease",
      direction: "reverse",
      fill: "forwards",
    })
    .finished.then(gone, gone);
}

interface Place {
  left: number;
  top: number;
}

/** More rows than this change without motion: nobody follows them, and each would cost. */
const MOST = 100;

/** Moves a list's rows, its element's children, when some come or go: a new one fades in, and the
 *  others slide to their places, which closes the gap of one that is gone. The first rows it has
 *  don't: they come with their view. Nor do the same rows in another order. */
export function useListMotion<E extends HTMLElement>() {
  const ref = useRef<E>(null);
  const before = useRef<ReadonlyMap<Element, Place> | null>(null);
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
        return [row, { left, top }];
      }),
    );
    before.current = now;
    if (was === null || (was.size === now.size && rows.every((row) => was.has(row)))) return;
    // A row that moves would take its open menu from under the pointer.
    if (list.querySelector('[role="menu"]') !== null) return;
    for (const [row, { left, top }] of now) {
      const from = was.get(row);
      if (from === undefined) play(row, { opacity: 0 }, timing("base", "out"));
      else if (from.left !== left || from.top !== top) {
        slideFrom(row, from.left - left, from.top - top);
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
      { ...timing("base", "in-out"), pseudoElement: "::after" },
    );
  });
}
