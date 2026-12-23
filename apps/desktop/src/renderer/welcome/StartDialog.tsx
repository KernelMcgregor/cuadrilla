// What Clone repository… and New project ask before the system's picker: a URL, or a name and
// whether to use Git. When it fails, one line in the dialog says why, and what you typed stays.

import { useEffect, useRef, useState, type FormEvent } from "react";

import type { OpenResult } from "../../main/folders";
import { Button } from "../design/Button";
import { Dialog } from "../design/Dialog";
import { Field } from "../design/Field";

export type Start = "clone" | "create";

export function StartDialog({ kind, onClose }: { kind: Start; onClose(): void }) {
  const api = window.openfleet.folder;
  const [value, setValue] = useState("");
  const [withGit, setWithGit] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setWorking(true);
    setError(null);
    try {
      const result: OpenResult = await (kind === "clone"
        ? api.clone(value)
        : api.create(value, withGit));
      if (result.state === "opened") return onClose();
      if (result.state === "refused") setError(result.error);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
    setWorking(false);
  }

  // While it works, the dialog stays: closing it would lose the answer.
  const close = () => {
    if (!working) onClose();
  };

  return (
    <Dialog title={kind === "clone" ? "Clone repository" : "New project"} onClose={close}>
      <form className="start-dialog" onSubmit={(event) => void submit(event)}>
        <Field
          label={kind === "clone" ? "Repository URL" : "Name"}
          hint={
            kind === "clone"
              ? "Next, pick the folder to clone it into."
              : "Next, pick where to put it. The project's folder gets this name."
          }
          error={error}
        >
          <input
            ref={input}
            value={value}
            placeholder={kind === "clone" ? "https://github.com/owner/my-app.git" : "my-app"}
            spellCheck={false}
            autoCapitalize="off"
            readOnly={working}
            onChange={(event) => setValue(event.target.value)}
          />
        </Field>
        {kind === "create" && (
          <label className="start-dialog-git">
            <input
              type="checkbox"
              checked={withGit}
              disabled={working}
              onChange={(event) => setWithGit(event.target.checked)}
            />
            Use Git
          </label>
        )}
        {working && (
          <p role="status">
            {kind === "clone" ? "Cloning… A large repository takes a while." : "Creating…"}
          </p>
        )}
        <div className="buttons">
          <Button onClick={close} disabled={working}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={working || value.trim() === ""}>
            {kind === "clone" ? "Clone into…" : "Create in…"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
