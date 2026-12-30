// How much room there is (docs/design/49 and 50). On a small window the chats fold to a strip and
// panes open over the content; where the conversation has the room, details open beside it.

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { useMedia } from "../design/appearance";

/** The widest small window: 1280 is one, and 1440, which most screens are designed at, is not. */
export const NARROW_PX = 1360;

export const useNarrow = (): boolean => useMedia(`(max-width: ${NARROW_PX}px)`);

/** Whether the element is at least this wide, as it is resized. */
export function useRoom(element: RefObject<HTMLElement | null>, px: number): boolean {
  const [room, setRoom] = useState(false);
  useLayoutEffect(() => {
    const box = element.current;
    if (box === null) return;
    const measure = () => setRoom(box.clientWidth >= px);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const sizes = new ResizeObserver(measure);
    sizes.observe(box);
    return () => sizes.disconnect();
  }, [element, px]);
  return room;
}

/** The panes that open over the content. */
type Over = "chats" | "aside";

/** For the button that opens the pane: a press on it is no press outside the pane. */
export const opensOver = (pane: Over) => ({ "data-opens-over": pane });

/** A pane open over the content closes with Escape, or with a press outside it. */
export function useOver(
  name: Over,
  pane: RefObject<HTMLElement | null>,
  open: boolean,
  onClose: () => void,
) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const onPress = ({ target }: PointerEvent) => {
      if (!(target instanceof Element) || pane.current?.contains(target)) return;
      // A dialog over the window is no part of the content under the pane.
      const own = `[data-opens-over="${name}"], [aria-modal="true"]`;
      if (target.closest(own) === null) close.current();
    };
    // A menu or a dialog takes its own Escape. Looked for before the key reaches it: by the time
    // the key is here, it has closed.
    let covered = false;
    const look = () => {
      covered = document.querySelector('[aria-modal="true"], [role="menu"]') !== null;
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !covered) close.current();
    };
    document.addEventListener("pointerdown", onPress);
    document.addEventListener("keydown", look, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPress);
      document.removeEventListener("keydown", look, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [name, pane, open]);
}
