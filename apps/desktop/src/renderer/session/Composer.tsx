// The Session panel's composer: a message to the agent, queued for its next turn (agentd's
// inbox, which starts no turn) or sent now (a turn of its own, after any that runs).

import { useState, type FormEvent, type KeyboardEvent } from "react";

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

export function Composer({
  agentId,
  agentName,
  onSent,
}: {
  agentId: string;
  agentName: string;
  onSent(): void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const empty = text.trim() === "";

  async function send(route: "inbox" | "messages") {
    if (empty || busy) return;
    setBusy(true);
    setError(null);
    try {
      const path = `/api/agents/${encodeURIComponent(agentId)}/${route}`;
      await window.openfleet.agentd.call("POST", path, { message: text.trim() });
      setText("");
      onSent();
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void send("messages");
    }
  }

  return (
    <form
      className="composer"
      aria-label="Composer"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void send("messages");
      }}
    >
      <textarea
        aria-label={`Message to ${agentName}`}
        placeholder="Queue for its next turn, or send now (⌘↩)"
        rows={3}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="composer-bar">
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button type="button" disabled={empty || busy} onClick={() => void send("inbox")}>
          Queue
        </button>
        <button type="submit" disabled={empty || busy}>
          Send now
        </button>
      </div>
    </form>
  );
}
