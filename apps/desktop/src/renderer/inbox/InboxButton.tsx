// The Inbox in the top bar: a button that says how many decisions and results wait on you, and
// the Inbox under it. It closes with Escape, with a click outside it, and when a card opens a
// chat or a tab. What was written in a card is kept (layout/drafts.ts).

import { useEffect, useRef, useState } from "react";

import { readChats, useChatChanges } from "../chats/api";
import type { ListedChat } from "../chats/list";
import { Button } from "../design/Button";
import { Icon } from "../design/Icon";
import { RevealContext, TryContext, useReveal, useTry } from "../layout/reveal";
import type { LiveState } from "../tasks/state";
import { chatMark, finishedChats, isRead, openDecisions } from "./inbox";
import { onOpenInbox } from "./opener";
import { InboxPanel } from "./InboxPanel";
import { useReadMarks } from "./readMarks";

export function InboxButton({ state }: { state: LiveState | null }) {
  const [open, setOpen] = useState(false);
  const reveal = useReveal();
  const tryIt = useTry();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const chats = useChats(state);
  const [marks, mark] = useReadMarks(state?.projects[0]?.path);
  const finished =
    marks === null ? [] : finishedChats(chats).filter((chat) => !isRead(marks, chatMark(chat)));
  const morning = state?.overnight?.summary ? 1 : 0; // overnight mode's summary
  const waiting = openDecisions(state).length + finished.length + morning;

  useEffect(() => onOpenInbox(() => setOpen(true)), []);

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
        <span>
          Inbox
          {waiting > 0 && (
            <>
              {" "}
              {/* Another count is another element, which pops in (design/motion.css). */}
              <span key={waiting} className="inbox-count">
                {waiting}
              </span>
            </>
          )}
        </span>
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
            <TryContext.Provider
              value={(chatId) => {
                setOpen(false);
                tryIt(chatId);
              }}
            >
              <InboxPanel chats={chats} finished={finished} marks={marks ?? {}} onRead={mark} />
            </TryContext.Provider>
          </RevealContext.Provider>
        </div>
      )}
    </div>
  );
}

/** The folder's chats, read as the chat list reads them: with each live state, each change made
 *  here, and when the window comes back (a snooze ends with no push). The chat list is not always
 *  on screen, so the Inbox reads them itself. A failed read keeps what was read. */
function useChats(state: LiveState | null): ListedChat[] {
  const [chats, setChats] = useState<ListedChat[]>([]);
  const changes = useChatChanges();
  const [visits, setVisits] = useState(0);
  // The window's folder is one project (main/folders.ts).
  const project = state?.projects[0]?.name;

  useEffect(() => {
    const visit = () => setVisits((count) => count + 1);
    window.addEventListener("focus", visit);
    return () => window.removeEventListener("focus", visit);
  }, []);

  useEffect(() => {
    if (project === undefined) return;
    let current = true;
    readChats(project)
      .then((read) => current && setChats(read))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [project, state, changes, visits]);

  return project === undefined ? [] : chats;
}
