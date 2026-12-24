// A "More" button (or one with an icon or text of its own) with a menu of actions. Opening it
// focuses the first item; Escape closes it, and the up and down arrows move between its items,
// wrapping around. A click outside it closes it too. An item with a `checked` state is a checkbox item.

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { Button, IconButton } from "./Button";
import { Icon, type IconName } from "./Icon";

export type MenuItem = [
  label: string,
  action: () => void,
  checked?: boolean,
  /** `keys`: its keyboard shortcut, shown beside it. `danger`: it destroys something.
   *  `detail`: a line under it, saying what it does. `note`: a short fact beside it. */
  look?: { keys?: string; danger?: boolean; detail?: string; note?: string },
];

export function Menu({
  label,
  items,
  text,
  icon = "more",
  disabled = false,
}: {
  label: string;
  items: MenuItem[];
  /** The button's text; `icon` when there is none. */
  text?: ReactNode;
  icon?: IconName;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) menu.current?.querySelector("button")?.focus();
  }, [open]);
  /** The focus goes back to the opener, so a dialog an item opens can return it there. */
  function close() {
    root.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus();
    setOpen(false);
  }
  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape" && open) return close();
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
    <div
      className="ui-menu"
      ref={root}
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      {text === undefined ? (
        <IconButton icon={icon} label={label} {...opener} />
      ) : (
        <Button {...opener}>{text}</Button>
      )}
      {open && (
        <div className="ui-menu-items" role="menu" aria-label={label} ref={menu}>
          {items.map(([itemText, action, checked, look]) => (
            <button
              key={itemText}
              type="button"
              className="ui-menu-item"
              role={checked === undefined ? "menuitem" : "menuitemcheckbox"}
              aria-checked={checked}
              data-danger={look?.danger}
              onClick={() => {
                close();
                action();
              }}
            >
              {checked !== undefined && (
                <span className="ui-menu-check">{checked && <Icon name="check" size="sm" />}</span>
              )}
              {look?.detail === undefined ? (
                itemText
              ) : (
                <span className="ui-menu-text">
                  {itemText}
                  <span className="ui-menu-detail">{look.detail}</span>
                </span>
              )}
              {look?.note !== undefined && <span className="ui-menu-keys">{look.note}</span>}
              {look?.keys !== undefined && (
                <span className="ui-menu-keys" aria-hidden>
                  {look.keys}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
