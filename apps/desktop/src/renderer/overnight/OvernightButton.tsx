// Overnight mode in the top bar: a button that says whether it is on and until when, and the
// switch under it. It closes with Escape and with a click outside it.

import { useEffect, useRef, useState } from "react";

import { Button } from "../design/Button";
import { Icon } from "../design/Icon";
import type { LiveState } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import { label } from "./overnight";
import { EXPLAIN, OvernightControl } from "./OvernightControl";

export function OvernightButton({ state }: { state: LiveState | null }) {
  const { running } = useLiveState();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const view = state?.overnight ?? null;

  useEffect(() => {
    if (!open) return;
    popover.current?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  if (state !== null && !view) return null; // an older agentd: no overnight mode
  return (
    <div
      className="overnight-corner"
      ref={root}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        setOpen(false);
        button.current?.focus();
      }}
    >
      <Button
        ref={button}
        className="overnight-button"
        data-on={view?.on === true}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="overnight" size="sm" />
        {label(view)}
      </Button>
      {open && (
        <div
          className="overnight-popover"
          role="dialog"
          aria-label="Overnight mode"
          ref={popover}
          tabIndex={-1}
        >
          <p>Until a time you choose, agents act without asking you. {EXPLAIN}</p>
          <OvernightControl state={state} running={running} />
        </div>
      )}
    </div>
  );
}
