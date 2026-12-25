// Try on an issue, a dialog of the workflow editor: a chat that runs the saved workflow on one of the
// folder's open issues, marked as a trial (core/chats.py in services/agentd). It works in its own
// worktree as any chat does, and its end checks the rules but merges, pushes and opens nothing
// (core/step_end.py); its agents set no issue's status, and the issue is not linked to it. Its
// run shows among the workflow's, with what the end would have done.

import { useEffect, useState } from "react";

import type { ListedIssue } from "../../main/trackers";
import { issueLabel } from "../../main/issueRules";
import { chatsPath, chatsChanged, problem } from "../chats/api";
import { Button } from "../design/Button";
import { Dialog } from "../design/Dialog";
import { Field } from "../design/Field";
import { issueId } from "../issues/issues";
import { withIssue } from "../issues/task";
import { useReveal } from "../layout/reveal";
import { selectAgent } from "../session/selection";

/** `unsaved`: why the workflow can't be tried as it stands, else null. */
export function TryOnIssue({
  project,
  workflow,
  unsaved,
  onClose,
}: {
  project: string;
  workflow: string;
  unsaved: string | null;
  onClose(): void;
}) {
  const reveal = useReveal();
  const [issues, setIssues] = useState<ListedIssue[] | null>(null);
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The folder's open issues, the last changed first.
  useEffect(() => {
    let current = true;
    const read = () =>
      Promise.resolve()
        .then(() => window.openfleet.issues.state())
        .then((tracked) => {
          if (!current) return;
          const open = tracked.issues
            .filter((each) => each.state === "open")
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
          setIssues(open);
        })
        .catch(() => current && setIssues([]));
    void read();
    let stop = () => {};
    try {
      stop = window.openfleet.issues.onChange(() => void read());
    } catch {
      // No trackers in this window.
    }
    return () => {
      current = false;
      stop();
    };
  }, []);

  const issue = issues?.find((each) => issueId(each) === picked) ?? null;

  async function start() {
    if (issue === null || unsaved !== null) return;
    setBusy(true);
    setError(null);
    try {
      const reply = (await window.openfleet.agentd.call("POST", chatsPath(project), {
        message: withIssue("", issue),
        workflow,
        trial: true,
      })) as { chat?: { id?: unknown } } | null;
      const id = reply?.chat?.id;
      if (typeof id !== "string") throw new Error("The service started no chat.");
      chatsChanged();
      onClose();
      selectAgent(id);
      reveal("chat");
    } catch (failure) {
      setError(problem(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title="Try on an issue" onClose={onClose}>
      <form
        className="try-on-issue"
        onSubmit={(event) => {
          event.preventDefault();
          void start();
        }}
      >
        {unsaved !== null ? (
          <p>{unsaved}</p>
        ) : issues !== null && issues.length === 0 ? (
          <p>This folder has no open issues to try it on.</p>
        ) : (
          <Field label="Issue" error={error}>
            <select
              value={picked}
              disabled={issues === null}
              onChange={(event) => setPicked(event.target.value)}
            >
              <option value="">{issues === null ? "Reading the issues…" : "Choose an issue"}</option>
              {(issues ?? []).map((each) => (
                <option key={issueId(each)} value={issueId(each)}>
                  {issueLabel(each.key, each.repo)} {each.title}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Button
          variant="primary"
          type="submit"
          disabled={busy || issue === null || unsaved !== null}
        >
          {busy ? "Starting…" : "Try"}
        </Button>
      </form>
    </Dialog>
  );
}
