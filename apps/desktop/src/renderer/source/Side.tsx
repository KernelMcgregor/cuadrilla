// Source control's sidebar, under the view's name: the Shell leaves the heading of this view to it.
// The view has two pages, Changes and History, and a button beside the name leads to the other.

import type { ReactNode } from "react";

import { Button } from "../design/Button";

export function Side({
  several = false,
  history = false,
  action,
  children,
}: {
  several?: boolean;
  history?: boolean;
  /** Beside the name. */
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      className="source-side"
      data-several={several}
      data-history={history || undefined}
      aria-label="Source control"
    >
      <header>
        <h2 id="view-source">Source control</h2>
        {action}
      </header>
      {children}
    </section>
  );
}

export type Page = "changes" | "history";

/** The page shown last, while the window is open: going to another view and back keeps it. */
let last: Page = "changes";
export const lastPage = (): Page => last;
export function keepPage(page: Page): void {
  last = page;
}

/** `focused`: it takes the place of the one just pressed, and its focus. */
export function PageButton({
  to,
  focused,
  onGo,
}: {
  to: Page;
  focused: boolean;
  onGo(page: Page): void;
}) {
  return (
    <Button className="source-page" autoFocus={focused} onClick={() => onGo(to)}>
      {to === "history" ? "History" : "Changes"}
    </Button>
  );
}
