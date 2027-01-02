// A modal dialog over the whole window. Escape and the close button close it; the focus stays in it
// (useModal.ts). `aria-modal` also tells the Preview panel to hide its native page.

import { useId, type ReactNode } from "react";

import { IconButton } from "./Button";
import { useModal } from "./useModal";

export function Dialog({
  title,
  size,
  onClose,
  children,
}: {
  title: string;
  /** `wide`: for more than a question. `window`: Settings, which draws its own title and close
   *  button, to its very edges. */
  size?: "wide" | "window";
  onClose(): void;
  children: ReactNode;
}) {
  const titleId = useId();
  const modal = useModal(onClose);

  return (
    <div className="ui-overlay">
      <div
        {...modal}
        className="ui-dialog"
        data-size={size}
        role="dialog"
        aria-modal="true"
        aria-label={size === "window" ? title : undefined}
        aria-labelledby={size === "window" ? undefined : titleId}
      >
        {size !== "window" && (
          <div className="ui-dialog-head">
            <h2 id={titleId}>{title}</h2>
            <IconButton icon="close" label="Close" onClick={onClose} />
          </div>
        )}
        {children}
      </div>
    </div>
  );
}
