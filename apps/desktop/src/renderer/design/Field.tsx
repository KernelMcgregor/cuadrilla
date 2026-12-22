// A labelled input, select or textarea, with a hint or what is wrong with its value. The input
// itself is a plain element: controls.css gives it its look.

import { cloneElement, useId, type ReactElement } from "react";

interface InputProps {
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}

export function Field({
  label,
  hint,
  error = null,
  children,
}: {
  label: string;
  hint?: string;
  error?: string | null;
  children: ReactElement<InputProps>;
}) {
  const noteId = useId();
  const note = error ?? hint;
  return (
    <div className="ui-field">
      <label className="ui-field">
        {label}
        {cloneElement(children, {
          "aria-describedby": note === undefined ? undefined : noteId,
          "aria-invalid": error === null ? undefined : true,
        })}
      </label>
      {note !== undefined && (
        <p
          id={noteId}
          className={error === null ? "ui-field-hint" : "ui-field-error"}
          role={error === null ? undefined : "alert"}
        >
          {note}
        </p>
      )}
    </div>
  );
}
