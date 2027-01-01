// A commit's message: its subject, one line, and its body, which says why. The box where you write
// one, in the Changes tab and in Source control, as docs/design/34-commit-choose.png draws it.

import type { ClipboardEvent } from "react";

export interface Message {
  subject: string;
  body: string;
}

export const NO_MESSAGE: Message = { subject: "", body: "" };

/** As git reads one: the subject is every line up to the first blank one. */
export function splitMessage(message: string): Message {
  const [, first, rest = ""] = /^([\s\S]*?)(?:\n[ \t]*\n([\s\S]*))?$/.exec(message.trim())!;
  return { subject: first.split("\n").map((line) => line.trim()).join(" "), body: rest.trim() };
}

export const joinMessage = ({ subject, body }: Message): string =>
  [subject.trim(), body.trim()].filter(Boolean).join("\n\n");

export function MessageBox({
  message,
  onChange,
  placeholder = "Message",
  about = "Description",
  disabled = false,
}: {
  message: Message;
  onChange(message: Message): void;
  placeholder?: string;
  /** What the description's box says while it is empty. */
  about?: string;
  disabled?: boolean;
}) {
  const { subject, body } = message;
  /** A whole message pasted into the subject's line, which would run its lines together. */
  const paste = (event: ClipboardEvent<HTMLInputElement>) => {
    const { selectionStart, selectionEnd, value } = event.currentTarget;
    const pasted = event.clipboardData.getData("text").replace(/\r\n?/g, "\n").trim();
    const end = pasted.indexOf("\n");
    if (end === -1) return;
    event.preventDefault();
    const before = value.slice(0, selectionStart ?? value.length);
    const after = value.slice(selectionEnd ?? value.length);
    const rest = pasted.slice(end).trim();
    onChange({
      subject: before + pasted.slice(0, end).trimEnd() + after,
      body: body.trim() === "" ? rest : `${rest}\n\n${body}`,
    });
  };
  return (
    <div className="commit-message">
      <input
        aria-label="Commit message"
        placeholder={placeholder}
        value={subject}
        disabled={disabled}
        onChange={(event) => onChange({ subject: event.target.value, body })}
        onPaste={paste}
      />
      <textarea
        aria-label="Commit description"
        placeholder={about}
        rows={1}
        value={body}
        disabled={disabled}
        onChange={(event) => onChange({ subject, body: event.target.value })}
      />
    </div>
  );
}
