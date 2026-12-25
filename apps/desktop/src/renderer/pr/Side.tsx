// Beside a pull request's comments: its checks, with a failed one's log on demand; merging it, or
// asking its agents for changes; and the issues it closes. Merging is the user's alone, asked for
// twice, at the commit shown (ADR 0020).

import { useEffect, useRef, useState } from "react";

import type { Check } from "@openfleet/forge";

import type { PostResult, PullView } from "../../main/pullView";
import { Dot } from "../design/Badge";
import { Button } from "../design/Button";
import { Icon } from "../design/Icon";
import { CHECKS_TONE } from "../graph/GraphPanel";

const FAILED = new Set(["failure", "cancelled", "timed_out", "action_required"]);

/** A check's state as the Graph panel's dots name them. */
function checkState(check: Check): "passed" | "failed" | "pending" | "none" {
  if (check.conclusion !== undefined && FAILED.has(check.conclusion)) return "failed";
  if (check.status !== "completed") return "pending";
  return check.conclusion === "success" ? "passed" : "none";
}

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

/** `32s`, `3m 10s`, `1h 05m`. */
export function lasted(from: string | undefined, to: string | undefined): string | null {
  const seconds = Math.round((Date.parse(to ?? "") - Date.parse(from ?? "")) / 1000);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  const two = (value: number) => String(value).padStart(2, "0");
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${two(seconds % 60)}s`;
  return `${Math.floor(seconds / 3600)}h ${two(Math.floor((seconds % 3600) / 60))}m`;
}

/** What is said of a check at the end of its row. */
function sayOf(check: Check): string {
  const state = checkState(check);
  const words = (check.conclusion ?? check.status).replaceAll("_", " ");
  if (state === "failed") return words === "failure" ? "failed" : words;
  if (state === "pending") return check.summary ?? words;
  // A status that says something says more than the moment it took to post it.
  if (check.id.startsWith("status:") && check.summary) return check.summary;
  return lasted(check.startedAt, check.completedAt) ?? check.summary ?? words;
}

/** Those that failed first, those still to come last. */
const ORDER = { failed: 0, passed: 1, none: 1, pending: 2 };

export function Checks({
  agentId,
  repo,
  view,
}: {
  agentId: string;
  /** The repository the pull request is in, in a folder of several. */
  repo?: string;
  view: PullView;
}) {
  return (
    <section className="pr-side-card" aria-label="Checks">
      <h3>Checks</h3>
      {view.checks === null ? (
        <p className="error">The checks couldn't be read.</p>
      ) : view.checks.length === 0 ? (
        <p>No checks</p>
      ) : (
        <ul className="pr-checks">
          {view.checks
            .toSorted((a, b) => ORDER[checkState(a)] - ORDER[checkState(b)])
            .map((check) => (
            // A new head is a new row: a log read for an earlier commit is not kept.
            <CheckRow
              key={`${view.pull.headSha}:${check.id}`}
              agentId={agentId}
              repo={repo}
              check={check}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function CheckRow({ agentId, repo, check }: { agentId: string; repo?: string; check: Check }) {
  const [log, setLog] = useState<{ text: string; error: boolean } | null>(null);
  const [open, setOpen] = useState(false);
  const state = checkState(check);

  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (!next || log !== null) return;
    try {
      const result = await window.openfleet.git.checkLog(agentId, check.id, repo);
      setLog(result.ok ? { text: result.log, error: false } : { text: result.error, error: true });
    } catch (failure) {
      setLog({ text: message(failure), error: true });
    }
  };

  return (
    <li>
      <Dot
        tone={CHECKS_TONE[state]}
        role="img"
        aria-label={state === "none" ? "no result" : state}
      />
      <span className="name" title={check.name}>
        {check.name}
      </span>
      <span className="said" data-state={state} title={check.summary}>
        {sayOf(check)}
      </span>
      {state === "failed" && (
        <Button variant="ghost" onClick={() => void toggle()} aria-expanded={open}>
          {open ? "Hide log" : "Show log"}
        </Button>
      )}
      {open &&
        (log === null ? (
          <p className="pr-log-note">Reading the log…</p>
        ) : log.error ? (
          <p className="error">
            {log.text}
            {check.url && <span className="pr-url"> {check.url}</span>}
          </p>
        ) : (
          <pre className="pr-log" aria-label={`Log of ${check.name}`}>
            {log.text}
          </pre>
        ))}
    </li>
  );
}

/** The merge, asked for twice: `label` first, then what it does. */
export function useMerge(view: PullView, merge: () => Promise<PostResult>) {
  const { pull } = view;
  // Asked about these commits: new ones ask again.
  const [asked, setAsked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const asking = asked === pull.headSha;

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await merge();
      if (!result.ok) setError(result.error);
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
      setAsked(null);
    }
  };
  return {
    can: pull.state === "open",
    draft: pull.draft,
    asking,
    busy,
    error,
    ask: () => {
      setError(null);
      setAsked(pull.headSha);
    },
    cancel: () => setAsked(null),
    run: () => void run(),
  };
}

export type Merge = ReturnType<typeof useMerge>;

export function MergeButton({ view, merge }: { view: PullView; merge: Merge }) {
  const { sourceBranch, targetBranch } = view.pull;
  // The question takes the button's place, and the focus with it, there and back.
  const back = useRef(false);
  useEffect(() => {
    if (merge.asking) back.current = true;
  }, [merge.asking]);
  return (
    <>
      {merge.asking ? (
        <div className="pr-confirm" role="alert">
          <p>
            Merge <code>{sourceBranch}</code> into <code>{targetBranch}</code> on {view.host}?
          </p>
          <div className="pr-actions">
            <Button variant="primary" disabled={merge.busy} onClick={merge.run}>
              {merge.busy ? "Merging…" : "Merge"}
            </Button>
            <Button variant="ghost" autoFocus disabled={merge.busy} onClick={merge.cancel}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button
          variant="primary"
          className="pr-merge"
          autoFocus={back.current}
          disabled={merge.draft}
          title={merge.draft ? "It is a draft" : undefined}
          onClick={merge.ask}
        >
          <Icon name="source" size="sm" />
          Merge into {targetBranch}
        </Button>
      )}
      {merge.error !== null && (
        <p className="error" role="alert">
          {merge.error}
        </p>
      )}
    </>
  );
}

/** The issues its text closes: a host's by number, Linear's by identifier. */
export function Linked({ view }: { view: PullView }) {
  const { closes, state } = view.pull;
  if (closes.length === 0) return null;
  const host = view.kind === "github" ? "GitHub" : "GitLab";
  const when = state === "merged" ? "closed on merge" : "closes on merge";
  return (
    <section className="pr-side-card" aria-label="Linked">
      <h3>Linked</h3>
      <ul className="pr-linked">
        {closes.map((name) => (
          <li key={name}>
            {name.startsWith("#") ? `${host} issue ${name}` : `Linear ${name}`} · {when}
          </li>
        ))}
      </ul>
    </section>
  );
}
