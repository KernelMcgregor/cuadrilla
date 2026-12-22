// The Inbox in the top bar: a button that says how many decisions wait on you, and the Inbox
// under it. It closes with Escape, with a click outside it, and when a card opens a tab. What was
// written in a card is kept (layout/drafts.ts).

import { useEffect, useRef, useState } from "react";

import { Button } from "../design/Button";
import { Icon } from "../design/Icon";
import { RevealContext, useReveal } from "../layout/reveal";
import type { LiveState } from "../tasks/state";
import { openDecisions } from "./inbox";
import { InboxPanel } from "./InboxPanel";

export function InboxButton({ state }: { state: LiveState | null }) {
  const [open, setOpen] = useState(false);
  const reveal = useReveal();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const waiting = openDecisions(state).length;

  useEffect(() => {
    if (!open) return;
    popover.current?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  return (
    <div
      className="inbox-corner"
      ref={root}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        setOpen(false);
        button.current?.focus();
      }}
    >
      <Button
        ref={button}
        className="inbox-button"
        data-waiting={waiting > 0}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="inbox" size="sm" />
        Inbox{waiting > 0 && ` ${waiting}`}
      </Button>
      {open && (
        <div
          className="inbox-popover"
          role="dialog"
          aria-label="Inbox"
          ref={popover}
          tabIndex={-1}
        >
          <RevealContext.Provider
            value={(tab) => {
              setOpen(false);
              reveal(tab);
            }}
          >
            <InboxPanel />
          </RevealContext.Provider>
        </div>
      )}
    </div>
  );
}
