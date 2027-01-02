// What a chat's lead asks to file or to change among the issues, before anything is posted
// (docs/design/67): where it goes, who can read it there, and the draft, which you can edit. You
// confirm it, cancel it, or file it and start a chat on it. cuadrilla then does it
// (services/agentd/src/agentd/core/issue_actions.py), and the card leaves with its decision.

import { useState } from "react";

import type { ListedIssue } from "../../main/trackers";
import { problem } from "../chats/api";
import { openNewChatAgain } from "../chats/newChatStore";
import { startOnIssue } from "../chats/start";
import { Badge } from "../design/Badge";
import { Button, IconButton } from "../design/Button";
import { Icon } from "../design/Icon";
import { Markdown } from "../design/Markdown";
import { Menu } from "../design/Menu";
import { answerPath } from "../inbox/inbox";
import { workflowFor } from "../issues/issues";
import { useDraft } from "../layout/drafts";
import { useReveal } from "../layout/reveal";
import { selectAgent } from "../session/selection";
import type { DecisionView, IssueAction, IssueDraft } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";

/** What you changed, over the lead's draft. */
type Edits = Partial<Pick<IssueAction, "title" | "body" | "labels" | "issues">>;

interface Filed {
  label: string;
  title: string;
  url: string | null;
  source: string;
  key: string;
  repo?: string;
}

/** The decision's card; null: it is of another kind, or a newer service's that can't be read. */
export function issueActionOf(decision: DecisionView): IssueAction | null {
  const card = decision.kind === "issue_action" ? (decision.candidate as IssueAction | null) : null;
  return card?.where && Array.isArray(card.labels) && Array.isArray(card.issues) ? card : null;
}

export function IssueCard({
  decision,
  card,
  onAnswer = () => {},
}: {
  decision: DecisionView;
  card: IssueAction;
  onAnswer?(): void;
}) {
  const { state } = useLiveState();
  const reveal = useReveal();
  const [edits, setEdits] = useDraft<Edits>(`issue:${decision.id}`, {});
  const [busy, setBusy] = useState(false);
  const [answered, setAnswered] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const project = state?.projects[0]?.name;
  const off = busy || answered;
  const shown = { ...card, ...edits };
  const change = (next: Edits) => setEdits((now) => ({ ...now, ...next }));
  const call = (path: string, body: object) => window.openfleet.agentd.call("POST", path, body);

  /** Answers the card, with what you changed kept first; its decision then. */
  async function answer(text: string, version: string): Promise<DecisionView | null> {
    const reply = (await call(answerPath(decision.id), { answer: text, version })) as {
      decision?: DecisionView;
    } | null;
    setAnswered(true);
    setEdits({});
    return reply?.decision ?? null;
  }

  async function confirm(thenChat = false) {
    let { version } = card;
    if (Object.keys(edits).length > 0) {
      const kept = (await call(`/api/decisions/${decision.id}/draft`, { ...edits, version })) as { version: string };
      version = kept.version;
    }
    const done = await answer(card.confirm, version);
    if (!thenChat || project === undefined) return;
    const [filed] = (done?.candidate as { done?: Filed[] } | null)?.done ?? [];
    if (filed === undefined) return; // the chat says why it failed
    // The card is gone by now, and can't say what fails.
    const on = await listed(filed, shown);
    try {
      selectAgent(await startOnIssue(project, on));
    } catch (failure) {
      openNewChatAgain(on, workflowFor(on), `${filed.label} is filed, but its chat didn’t start: ${problem(failure)}`);
    }
    reveal("chat");
  }

  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    onAnswer();
    try {
      await work();
    } catch (failure) {
      setError(problem(failure));
    } finally {
      setBusy(false);
    }
  }

  const { where, issue } = card;
  const local = where.source === "local";
  const known = where.labels;
  const empty = [shown, ...shown.issues].some(
    (each, n) => (n > 0 || card.title !== null) && (each.title ?? "").trim() === "",
  );
  const bodyless = card.body !== null && (shown.body ?? "").trim() === "";

  return (
    <section className="quick-action issue-draft" aria-label={card.heading}>
      <header>
        <Icon name="issues" size="sm" />
        <strong>{card.heading}</strong>
        <Badge tone="waiting">needs your OK</Badge>
      </header>
      <div className="quick-action-body">
        <div className="issue-draft-row">
          <span>Goes to</span>
          <span title={local ? undefined : where.at}>
            <Icon name={local || where.source === "linear" ? "issues" : "folder"} size="sm" />
            {local ? (
              where.host
            ) : (
              <>
                <strong>{where.name}</strong> on {where.host}
              </>
            )}{" "}
            {where.public && <Badge tone="waiting">public</Badge>}
          </span>
        </div>
        {issue && (
          <div className="issue-draft-row">
            <span>Issue</span>
            <span>
              {issue.label} {issue.title}
            </span>
          </div>
        )}
        <Draft draft={shown} has={card} known={known} off={off} labelled={labelled(card)} onChange={change} />
        {card.unlabel.length > 0 && (
          <div className="issue-draft-row">
            <span>Taken off</span>
            <span className="issue-draft-labels">
              {card.unlabel.map((name) => (
                <Badge key={name}>{name}</Badge>
              ))}
            </span>
          </div>
        )}
        {shown.issues.length > 0 && (
          <ol aria-label="Its issues">
            {shown.issues.map((each, n) => (
              <li key={n}>
                <details>
                  <summary>
                    {n + 1}. {each.title}
                    {each.blocked_by.length > 0 && (
                      <span className="about"> after {each.blocked_by.join(", ")}</span>
                    )}
                  </summary>
                  <Draft
                    draft={each}
                    has={card.issues[n]}
                    of={` of issue ${n + 1}`}
                    known={known}
                    off={off}
                    labelled
                    onChange={(next) =>
                      change({ issues: shown.issues.map((was, at) => (at === n ? { ...was, ...next } : was)) })
                    }
                  />
                </details>
              </li>
            ))}
          </ol>
        )}
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer>
        <span className="about" title={card.asks}>
          {local ? "It stays in this project." : "It’s posted as you."}
        </span>
        <Button disabled={off} onClick={() => void run(() => answer("Cancel", card.version))}>
          Cancel
        </Button>
        {card.action === "create" && card.issues.length === 0 && (
          <Button disabled={off || empty || bodyless || project === undefined} onClick={() => void run(() => confirm(true))}>
            {card.confirm} and start a chat
          </Button>
        )}
        <Button variant="primary" disabled={off || empty || bodyless} onClick={() => void run(() => confirm())}>
          {card.confirm}
        </Button>
      </footer>
    </section>
  );
}

const labelled = (card: IssueAction) =>
  card.action === "create" || card.action === "label" || card.labels.length > 0;

/** The issue that was filed, as the Issues view has it: what the draft says where it can't be read. */
async function listed(filed: Filed, draft: Edits): Promise<ListedIssue> {
  const source = filed.source as ListedIssue["source"];
  const now = new Date().toISOString();
  const read = await window.openfleet.issues.get(source, filed.key, filed.repo).catch(() => ({
    key: filed.key,
    title: filed.title,
    body: draft.body ?? "",
    state: "open" as const,
    status: null,
    labels: draft.labels ?? [],
    assignees: [],
    milestone: null,
    parent: null,
    subIssues: null,
    createdAt: now,
    updatedAt: now,
    url: filed.url,
  }));
  return { ...read, source, pending: false, ...(filed.repo !== undefined && { repo: filed.repo }) };
}

type Parts = Pick<IssueDraft, "labels"> & { title: string | null; body: string | null };

/** A title, a text and labels, each to edit where it stands. */
function Draft({
  draft,
  has,
  of = "",
  known,
  off,
  labelled,
  onChange,
}: {
  draft: Parts;
  /** The lead's own: what it leaves out isn't there to edit. */
  has: Parts;
  /** Which one it is, in the names of its parts. */
  of?: string;
  /** The labels there are; null: any can be given. */
  known: string[] | null;
  off: boolean;
  labelled: boolean;
  onChange(next: { title?: string; body?: string; labels?: string[] }): void;
}) {
  const [writing, setWriting] = useState(false);
  return (
    <>
      {has.title !== null && (
        <textarea
          className="issue-draft-title"
          aria-label={`Title${of}`}
          rows={1}
          value={draft.title ?? ""}
          disabled={off}
          // A title is one line.
          onKeyDown={(event) => event.key === "Enter" && event.preventDefault()}
          onChange={(event) => onChange({ title: event.target.value.replace(/\s*\n\s*/g, " ") })}
        />
      )}
      {has.body !== null &&
        (writing ? (
          <div className="issue-draft-text">
            <textarea
              autoFocus
              aria-label={`Text${of}`}
              value={draft.body ?? ""}
              disabled={off}
              onChange={(event) => onChange({ body: event.target.value })}
            />
            <Button onClick={() => setWriting(false)}>Done</Button>
          </div>
        ) : (
          <div
            className="issue-draft-text"
            onClick={(event) => {
              const on = event.target as HTMLElement;
              if (!off && !on.closest("a, button") && !window.getSelection()?.toString()) setWriting(true);
            }}
          >
            {(draft.body ?? "") === "" ? <span className="about">No text</span> : <Markdown text={draft.body ?? ""} whole />}
            <IconButton icon="rename" label={`Edit the text${of}`} disabled={off} onClick={() => setWriting(true)} />
          </div>
        ))}
      {labelled && (
        <Labels of={of} names={draft.labels} known={known} off={off} onChange={(labels) => onChange({ labels })} />
      )}
    </>
  );
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function Labels({
  of,
  names,
  known,
  off,
  onChange,
}: {
  of: string;
  names: string[];
  known: string[] | null;
  off: boolean;
  onChange(names: string[]): void;
}) {
  /** The names as you type them; null: you don't. */
  const [typed, setTyped] = useState<string | null>(null);
  const label = `Change the labels${of}`;
  return (
    <div className="issue-draft-row">
      <span>Labels</span>
      {typed !== null ? (
        <input
          autoFocus
          aria-label={`Labels${of}, with commas between`}
          value={typed}
          disabled={off}
          onChange={(event) => {
            setTyped(event.target.value);
            onChange([...new Set(event.target.value.split(",").map((each) => each.trim()).filter(Boolean))]);
          }}
          onBlur={() => setTyped(null)}
          onKeyDown={(event) => event.key === "Enter" && setTyped(null)}
        />
      ) : (
        <span className="issue-draft-labels">
          {names.map((name) => (
            <Badge key={name}>{name}</Badge>
          ))}
          {known === null ? (
            <IconButton icon="add" label={label} disabled={off} onClick={() => setTyped(names.join(", "))} />
          ) : (
            known.length > 0 && (
              <Menu
                label={label}
                icon="add"
                over
                disabled={off}
                items={known.map((name) => {
                  const on = names.some((each) => same(each, name));
                  return [name, () => onChange(on ? names.filter((each) => !same(each, name)) : [...names, name]), on];
                })}
              />
            )
          )}
        </span>
      )}
    </div>
  );
}
