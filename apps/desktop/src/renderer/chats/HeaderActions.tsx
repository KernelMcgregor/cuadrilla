// What a tab lets you do with the whole chat, such as approving its plan: buttons at the end of
// the chat's header, drawn there by the tab that knows them. Without a header (a chat the list
// doesn't have), they are at the top of the tab.

import { useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** The header's place for them (ChatHeader). */
export const HEADER_ACTIONS = "chat-actions";

export function HeaderActions({ children }: { children: ReactNode }) {
  const [place, setPlace] = useState(() => document.getElementById(HEADER_ACTIONS));
  // Looked for after each render: the header comes and goes with the chat's row.
  useLayoutEffect(() => setPlace(document.getElementById(HEADER_ACTIONS)));
  return place === null || !place.isConnected ? (
    <div className="tab-actions">{children}</div>
  ) : (
    createPortal(children, place)
  );
}
