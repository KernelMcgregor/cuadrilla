// A "More" button (or one with text of its own) with a menu of actions. Opening it focuses the
// first item; Escape closes it, and the up and down arrows move between its items, wrapping
// around. An item with a `checked` state is a checkbox item.

import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { Button, IconButton } from "./Button";
import { Icon } from "./Icon";

export type MenuItem = [label: string, action: () => void, checked?: boolean];

export function Menu({
  label,
  items,
  text,
  disabled = false,
}: {
  label: string;
  items: MenuItem[];
  /** The button's text; three dots when there is none. */
  text?: string;
  disabled?: boolean;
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
  const opener = {
    "aria-haspopup": "menu",
    "aria-expanded": open,
    disabled,
    onClick: () => setOpen(!open),
  } as const;
  return (
    <div className="ui-menu" onKeyDown={onKeyDown}>
      {text === undefined ? (
        <IconButton icon="more" label={label} {...opener} />
      ) : (
        <Button {...opener}>{text}</Button>
      )}
      {open && (
        <div className="ui-menu-items" role="menu" aria-label={label} ref={menu}>
          {items.map(([itemText, action, checked]) => (
            <button
              key={itemText}
              type="button"
              className="ui-menu-item"
              role={checked === undefined ? "menuitem" : "menuitemcheckbox"}
              aria-checked={checked}
              onClick={() => {
                setOpen(false);
                action();
              }}
            >
              {checked !== undefined && (
                <span className="ui-menu-check">{checked && <Icon name="check" size="sm" />}</span>
              )}
              {itemText}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
