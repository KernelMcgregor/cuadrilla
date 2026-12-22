// Tabs: a list of them, of which one is selected. The left and right arrows, Home and End move
// between the tabs and select, as in the ARIA pattern; Tab goes on to the selected tab's panel.

import type { ComponentProps, KeyboardEvent, ReactNode } from "react";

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
    <div
      className={`ui-tabs ${className}`.trim()}
      role="tablist"
      aria-label={label}
      onKeyDown={onKeyDown}
    >
      {children}
    </div>
  );
}

export function Tab({
  selected,
  ...rest
}: Omit<ComponentProps<"button">, "role" | "className"> & { selected: boolean }) {
  return (
    <button
      type="button"
      tabIndex={selected ? 0 : -1}
      {...rest}
      className="ui-tab"
      role="tab"
      aria-selected={selected}
    />
  );
}
