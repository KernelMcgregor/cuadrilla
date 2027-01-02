// The Team tab's composer: one box with the agent it goes to, the message and Send. Enter sends
// it, as a turn of the agent's own, after any that runs; Shift+Enter starts a new line.

import { useEffect, useState, type FormEvent, type KeyboardEvent } from "react";

import { problem } from "../chats/api";
import { IconButton } from "../design/Button";
import { Menu } from "../design/Menu";
import { Dictation } from "../dictation/Dictation";
import { useDictated } from "../dictation/useDictated";
import { useDraft } from "../layout/drafts";

const ADD = "Add an agent that ";

export interface Taker {
  id: string;
  name: string;
}

export function MessageBox({
  to,
  takers,
  onTo,
  onSent,
  asking = false,
  onAsked,
}: {
  to: Taker;
  /** The agents that take a message. */
  takers: readonly Taker[];
  onTo(id: string): void;
  onSent(): void;
  /** Another agent is to be asked for, in words to finish; `onAsked` once they are there. */
  asking?: boolean;
  onAsked?(): void;
}) {
  const [text, setText] = useDraft(`message:${to.id}`, "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dictated = useDictated();
  const { box } = dictated;
  useEffect(() => setError(null), [to.id]);
  useEffect(() => {
    if (!asking) return;
    // What is written already stays.
    if (text === "") setText(ADD);
    box.current?.focus();
    onAsked?.();
  }, [asking]);

  async function send() {
    if (busy || dictated.dictating) return;
    if (text.trim() === "") return box.current?.focus();
    setBusy(true);
    setError(null);
    try {
      const path = `/api/agents/${encodeURIComponent(to.id)}/messages`;
      await window.openfleet.agentd.call("POST", path, { message: text.trim() });
      setText("");
      onSent();
    } catch (failure) {
      setError(problem(failure));
    } finally {
      setBusy(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Not the Enter that ends a word in an input method.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void send();
  }

  return (
    <div className="message-box">
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <form
        aria-label="Message one agent"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void send();
        }}
      >
        <Menu
          label="Send to"
          text={
            <>
              To: {to.name} <span className="opens" aria-hidden>▾</span>
            </>
          }
          items={takers.map((each) => [each.name, () => onTo(each.id), each.id === to.id])}
        />
        <textarea
          ref={box}
          aria-label={`Message to ${to.name}`}
          placeholder="Message this agent directly…"
          rows={1}
          value={text}
          readOnly={busy || dictated.writing}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <Dictation key={to.id} value={text} onChange={setText} {...dictated.mic} />
        <IconButton
          icon="send"
          label={`Send to ${to.name}`}
          variant="primary"
          type="submit"
          disabled={busy || dictated.dictating}
        />
      </form>
    </div>
  );
}
