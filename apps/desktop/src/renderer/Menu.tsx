// A "⋯" button (or one with words) with a menu of actions. Opening it focuses the first item; Escape closes it, and
// the up and down arrows move between its items, wrapping around.

import { useEffect, useRef, useState, type KeyboardEvent } from "react";

export type MenuItem = [label: string, action: () => void];

export function Menu({
  label,
  items,
  text = "⋯",
}: {
  label: string;
  items: MenuItem[];
  /** The button's own text; its accessible name stays `label`. */
  text?: string;
}) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) menu.current?.querySelector("button")?.focus();
  }, [open]);
  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") return setOpen(false);
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const buttons = [...(menu.current?.querySelectorAll("button") ?? [])];
    if (step === undefined || buttons.length === 0) return;
    event.preventDefault();
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[(at + step + buttons.length) % buttons.length].focus();
  }
  return (
    <div className="menu" onKeyDown={onKeyDown}>
      <button
        type="button"
        className={text === "⋯" ? "icon" : undefined}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {text}
      </button>
      {open && (
        <div role="menu" aria-label={label} ref={menu}>
          {items.map(([text, action]) => (
            <button
              key={text}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                action();
              }}
            >
              {text}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
