// The palette's shortcut, for the windows that have one: a folder's, and the welcome screen.

import { useEffect, useState } from "react";

import { isPaletteKey } from "./keys";

/** Whether the palette is open: ⌘K opens and closes it, whether the page hears it or the menu
 *  does. Not over a dialog, which may hold something half written. */
export function usePalette(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const toggle = () => {
      if (open) setOpen(false);
      else if (document.querySelector('[aria-modal="true"]') === null) setOpen(true);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isPaletteKey(event)) return;
      event.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", onKeyDown);
    const stopMenu = window.openfleet.folder.onPalette(toggle);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      stopMenu();
    };
  }, [open]);
  return [open, setOpen];
}
