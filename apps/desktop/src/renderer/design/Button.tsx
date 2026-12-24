// Buttons. A plain <button> already looks like the secondary one (controls.css); these are for
// the other looks. They never submit a form unless told to.

import type { ComponentProps } from "react";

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

/** A button that is only an icon, so its name is required. */
export function IconButton({
  icon,
  label,
  className = "",
  ...rest
}: Omit<ButtonProps, "children" | "aria-label"> & { icon: IconName; label: string }) {
  return (
    <Button
      variant="ghost"
      title={label}
      {...rest}
      className={`ui-icon-button ${className}`.trim()}
      aria-label={label}
    >
      <Icon name={icon} />
    </Button>
  );
}
