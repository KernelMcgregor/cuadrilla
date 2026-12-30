// What you do to a chat (mark done, snooze, rename, archive, delete, restore), from its row's menu,
// its header and its review: the request, the dialog when the service wants a yes or a title is
// asked for, and what was refused.

import { useCallback, useState, type ReactNode } from "react";

import type { MenuItem } from "../design/Menu";
import { chatPath, chatsChanged, problem } from "./api";
import { ChatDialog, type Action, type Ask } from "./ChatDialog";
import { stateOf, type ListedChat } from "./list";

/** What a chat's menu offers: its row's in the list, and the header's. */
export function chatItems(
  chat: ListedChat,
  act: (action: Action, body?: Record<string, unknown>) => void,
  rename: () => void,
): MenuItem[] {
  const items: MenuItem[] = [];
  if (chat.archived) items.push(["Restore", () => act("restore")]);
  else {
    if (!chat.marked_done) items.push(["Mark done", () => act("done"), undefined, { keys: "⌘D" }]);
    if (chat.marked_done || stateOf(chat).id === "in_review") {
      items.push(["Back to working", () => act("working")]);
    }
    if (chat.snoozed_until) items.push(["End snooze", () => act("snooze", { until: null })]);
    else items.push(["Snooze for a week", () => act("snooze")]);
  }
  items.push(["Rename", rename]);
  if (!chat.archived) items.push(["Archive", () => act("archive")]);
  items.push(["Delete chat…", () => act("delete"), undefined, { danger: true }]);
  return items;
}

export interface ChatActions {
  act(chat: ListedChat, action: Action, body?: Record<string, unknown>): Promise<void>;
  rename(chat: ListedChat): void;
  /** What was refused, to show where it was asked; null while a dialog shows it. */
  failed: { id: string; text: string } | null;
  /** The open dialog, to render. */
  dialog: ReactNode;
}

export function useChatActions(project: string): ChatActions {
  const [ask, setAsk] = useState<Ask | null>(null);
  const [failed, setFailed] = useState<{ id: string; text: string } | null>(null);

  const act = useCallback(
    async (chat: ListedChat, action: Action, body: Record<string, unknown> = {}) => {
      setFailed(null);
      const path =
        action === "restore"
          ? `/api/agents/${encodeURIComponent(chat.id)}/restore`
          : `${chatPath(project, chat.id)}/${action}`;
      try {
        const reply = (await window.openfleet.agentd.call("POST", path, body)) as {
          confirm?: unknown;
        } | null;
        if (
          typeof reply?.confirm === "string" &&
          (action === "done" || action === "archive" || action === "delete")
        ) {
          setAsk({ kind: action, chat, text: reply.confirm });
          return;
        }
        setAsk(null);
        chatsChanged();
      } catch (failure) {
        setFailed({ id: chat.id, text: problem(failure) });
      }
    },
    [project],
  );

  return {
    act,
    rename: (chat) => {
      setFailed(null);
      setAsk({ kind: "rename", chat });
    },
    failed: ask === null ? failed : null,
    dialog: ask !== null && (
      <ChatDialog
        key={`${ask.kind}:${ask.chat.id}`}
        ask={ask}
        error={failed?.id === ask.chat.id ? failed.text : null}
        onAct={act}
        onClose={() => {
          setAsk(null);
          setFailed(null);
        }}
      />
    ),
  };
}
