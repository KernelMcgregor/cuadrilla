// What a chat's lead asks to do with Git or a pull request on your checkouts, before anything changes
// (docs/design/56): what it does in each repository, what is skipped and why, and the commands. You
// confirm it, cancel it, or give the pull request another title first. cuadrilla then does it
// (services/agentd/src/agentd/core/quick_actions.py), and the card leaves with its decision.

import { useState } from "react";

import { Badge } from "../design/Badge";
import { Button } from "../design/Button";
import { Icon, type IconName } from "../design/Icon";
import { answerPath } from "../inbox/inbox";
import type { DecisionView, QuickAction, QuickActionRepo } from "../tasks/state";

const ICONS: Record<string, IconName> = {
  commit: "commit",
  push: "push",
  create_branch: "branch",
  switch_branch: "branch",
  merge: "merge",
  merge_pull_request: "merge",
};
const NAMED = 5; // files, commits or pull requests listed of one repository

/** The decision's card; null: it is of another kind, or a newer service's that can't be read. */
export function quickActionOf(decision: DecisionView): QuickAction | null {
  const card = decision.kind === "quick_action" ? (decision.candidate as QuickAction | null) : null;
  return Array.isArray(card?.repos) && Array.isArray(card.commands) ? card : null;
}

export function QuickActionCard({
  decision,
  card,
  onAnswer = () => {},
}: {
  decision: DecisionView;
  card: QuickAction;
  onAnswer?(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState<string | null>(null);

  async function post(path: string, body: object): Promise<boolean> {
    setBusy(true);
    setError(null);
    onAnswer();
    try {
      await window.openfleet.agentd.call("POST", path, body);
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      return false;
    } finally {
      setBusy(false);
    }
  }
  const [answered, setAnswered] = useState(false);
  const answer = async (text: string) => setAnswered(await post(answerPath(decision.id), { answer: text, version: card.version }));
  const retitle = async (text: string) => {
    if (await post(`/api/decisions/${decision.id}/title`, { title: text })) setTitle(null);
  };
  const off = busy || answered;

  return (
    <section className="quick-action" aria-label={card.heading}>
      <header>
        <Icon name={ICONS[card.action] ?? "pull"} size="sm" />
        <strong>{card.heading}</strong>
        <Badge tone="waiting">needs your OK</Badge>
      </header>
      <div className="quick-action-body">
        <ul>
          {card.repos.map((repo, n) => (
            <Repo key={repo.name ?? n} repo={repo} />
          ))}
        </ul>
        {card.title !== null &&
          (title === null ? (
            <p className="quick-action-title">
              <span>Title</span> {card.title}
            </p>
          ) : (
            <form
              className="quick-action-title"
              onSubmit={(event) => {
                event.preventDefault();
                void retitle(title);
              }}
            >
              <label>
                <span>Title</span>
                <input autoFocus value={title} onChange={(event) => setTitle(event.target.value)} />
              </label>
              <Button type="submit" disabled={off || title.trim() === ""}>
                Save
              </Button>
              <Button variant="ghost" onClick={() => setTitle(null)}>
                Keep the old one
              </Button>
            </form>
          ))}
        {card.body && (
          <details>
            <summary>Description</summary>
            <pre>{card.body}</pre>
          </details>
        )}
        <pre className="quick-action-commands">{card.commands.join("\n")}</pre>
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer>
        <span className="about">{card.asks}</span>
        {card.title !== null && title === null && (
          <Button disabled={off} onClick={() => setTitle(card.title)}>
            Change the title
          </Button>
        )}
        <Button disabled={off} onClick={() => void answer("Cancel")}>
          Cancel
        </Button>
        <Button variant="primary" disabled={off || title !== null} onClick={() => void answer(card.confirm)}>
          {card.confirm}
        </Button>
      </footer>
    </section>
  );
}

const count = (n: number | null, what: string) => n !== null && `${n} ${what}${n === 1 ? "" : "s"}`;

function Repo({ repo }: { repo: QuickActionRepo }) {
  if (repo.skipped !== null) {
    return (
      <li data-skipped>
        <Icon name="remove" size="sm" />
        <span>
          <strong>{repo.name}</strong> is skipped: {repo.skipped}.
        </span>
      </li>
    );
  }
  const ends = [repo.source, repo.target].filter((end) => end !== null).join(" → ");
  const counts = [count(repo.commits, "commit"), count(repo.files, "file")].filter(Boolean).join(" · ");
  const more = repo.names.length - NAMED;
  return (
    <li>
      <Icon name="folder" size="sm" />
      {repo.name !== null && <strong className="repo">{repo.name}</strong>}
      <code>{ends}</code>
      {counts !== "" && <span className="about">{counts}</span>}
      {(repo.names.length > 0 || repo.notes.length > 0 || repo.checkout !== null) && (
        <ul>
          {repo.names.slice(0, NAMED).map((name) => (
            <li key={name}>{name}</li>
          ))}
          {more > 0 && <li>and {more} more</li>}
          {repo.notes.map((note) => (
            <li key={note} className="about">
              {note}
            </li>
          ))}
          {repo.checkout !== null && (
            <li className="about">
              changes the files in <code>{repo.checkout}</code>
            </li>
          )}
        </ul>
      )}
    </li>
  );
}
