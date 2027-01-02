// A "More" button (or one with an icon or text of its own) with a menu of actions. Opening it
// focuses the first item; Escape closes it, and the up and down arrows move between its items,
// wrapping around. A click outside it closes it too. A right-click elsewhere can open it where the
// pointer is (`at`). An item with a `checked` state is a checkbox item. One with a `sub` opens a menu
// of its own beside it, with the pointer on it, a click or the right arrow; the left arrow and
// Escape go back.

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
   *  `detail`: a line under it, saying what it does. `note`: a short fact beside it. `code`: its
   *  name is Git's. `sub`: what it opens in place of its action. */
  look?: { keys?: string; danger?: boolean; detail?: string; note?: string; icon?: IconName; code?: boolean; sub?: MenuItem[] },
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
  bare = false,
  head,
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
  /** Without a button: only a right-click opens it. */
  bare?: boolean;
  /** Over the items: what they are about. */
  head?: ReactNode;
  /** Under the items, after a line: a choice that leaves the menu open. */
  footer?: ReactNode;
}) {
  const [open, setOpen] = useState(at !== null);
  const [point, setPoint] = useState(at);
  const [asked, setAsked] = useState(at);
  if (at !== asked) {
    setAsked(at);
    setPoint(at);
    setOpen(at !== null);
  }
  const root = useRef<HTMLDivElement>(null);
  /** Had the focus before a menu without a button took it. */
  const before = useRef<Element | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    before.current = document.activeElement;
    menu.current?.querySelector("button")?.focus();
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
    const back = bare ? before.current : root.current?.querySelector('[aria-haspopup="menu"]');
    if (back instanceof HTMLElement) back.focus();
    setOpen(false);
  }
  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape" && open) {
      if (bare) event.preventDefault(); // or it would close what is under it too
      return close();
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    // Of the menu the focus is in: a sub-menu's are its own.
    const list = document.activeElement?.closest('[role="menu"]') ?? menu.current;
    const buttons = [...(menu.current?.querySelectorAll<HTMLElement>("button, input") ?? [])].filter(
      (each) => each.closest('[role="menu"]') === list,
    );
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
      {bare ? null : text === undefined ? (
        <IconButton icon={icon} label={label} {...opener} />
      ) : (
        <Button aria-label={name} {...opener} variant={variant} title={title}>
          {text}
        </Button>
      )}
      {open && (
        <div className="ui-menu-items" data-at-point={point !== null} role="menu" aria-label={label} ref={menu}>
          {head && <div className="ui-menu-head">{head}</div>}
          <Items items={items} onDone={close} />
          {footer && <div className="ui-menu-footer">{footer}</div>}
        </div>
      )}
    </div>
  );
}

function Items({ items, onDone }: { items: readonly MenuItem[]; onDone(): void }) {
  const [sub, setSub] = useState<string | null>(null);
  return items.map(([itemText, action, checked, look]) => {
    if (look?.sub !== undefined) {
      return (
        <SubMenu
          key={itemText}
          item={[itemText, action, checked, look]}
          items={look.sub}
          open={sub === itemText}
          onOpen={(open) => setSub(open ? itemText : null)}
          onDone={onDone}
        />
      );
    }
    return (
      <button
        key={itemText}
        type="button"
        className="ui-menu-item"
        role={checked === undefined ? "menuitem" : "menuitemcheckbox"}
        aria-checked={checked}
        data-danger={look?.danger}
        onPointerEnter={() => setSub(null)}
        onClick={() => {
          onDone();
          action();
        }}
      >
        <Said text={itemText} checked={checked} look={look} />
      </button>
    );
  });
}

function Said({ text, checked, look }: { text: string; checked?: boolean; look: MenuItem[3] }) {
  const name = look?.code ? <code>{text}</code> : text;
  return (
    <>
      {checked !== undefined && (
        <span className="ui-menu-check">{checked && <Icon name="check" size="sm" />}</span>
      )}
      {look?.icon !== undefined && <Icon name={look.icon} size="sm" />}
      {look?.detail === undefined ? (
        name
      ) : (
        <span className="ui-menu-text">
          {name}
          <span className="ui-menu-detail">{look.detail}</span>
        </span>
      )}
      {look?.note !== undefined && <span className="ui-menu-keys">{look.note}</span>}
      {look?.keys !== undefined && (
        <span className="ui-menu-keys" aria-hidden>
          {look.keys}
        </span>
      )}
    </>
  );
}

/** The gap to the window's edge that a sub-menu keeps. */
const EDGE = 8;

function SubMenu({
  item: [text, , , look],
  items,
  open,
  onOpen,
  onDone,
}: {
  item: MenuItem;
  items: MenuItem[];
  open: boolean;
  onOpen(open: boolean): void;
  onDone(): void;
}) {
  const own = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  /** It was opened with the keyboard, which goes into it. */
  const enter = useRef(false);
  useLayoutEffect(() => {
    const [from, box] = [own.current, list.current];
    if (!open || from === null || box === null) return;
    // Beside the whole menu, on its right where there is room; its first item level with this one.
    // From the menu's own corner: it may still be on its way in.
    const menu = from.closest<HTMLElement>('[role="menu"]')!;
    const at = menu.getBoundingClientRect();
    const right = menu.offsetWidth - EDGE;
    const fits = at.left + right + box.offsetWidth <= window.innerWidth - EDGE;
    box.style.left = `${fits ? right : EDGE - box.offsetWidth}px`;
    const lowest = window.innerHeight - EDGE - box.offsetHeight - at.top;
    box.style.top = `${Math.max(EDGE - at.top, Math.min(from.offsetTop - 18, lowest))}px`;
    if (enter.current) box.querySelector("button")?.focus();
    enter.current = false;
  }, [open]);
  const go = () => {
    if (open) return list.current?.querySelector("button")?.focus();
    enter.current = true;
    onOpen(true);
  };
  return (
    <>
      <button
        ref={own}
        type="button"
        className="ui-menu-item"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open}
        onPointerEnter={() => onOpen(true)}
        onClick={go}
        onKeyDown={(event) => {
          if (event.key !== "ArrowRight") return;
          event.preventDefault();
          go();
        }}
      >
        <Said text={text} look={look} />
        <Icon name="collapsed" size="sm" />
      </button>
      {open && (
        <div
          ref={list}
          className="ui-menu-items ui-menu-sub"
          role="menu"
          aria-label={text}
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            own.current?.focus();
            onOpen(false);
          }}
        >
          {items.length === 0 ? (
            <p className="ui-menu-none">No other branch</p>
          ) : (
            <Items items={items} onDone={onDone} />
          )}
        </div>
      )}
    </>
  );
}
