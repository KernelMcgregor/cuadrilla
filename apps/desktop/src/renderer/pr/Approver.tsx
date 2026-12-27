// What the chat's workflow made of the pull request, before the comments of others: the verdict of
// the last step that gave one, in its own session, and why the workflow left the merge to you.

import { useEffect, useState } from "react";

import { chatPath } from "../chats/api";
import { Button } from "../design/Button";
import { Markdown } from "../design/Markdown";
import { asChatRun, type RunRow, type WorkflowRun } from "../workflows/runs";
import type { Merge } from "./Side";
import { Face } from "./Thread";

const words = (name: string) => {
  const text = name.replace(/[_-]+/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** The chat's workflow run, read again when `readKey` changes; null for none. */
export function useChatRun(project: string | null, chatId: string, readKey: string) {
  const [run, setRun] = useState<WorkflowRun | null>(null);
  useEffect(() => {
    if (project === null) return;
    let current = true;
    window.openfleet.agentd.call("GET", `${chatPath(project, chatId)}/steps`).then(
      (raw) => current && setRun(asChatRun(raw)),
      // Without a run view (an older agentd, a chat gone) there is no verdict to show.
      () => current && setRun(null),
    );
    return () => {
      current = false;
    };
  }, [project, chatId, readKey]);
  return run;
}

/** The last verdict a step's agent gave, and why the run's end waits for you. */
export function verdictOf(run: WorkflowRun): { row: RunRow; why: string | null } | null {
  const row = run.rows.findLast((each) => each.agent !== null && each.result !== null);
  if (row === undefined) return null;
  const end = run.rows.findLast((each) => each.block === null && each.position >= run.steps.length);
  return { row, why: end?.status === "waiting" ? end.why : null };
}

export function Approver({ run, merge }: { run: WorkflowRun; merge: Merge }) {
  const verdict = verdictOf(run);
  if (verdict === null) return null;
  const { row, why } = verdict;
  const name = words(row.agent!.role);
  return (
    <article className="pr-card" aria-label={`${name}'s verdict`}>
      <header>
        <Face name={name} kind="agent" />
        <span className="author">{name}</span>
        <span className="pr-chip">agent</span>
        <span className="where">separate session</span>
      </header>
      <p className="pr-verdict">
        <strong>{words(row.result!)}.</strong>
        {why !== null && (
          <>
            {" "}
            Escalated to you: <Markdown text={why} inline />
          </>
        )}
      </p>
      {why !== null && merge.can && !merge.asking && (
        <div className="pr-actions">
          <Button disabled={merge.draft || merge.busy} onClick={merge.ask}>
            Merge anyway
          </Button>
        </div>
      )}
    </article>
  );
}
