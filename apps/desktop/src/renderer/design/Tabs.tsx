// Tabs: a list of them, of which one is selected. The left and right arrows, Home and End move
// between the tabs and select, as in the ARIA pattern; Tab goes on to the selected tab's panel. The
// underline slides to the tab selected.

import {
  useId,
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { useUnderlineMotion } from "./motion";

export function Tabs({
  label,
  className = "",
  children,
}: {
  label: string;
  className?: string;
  /** `Tab`s, and what goes with them, such as a close button. */
  children: ReactNode;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // A tab list may hold only tabs, and here buttons stand between them (a tab's close button, the
  // one that adds a tab). So the list is an element of its own that owns the tabs.
  useLayoutEffect(() => {
    const tabs = bar.current?.querySelectorAll('[role="tab"]') ?? [];
    list.current?.setAttribute("aria-owns", [...tabs].map((tab) => tab.id).join(" "));
  });

  useUnderlineMotion(bar);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!(event.target instanceof HTMLElement) || event.target.role !== "tab") return;
    const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
    const at = tabs.indexOf(event.target);
    const to = {
      ArrowLeft: (at - 1 + tabs.length) % tabs.length,
      ArrowRight: (at + 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    if (to === undefined || to === at) return;
    event.preventDefault();
    tabs[to].focus();
    tabs[to].click();
  }
  return (
    <div className={`ui-tabs ${className}`.trim()} ref={bar} onKeyDown={onKeyDown}>
      <div role="tablist" aria-label={label} ref={list} />
      {children}
    </div>
  );
}

export function Tab({
  selected,
  ...rest
}: Omit<ComponentProps<"button">, "role" | "className"> & { selected: boolean }) {
  const id = useId();
  return (
    <button
      type="button"
      id={id}
      tabIndex={selected ? 0 : -1}
      {...rest}
      className="ui-tab"
      role="tab"
      aria-selected={selected}
    />
  );
}
