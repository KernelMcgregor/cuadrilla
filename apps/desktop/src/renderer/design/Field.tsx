// A labelled input, select or textarea, with what is wrong with its value, if anything. The input
// itself is a plain element: controls.css gives it its look.

import { cloneElement, useId, type ReactElement } from "react";

interface InputProps {
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}

export function Field({
  label,
  error = null,
  children,
}: {
  label: string;
  error?: string | null;
  children: ReactElement<InputProps>;
}) {
  const errorId = useId();
  return (
    <div className="ui-field">
      <label className="ui-field">
        {label}
        {cloneElement(children, {
          "aria-describedby": error === null ? undefined : errorId,
          "aria-invalid": error === null ? undefined : true,
        })}
      </label>
      {error !== null && (
        <p id={errorId} className="ui-field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
