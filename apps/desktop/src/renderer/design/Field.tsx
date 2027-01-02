// A labelled input, select or textarea, with what its value means and what is wrong with it, if
// anything. The input itself is a plain element: controls.css gives it its look.

import { cloneElement, useId, type ReactElement } from "react";

interface InputProps {
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}

export function Field({
  label,
  about = null,
  error = null,
  children,
}: {
  label: string;
  /** What the value chosen means. */
  about?: string | null;
  error?: string | null;
  children: ReactElement<InputProps>;
}) {
  const aboutId = useId();
  const errorId = useId();
  const described = [about !== null && aboutId, error !== null && errorId].filter(Boolean).join(" ");
  return (
    <div className="ui-field">
      <label className="ui-field">
        {label}
        {cloneElement(children, {
          "aria-describedby": described || undefined,
          "aria-invalid": error === null ? undefined : true,
        })}
      </label>
      {about !== null && (
        <p id={aboutId} className="ui-field-about">
          {about}
        </p>
      )}
      {error !== null && (
        <p id={errorId} className="ui-field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
