// Aborts a merge or a rebase, once you have confirmed it: what was resolved so far goes with it.

import { useState } from "react";

import { Button, type ButtonVariant } from "../design/Button";
import { Dialog } from "../design/Dialog";
import { endAll, named, type Unfinished } from "./conflicts";

export function AbortButton({
  all,
  project,
  disabled = false,
  short = false,
  variant,
  onDone,
}: {
  all: readonly Unfinished[];
  project: string | null;
  /** An agent works there. */
  disabled?: boolean;
  /** Reads "Abort" where there is little room. */
  short?: boolean;
  variant?: ButtonVariant;
  /** Why it could not be, or null. */
  onDone(error: string | null): void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const label = `Abort the ${named(all)}`;
  return (
    <>
      <Button
        variant={variant}
        aria-label={short ? label : undefined}
        title={disabled ? "Stop the chat's agents first" : undefined}
        disabled={disabled || busy}
        onClick={() => setAsking(true)}
      >
        {short ? "Abort" : label}
      </Button>
      {asking && (
        <Dialog title={`${label}?`} onClose={() => setAsking(false)}>
          <div className="source-discard">
            <p>
              Everything goes back to how it was before the {named(all)}. What was resolved so far is lost, an
              agent&rsquo;s work on it too.
            </p>
            <div className="source-discard-actions">
              <Button onClick={() => setAsking(false)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={() => {
                  setAsking(false);
                  setBusy(true);
                  void endAll(all, "abortMerge", project).then((error) => {
                    setBusy(false);
                    onDone(error);
                  });
                }}
              >
                Abort
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
