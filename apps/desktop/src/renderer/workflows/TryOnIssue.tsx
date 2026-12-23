// Try on an issue, under the workflow editor: a chat that runs the saved workflow on one of the
// folder's open issues, marked as a trial (core/chats.py in services/agentd). It works in its own
// worktree as any chat does, and its end checks the rules but merges, pushes and opens nothing
// (core/step_end.py); its agents set no issue's status, and the issue is not linked to it. Its
// run shows in the run history below, with what the end would have done.

import { useEffect, useState } from "react";

import type { ListedIssue } from "../../main/trackers";
import { issueLabel } from "../../main/issueRules";
import { chatsPath, chatsChanged, problem } from "../chats/api";
import { Button } from "../design/Button";
import { withIssue } from "../issues/task";
import { useReveal } from "../layout/reveal";
import { selectAgent } from "../session/selection";

const keyOf = (issue: ListedIssue) => `${issue.source}:${issue.key}`;

/** `unsaved`: why the workflow can't be tried as it stands, else null. */
export function TryOnIssue({
  project,
  workflow,
  unsaved,
}: {
  project: string;
  workflow: string;
  unsaved: string | null;
}) {
  const reveal = useReveal();
  const [issues, setIssues] = useState<ListedIssue[] | null>(null);
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState<string | null>(null);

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

  useEffect(() => setStarted(null), [workflow, project]);

  const issue = issues?.find((each) => keyOf(each) === picked) ?? null;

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
      setStarted(id);
      chatsChanged();
    } catch (failure) {
      setError(problem(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="try-on-issue" aria-label="Try on an issue">
      <h4>Try on an issue</h4>
      <p className="hint">
        Runs this workflow on a real issue in a chat of its own, in a throwaway worktree. It
        stops before any end that would merge or open a pull request, and says what it would
        have done; nothing is pushed, and the issue is left as it is. Delete the chat to remove
        its worktree.
      </p>
      {issues !== null && issues.length === 0 ? (
        <p className="placeholder">This folder has no open issues to try it on.</p>
      ) : (
        <div className="try-row">
          <label>
            Issue
            <select
              value={picked}
              disabled={issues === null}
              onChange={(event) => setPicked(event.target.value)}
            >
              <option value="">{issues === null ? "Reading the issues…" : "Choose an issue"}</option>
              {(issues ?? []).map((each) => (
                <option key={keyOf(each)} value={keyOf(each)}>
                  {issueLabel(each.key)} {each.title}
                </option>
              ))}
            </select>
          </label>
          <Button
            variant="primary"
            disabled={busy || issue === null || unsaved !== null}
            onClick={() => void start()}
          >
            Try
          </Button>
          {unsaved !== null && <span className="hint">{unsaved}</span>}
        </div>
      )}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {started !== null && (
        <p className="notice" role="status">
          The trial started; its run is below.{" "}
          <Button
            variant="ghost"
            onClick={() => {
              selectAgent(started);
              reveal("chat");
            }}
          >
            Open the chat
          </Button>
        </p>
      )}
    </section>
  );
}
