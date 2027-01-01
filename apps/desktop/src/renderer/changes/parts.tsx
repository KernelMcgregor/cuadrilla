// What both looks of the Changes tab draw with: a file's facts, the lines of a diff that can be
// commented on, and the message that goes to an agent.

import { useCallback, useRef, useState } from "react";

import type { DiffLine } from "../../main/diff";
import { problem } from "../chats/api";
import { Badge } from "../design/Badge";
import { Button } from "../design/Button";
import { Counts } from "../design/Counts";
import { DiffTable } from "../design/DiffTable";
import { Dictation } from "../dictation/Dictation";
import { useDictated } from "../dictation/useDictated";
import { lineKey, lineMessage, lineNumber } from "./ask";
import type { ChangedFile } from "./changes";

const STATUS: Record<string, string> = { D: "deleted", T: "type changed" };

export function Meta({ file }: { file: ChangedFile }) {
  return (
    <>
      {file.submodule && <Badge>submodule</Badge>}
      {STATUS[file.status] && <Badge>{STATUS[file.status]}</Badge>}
      {file.binary ? (
        <Badge>binary</Badge>
      ) : file.too_large ? (
        <Badge>large</Badge>
      ) : (
        file.added !== null &&
        file.removed !== null && <Counts added={file.added} removed={file.removed} />
      )}
    </>
  );
}

/** Lines of a diff, each of which can be commented on. */
export function Lines({
  label,
  path,
  lines,
  send,
  split,
  grows,
}: {
  label: string;
  path: string;
  lines: readonly DiffLine[];
  send: Send;
  split: boolean;
  /** Read again while agents write the file (DiffTable). */
  grows?: boolean;
}) {
  // The line being commented on, by its key, and the comment.
  const [note, setNote] = useState<{ key: string; draft: string } | null>(null);
  return (
    <DiffTable
      label={label}
      lines={lines}
      split={split}
      grows={grows}
      onPick={(line) =>
        setNote((last) => (last?.key === lineKey(line) ? null : { key: lineKey(line), draft: "" }))
      }
      under={(line, index) =>
        note?.key === lineKey(line) && (
          <SendForm
            label={`Your comment on line ${lineNumber(line)}`}
            about={`on line ${lineNumber(line)}`}
            to={send.to}
            draft={note.draft}
            busy={send.busy}
            onDraft={(draft) => setNote({ ...note, draft })}
            onCancel={() => setNote(null)}
            onSend={() =>
              void send.send(lineMessage(path, lines, index, note.draft)).then((sent) => {
                if (sent) setNote(null);
              })
            }
          />
        )
      }
    />
  );
}

export interface Send {
  /** The name of the agent it goes to. */
  to: string;
  busy: boolean;
  /** Why the last message was not sent. */
  error: string | null;
  /** Whether it was sent. */
  send(message: string): Promise<boolean>;
  /** Clear `error`. */
  forget(): void;
}

/** Messages to the agent the file is of. */
export function useSend(owner: string, to: string): Send {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const working = useRef(false);
  async function send(message: string) {
    if (working.current) return false;
    working.current = true;
    setBusy(true);
    setError(null);
    try {
      const path = `/api/agents/${encodeURIComponent(owner)}/messages`;
      await window.openfleet.agentd.call("POST", path, { message });
      return true;
    } catch (failure) {
      setError(problem(failure));
      return false;
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  const forget = useCallback(() => setError(null), []);
  return { to, busy, error, send, forget };
}

/** A message to write and send: a change asked of a file, or a comment on a line. */
export function SendForm({
  label,
  about,
  to,
  draft,
  busy,
  onDraft,
  onSend,
  onCancel,
}: {
  label: string;
  /** What it is on, after "You": "on line 49". */
  about: string;
  to: string;
  draft: string;
  busy: boolean;
  onDraft(draft: string): void;
  onSend(): void;
  onCancel(): void;
}) {
  const dictated = useDictated();
  return (
    <form
      className="changes-ask"
      onSubmit={(event) => {
        event.preventDefault();
        if (!dictated.dictating) onSend();
      }}
    >
      <span className="changes-about">You · {about}</span>
      <textarea
        aria-label={label}
        rows={1}
        value={draft}
        ref={dictated.box}
        disabled={busy}
        readOnly={dictated.writing}
        autoFocus
        onChange={(event) => onDraft(event.target.value)}
      />
      <span className="changes-send">
        <Button type="submit" variant="primary" disabled={busy || dictated.dictating || draft.trim() === ""}>
          Send to {to}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Dictation value={draft} onChange={onDraft} {...dictated.mic} />
      </span>
    </form>
  );
}
