// A "More" button (or one with an icon or text of its own) with a menu of actions. Opening it
// focuses the first item; Escape closes it, and the up and down arrows move between its items,
// wrapping around. A click outside it closes it too. A right-click elsewhere can open it where the
// pointer is (`at`). An item with a `checked` state is a checkbox item.

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { Button, type ButtonVariant, IconButton } from "./Button";
import { Icon, type IconName } from "./Icon";

export type MenuItem = [
  label: string,
  action: () => void,
  checked?: boolean,
  /** `keys`: its keyboard shortcut, shown beside it. `danger`: it destroys something.
   *  `detail`: a line under it, saying what it does. `note`: a short fact beside it. */
  look?: { keys?: string; danger?: boolean; detail?: string; note?: string; icon?: IconName },
];

/** Where one that opens `over` starts: left of its button's end, and under it. */
const OVER = { left: 296, below: 14 };

export function Menu({
  label,
  items,
  text,
  name,
  icon = "more",
  disabled = false,
  at = null,
  variant,
  title,
  over = false,
  footer,
}: {
  label: string;
  items: MenuItem[];
  /** The button's text; `icon` when there is none. */
  text?: ReactNode;
  /** What the button is called, when its text alone does not say what it is for. */
  name?: string;
  icon?: IconName;
  disabled?: boolean;
  /** Where a right-click asked for the menu: a new point opens it there. */
  at?: { x: number; y: number } | null;
  /** The text button's look, and what its hover says. */
  variant?: ButtonVariant;
  title?: string;
  /** It opens over what is around it, past the edge of a pane that scrolls. */
  over?: boolean;
  /** Under the items, after a line: a choice that leaves the menu open. */
  footer?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [point, setPoint] = useState(at);
  const [asked, setAsked] = useState(at);
  if (at !== asked) {
    setAsked(at);
    setPoint(at);
    setOpen(at !== null);
  }
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) menu.current?.querySelector("button")?.focus();
  }, [open]);
  // At the pointer, but inside the window.
  useLayoutEffect(() => {
    const box = menu.current;
    if (!open || box === null) return;
    box.style.left = point ? `${Math.max(0, Math.min(point.x, window.innerWidth - box.offsetWidth - 8))}px` : "";
    box.style.top = point ? `${Math.max(0, Math.min(point.y, window.innerHeight - box.offsetHeight - 8))}px` : "";
  }, [open, point]);
  /** The focus goes back to the opener, so a dialog an item opens can return it there. */
  function close() {
    root.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus();
    setOpen(false);
  }
  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape" && open) return close();
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const buttons = [...(menu.current?.querySelectorAll<HTMLElement>("button, input") ?? [])];
    if (step === undefined || buttons.length === 0) return;
    event.preventDefault();
    const at = buttons.indexOf(document.activeElement as HTMLElement);
    buttons[(at + step + buttons.length) % buttons.length].focus();
  }
  const opener = {
    "aria-haspopup": "menu",
    "aria-expanded": open,
    disabled,
    onClick: () => {
      const box = root.current!.getBoundingClientRect();
      setPoint(over ? { x: box.right - OVER.left, y: box.bottom + OVER.below } : null);
      setOpen(!open);
    },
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
        <Button aria-label={name} {...opener} variant={variant} title={title}>
          {text}
        </Button>
      )}
      {open && (
        <div className="ui-menu-items" data-at-point={point !== null} role="menu" aria-label={label} ref={menu}>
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
              {look?.icon !== undefined && <Icon name={look.icon} size="sm" />}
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
          {footer && <div className="ui-menu-footer">{footer}</div>}
        </div>
      )}
    </div>
  );
}
