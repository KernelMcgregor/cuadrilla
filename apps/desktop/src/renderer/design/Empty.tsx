// A page with nothing in it: its icon, one line and one action, in the middle of the page
// (docs/design/ 26 to 28).

import type { ReactNode } from "react";

import { Icon, type IconName } from "./Icon";

export function Empty({
  icon,
  children,
  action,
  error = null,
  failed = false,
}: {
  icon: IconName;
  /** The line. */
  children: ReactNode;
  /** A primary Button. */
  action?: ReactNode;
  /** Why the action did not work, under it. */
  error?: string | null;
  /** The page could not be read: the line says why. */
  failed?: boolean;
}) {
  return (
    <div className="ui-empty" role={failed ? "alert" : undefined}>
      <span className="ui-empty-icon">
        <Icon name={icon} />
      </span>
      <p>{children}</p>
      {action}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
