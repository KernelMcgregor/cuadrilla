// A word of the app's own with what it means (glossary.ts) in a tooltip: under the pointer after a
// moment, at once with the keyboard's focus. Escape puts it away, and the pointer may go into it. A
// screen reader has the meaning as the word's description. `Term` is for a word in a text; a control
// that is named with one takes `useTerm`, and one that needs a text of its own takes `useTip`.

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { GLOSSARY, type Word } from "./glossary";

const OPENS_MS = 350;
/** Long enough to reach the tooltip from the word. */
const CLOSES_MS = 120;
const GAP = 6;
const EDGE = 8;

interface Placing {
  /** To its right, or its left where there is no room, for a row of a list: under it, it would
   *  cover the next rows. */
  beside?: boolean;
}

/** `useTip` with what the word means. */
export function useTerm(word: Word | null, placing?: Placing) {
  return useTip(word === null ? null : GLOSSARY[word], placing);
}

/** What the element that `text` explains takes, and the tooltip to draw with it. */
export function useTip(text: string | null, { beside = false }: Placing = {}) {
  const [anchor, setAnchor] = useState<Element | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const tip = useRef<HTMLDivElement>(null);
  /** The focus comes from a click, which is about the control and not its word. */
  const pressed = useRef(false);

  function later(next: Element | null, ms: number) {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setAnchor(next), ms);
  }
  function now(next: Element | null) {
    clearTimeout(timer.current);
    setAnchor(next);
  }
  useEffect(() => () => clearTimeout(timer.current), []);

  // Under the word, or over it where there is no room, or beside it; and inside the window.
  useLayoutEffect(() => {
    const box = tip.current;
    if (anchor === null || box === null) return;
    const { left, right, top, bottom } = anchor.getBoundingClientRect();
    const lowest = window.innerHeight - box.offsetHeight - EDGE;
    const furthest = window.innerWidth - box.offsetWidth - EDGE;
    const under = bottom + GAP;
    const after = right + GAP;
    const x = !beside ? left : after <= furthest ? after : left - GAP - box.offsetWidth;
    const y = beside ? Math.min(top, lowest) : under <= lowest ? under : top - GAP - box.offsetHeight;
    box.style.left = `${Math.max(EDGE, Math.min(x, furthest))}px`;
    box.style.top = `${Math.max(EDGE, y)}px`;
    // What scrolls takes the word from over it.
    const gone = () => setAnchor(null);
    window.addEventListener("scroll", gone, true);
    window.addEventListener("resize", gone);
    return () => {
      window.removeEventListener("scroll", gone, true);
      window.removeEventListener("resize", gone);
    };
  }, [anchor, beside]);

  if (text === null) return { props: {}, tip: null };
  return {
    props: {
      "aria-description": text,
      onPointerEnter: (event: PointerEvent) => later(event.currentTarget, OPENS_MS),
      onPointerLeave: () => {
        pressed.current = false;
        later(null, CLOSES_MS);
      },
      onPointerDown: () => {
        pressed.current = true;
        now(null);
      },
      onFocus: (event: FocusEvent) => {
        // Nor where a menu that a click opened put it.
        if (!pressed.current && event.currentTarget.matches(":focus-visible")) now(event.currentTarget);
      },
      onBlur: () => now(null),
      onKeyDown: (event: KeyboardEvent) => {
        if (event.key !== "Escape" || anchor === null) return;
        event.stopPropagation();
        now(null);
      },
    },
    tip:
      anchor !== null &&
      createPortal(
        <div
          className="term-tip"
          role="tooltip"
          ref={tip}
          onPointerEnter={() => clearTimeout(timer.current)}
          onPointerLeave={() => later(null, CLOSES_MS)}
        >
          {text}
        </div>,
        document.body,
      ),
  };
}

export function Term({
  word,
  marked = true,
  stop = true,
  children,
}: {
  /** Null: a word with nothing to explain, drawn as it is. */
  word: Word | null;
  /** Underlined with dots; off for a badge or a heading. */
  marked?: boolean;
  /** Tab stops at it; off where the same word repeats down a list. */
  stop?: boolean;
  children: ReactNode;
}) {
  const { props, tip } = useTerm(word);
  if (word === null) return children;
  return (
    <>
      <dfn {...props} className="term" data-marked={marked} tabIndex={stop ? 0 : undefined}>
        {children}
      </dfn>
      {tip}
    </>
  );
}
