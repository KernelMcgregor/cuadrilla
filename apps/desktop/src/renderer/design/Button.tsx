// Buttons. A plain <button> already looks like the secondary one (controls.css); these are for
// the other looks. They never submit a form unless told to.

import type { ComponentProps } from "react";

import { Count } from "./Counts";
import { Icon, type IconName } from "./Icon";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "link";

export interface ButtonProps extends ComponentProps<"button"> {
  variant?: ButtonVariant;
}

export function Button({ variant = "secondary", className = "", ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      {...rest}
      className={`ui-button ${className}`.trim()}
      data-variant={variant}
    />
  );
}

/** A button that is only an icon, so its name is required. A `count` over 0 shows on its corner,
 *  read out with what it counts. */
export function IconButton({
  icon,
  label,
  count = 0,
  counted = "",
  className = "",
  ...rest
}: Omit<ButtonProps, "children" | "aria-label"> & {
  icon: IconName;
  label: string;
  count?: number;
  /** What the count is of, after the number: `chats wait on you`. */
  counted?: string;
}) {
  return (
    <Button
      variant="ghost"
      title={label}
      {...rest}
      className={`ui-icon-button ${className}`.trim()}
      aria-label={label}
      aria-description={count > 0 ? `${count} ${counted}` : undefined}
    >
      <Icon name={icon} />
      {count > 0 && (
        // Its button's description says it.
        <span className="ui-count" data-count={count > 99 ? "99+" : count} aria-hidden="true">
          <Count value={count} most={99} />
        </span>
      )}
    </Button>
  );
}
