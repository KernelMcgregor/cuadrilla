// Add note: an entry of your own, written by hand (`POST /api/memory/add`, core/memories.py). It
// shows beside the list, where the entry then shows.

import { useState, type FormEvent } from "react";

import { problem } from "../chats/api";
import { Button } from "../design/Button";
import { Field } from "../design/Field";
import { useDraft } from "../layout/drafts";
import { typeMeaning, TYPES, type MemoryEntry } from "./memory";

const PLACES = [
  ["project", "This project"],
  ["user", "All your projects"],
  ["private", "This project, only you"],
] as const;

export function AddNote({
  project,
  onClose,
  onAdded,
}: {
  project: string;
  onClose(): void;
  /** The entry as the service keeps it. */
  onAdded(entry: MemoryEntry): Promise<void>;
}) {
  // What you wrote stays while you look at something else.
  const [title, setTitle] = useDraft("add-note:title", "");
  const [body, setBody] = useDraft("add-note:body", "");
  const [type, setType] = useDraft<string>("add-note:type", TYPES[0][0]);
  // Not kept: the next note is for this project unless you say so again.
  const [scope, setScope] = useState<string>(PLACES[0][0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function clear() {
    setTitle("");
    setBody("");
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const { entry } = (await window.openfleet.agentd.call("POST", "/api/memory/add", {
        // The user memory is named without a project.
        project: scope === "user" ? null : project,
        scope,
        entry: { title, body, type },
      })) as { entry: MemoryEntry };
      clear();
      await onAdded(entry);
    } catch (failure) {
      setError(problem(failure));
      setBusy(false);
    }
  }

  return (
    <section className="memory-detail" aria-label="Add note">
      <h3>Add note</h3>
      <form className="memory-edit" aria-label="Add note" onSubmit={(event) => void add(event)}>
        <Field label="Title">
          <input
            value={title}
            autoFocus
            required
            onChange={(event) => setTitle(event.target.value)}
          />
        </Field>
        <Field label="Note">
          <textarea
            rows={6}
            value={body}
            required
            onChange={(event) => setBody(event.target.value)}
          />
        </Field>
        <Field label="Kind" about={typeMeaning(type)}>
          <select value={type} onChange={(event) => setType(event.target.value)}>
            {TYPES.map(([each, name]) => (
              <option key={each} value={each}>
                {name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Applies to">
          <select value={scope} onChange={(event) => setScope(event.target.value)}>
            {PLACES.map(([id, text]) => (
              <option key={id} value={id}>
                {text}
              </option>
            ))}
          </select>
        </Field>
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="memory-actions">
          <Button variant="primary" type="submit" disabled={busy}>
            Save note
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              clear();
              onClose();
            }}
          >
            Cancel
          </Button>
        </div>
      </form>
    </section>
  );
}
