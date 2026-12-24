// What a chat's menu asks before it acts: a new title, the day a snooze ends, or a yes to what
// the service wants confirmed (agents still at work, unmerged work, what a delete removes).

import { useEffect, useRef, useState, type FormEvent } from "react";

import { Button } from "../design/Button";
import { Dialog } from "../design/Dialog";
import { Field } from "../design/Field";
import { tomorrow, type ListedChat } from "./list";

export type Action = "done" | "working" | "snooze" | "rename" | "archive" | "delete" | "restore";

export type Ask = { chat: ListedChat } & (
  | { kind: "rename" }
  | { kind: "snooze" }
  /** `text`: what the service says it is about. */
  | { kind: "done" | "archive" | "delete"; text: string }
);

const TITLES: Record<Ask["kind"], string> = {
  rename: "Rename chat",
  snooze: "Snooze chat",
  done: "Mark done?",
  archive: "Archive chat?",
  delete: "Delete chat?",
};

export function ChatDialog({
  ask,
  error,
  onAct,
  onClose,
}: {
  ask: Ask;
  error: string | null;
  onAct(chat: ListedChat, action: Action, body: Record<string, unknown>): Promise<void>;
  onClose(): void;
}) {
  const { kind, chat } = ask;
  const [value, setValue] = useState(kind === "rename" ? chat.title : tomorrow());
  const [sending, setSending] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    if (kind === "rename") input.current?.select();
  }, [kind]);

  async function act(body: Record<string, unknown>) {
    setSending(true);
    await onAct(chat, kind, body);
    setSending(false);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void act(kind === "rename" ? { title: value.trim() } : { until: value });
  }

  // While it is being sent, the dialog stays: closing it would lose the service's answer.
  const close = () => {
    if (!sending) onClose();
  };
  const cancel = (
    <Button onClick={close} disabled={sending}>
      Cancel
    </Button>
  );
  const failed = error !== null && (
    <p className="error" role="alert">
      {error}
    </p>
  );

  return (
    <Dialog title={TITLES[kind]} onClose={close}>
      {ask.kind === "rename" || ask.kind === "snooze" ? (
        <form className="chat-dialog" onSubmit={submit}>
          {kind === "rename" ? (
            <Field label="Title">
              <input ref={input} value={value} onChange={(event) => setValue(event.target.value)} />
            </Field>
          ) : (
            <Field label="Until" hint="It comes back on this day, or when you send it a message.">
              <input
                ref={input}
                type="date"
                min={tomorrow()}
                value={value}
                onChange={(event) => setValue(event.target.value)}
              />
            </Field>
          )}
          {failed}
          <div className="buttons">
            {cancel}
            <Button variant="primary" type="submit" disabled={sending || value.trim() === ""}>
              {kind === "rename" ? "Rename" : "Snooze"}
            </Button>
          </div>
        </form>
      ) : (
        <div className="chat-dialog">
          <p className="chat-dialog-name">{chat.title}</p>
          <p>{asking(ask.text, ask.kind)}</p>
          {failed}
          <div className="buttons">
            {cancel}
            {kind === "done" ? (
              <>
                <Button disabled={sending} onClick={() => void act({ running: "stop" })}>
                  Stop them
                </Button>
                <Button
                  variant="primary"
                  disabled={sending}
                  onClick={() => void act({ running: "wait" })}
                >
                  Let them finish
                </Button>
              </>
            ) : (
              <Button
                variant="primary"
                disabled={sending}
                onClick={() => void act({ confirm: true })}
              >
                {kind === "archive" ? "Archive anyway" : "Delete"}
              </Button>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}

function asking(text: string, kind: "done" | "archive" | "delete"): string {
  if (kind === "delete") return text; // a sentence of its own
  const sentence = text.charAt(0).toUpperCase() + text.slice(1);
  return kind === "done"
    ? `${sentence}. Stop them, or let them finish and mark the chat done then?`
    : `${text}. Archiving keeps the branch and the record, and the worktree until its work is merged or pushed.`;
}
