// What would scroll sideways in the window. Code scrolls in a box of its own (a diff, a command's
// output, a terminal, the editor): that is asked for, and not counted.

import type { Page } from "@playwright/test";

const CODE = "pre, .monaco-editor, .xterm";

/** The elements that hold more than their width, in the window or in the part of it: all of them, or
 *  only those that scroll for it. */
export const wider = (page: Page, part = "body", scrolls = false): Promise<string[]> =>
  page.evaluate(
    ([within, code, scrolls]) =>
      [...document.querySelectorAll(`html, body, ${within}, ${within} *`)]
        .filter((each) => {
          if (each.closest(code) !== null) return false;
          const { display, overflowX } = getComputedStyle(each);
          if (scrolls && each !== document.documentElement && overflowX === "visible") return false;
          const shown = display !== "inline" && overflowX !== "hidden" && overflowX !== "clip";
          return shown && each.clientWidth > 0 && each.scrollWidth > each.clientWidth + 1;
        })
        .map((each) => `${each.tagName}.${each.getAttribute("class") ?? ""}`),
    [part, CODE, scrolls] as const,
  );
