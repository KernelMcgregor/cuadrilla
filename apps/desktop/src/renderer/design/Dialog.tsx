// A modal dialog over the whole window. Escape and the close button close it; Tab and Shift+Tab
// go round its own fields. It takes the focus when no field of it did, and gives it back when it
// closes. `aria-modal` also tells the Preview panel to hide its native page.

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { IconButton } from "./Button";

const FIELDS = "input, select, textarea, button, summary, a[href], [tabindex]";

/** Not in a closed fold or otherwise hidden. jsdom has no `checkVisibility`. */
const isShown = (field: HTMLElement) => field.checkVisibility?.() ?? true;

/** Tab and Shift+Tab go round the fields of `box`. */
export function keepTab(event: KeyboardEvent, box: HTMLElement): void {
  const fields = [...box.querySelectorAll<HTMLElement>(FIELDS)].filter(
    (field) => !(field as HTMLButtonElement).disabled && field.tabIndex >= 0 && isShown(field),
  );
  if (fields.length === 0) return;
  const first = fields[0];
  const last = fields[fields.length - 1];
  const at = document.activeElement;
  if (event.shiftKey && (at === first || at === box)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && at === last) {
    event.preventDefault();
    first.focus();
  }
}

export function Dialog({
  title,
  size,
  onClose,
  children,
}: {
  title: string;
  /** `wide`: for more than a question. `window`: Settings, which draws its own title and close
   *  button, to its very edges. */
  size?: "wide" | "window";
  onClose(): void;
  children: ReactNode;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  // Read while rendering: the fields' own effects run before this one's.
  const [opener] = useState(() => document.activeElement);

  useEffect(() => {
    if (!dialog.current?.contains(document.activeElement)) dialog.current?.focus();
    return () => {
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, [opener]);

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") return onClose();
    if (event.key === "Tab" && dialog.current) keepTab(event, dialog.current);
  }

  return (
    <div className="ui-overlay">
      <div
        className="ui-dialog"
        data-size={size}
        role="dialog"
        aria-modal="true"
        aria-label={size === "window" ? title : undefined}
        aria-labelledby={size === "window" ? undefined : titleId}
        ref={dialog}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        {size !== "window" && (
          <div className="ui-dialog-head">
            <h2 id={titleId}>{title}</h2>
            <IconButton icon="close" label="Close" onClick={onClose} />
          </div>
        )}
        {children}
      </div>
    </div>
  );
}
