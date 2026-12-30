// The keyboard in what covers the window: Escape closes it, Tab and Shift+Tab go round its own
// fields. It takes the focus when no field of it did, and gives it back when it closes.

import { useEffect, useRef, useState, type KeyboardEvent } from "react";

const FIELDS = "input, select, textarea, button, summary, a[href], [tabindex]";

/** Not in a closed fold or otherwise hidden. jsdom has no `checkVisibility`. */
const isShown = (field: HTMLElement) => field.checkVisibility?.() ?? true;

export function useModal(onClose: () => void) {
  const box = useRef<HTMLDivElement>(null);
  // Read while rendering: the fields' own effects run before this one's.
  const [opener] = useState(() => document.activeElement);

  useEffect(() => {
    if (!box.current?.contains(document.activeElement)) box.current?.focus();
    return () => {
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, [opener]);

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") return onClose();
    if (event.key !== "Tab") return;
    const fields = [...(box.current?.querySelectorAll<HTMLElement>(FIELDS) ?? [])].filter(
      (field) => !(field as HTMLButtonElement).disabled && field.tabIndex >= 0 && isShown(field),
    );
    if (fields.length === 0) return;
    const first = fields[0];
    const last = fields[fields.length - 1];
    const at = document.activeElement;
    if (event.shiftKey && (at === first || at === box.current)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && at === last) {
      event.preventDefault();
      first.focus();
    }
  }
  return { ref: box, tabIndex: -1, onKeyDown };
}
