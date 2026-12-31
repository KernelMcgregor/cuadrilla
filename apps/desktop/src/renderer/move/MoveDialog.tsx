// Asks before work moves between branches (#783): the commits, what will happen in each repository,
// the files that conflict, or why it can't be done. The commits of a branch can be picked one by one.
// One that conflicts goes on in Conflicts.

import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";

import { chatsChanged } from "../chats/api";
import { Button } from "../design/Button";
import { Dialog } from "../design/Dialog";
import { Icon } from "../design/Icon";
import { Markdown } from "../design/Markdown";
import { useShowConflicts } from "../layout/reveal";
import { gitChanged } from "../source/changed";
import { type Ask, actOf, failed, moveWork, type Plan, type Planned, readPlan, saysOf, titleOf } from "./move";

/** Opens the dialog for what a menu or a drag asked. */
export function useMove(project: string | null): { ask(ask: Ask): void; dialog: ReactNode } {
  const [asked, setAsked] = useState<Ask | null>(null);
  return {
    ask: setAsked,
    dialog: asked !== null && project !== null && (
      <MoveDialog project={project} ask={asked} onClose={() => setAsked(null)} />
    ),
  };
}

export function MoveDialog({ project, ask, onClose }: { project: string; ask: Ask; onClose(): void }) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A branch's commits, as first listed, and those left out.
  const [all, setAll] = useState<Planned["commits"] | null>(null);
  const [out, setOut] = useState<ReadonlySet<string>>(new Set());
  const showConflicts = useShowConflicts();
  const latest = useRef(0);

  const read = useCallback(
    async (commits?: string[]) => {
      const ticket = ++latest.current;
      try {
        const found = await readPlan(project, commits === undefined ? ask : { ...ask, commits });
        if (ticket !== latest.current) return;
        setPlan(found);
        setError(null);
        const [only, ...others] = found.repos;
        if (commits === undefined && ask.action === "cherry-pick" && ask.commits === undefined && others.length === 0) {
          // Those that are too many to list can't be picked by hand.
          setAll(only !== undefined && only.count === only.commits.length ? only.commits : null);
        }
      } catch (failure) {
        if (ticket === latest.current) setError(failed(failure));
      }
    },
    [project, ask],
  );
  useEffect(() => {
    void read();
    return () => void (latest.current += 1);
  }, [read]);

  const kept = (without: ReadonlySet<string>) => (all ?? []).flatMap(({ commit }) => (without.has(commit) ? [] : [commit]));
  const toggle = (commit: string) => {
    const next = new Set(out);
    if (!next.delete(commit)) next.add(commit);
    setOut(next);
    setPlan(null);
    const left = kept(next);
    if (left.length > 0) void read(next.size === 0 ? undefined : left);
    else latest.current += 1;
  };
  const picking = all !== null && all.length > 1;
  const none = picking && out.size === all.length;
  const able = none ? [] : (plan?.repos.filter(({ blocked }) => blocked === null) ?? []);
  const conflicts = able.some(({ files }) => files.length > 0);

  const acting = useRef(false);
  const act = async () => {
    if (acting.current) return;
    acting.current = true;
    setBusy(true);
    setError(null);
    try {
      const moved = await moveWork(project, out.size > 0 ? { ...ask, commits: kept(out) } : ask, able);
      const left = moved.find(({ files }) => files.length > 0);
      onClose();
      if (left !== undefined) showConflicts({ repo: left.name ?? undefined, chat: left.chat ?? undefined });
    } catch (failure) {
      const why = failed(failure);
      // What there is now, also when some of it was done.
      await read(out.size > 0 ? kept(out) : undefined);
      setError(why);
      setBusy(false);
      acting.current = false;
    } finally {
      gitChanged();
      chatsChanged();
    }
  };

  const name = actOf[ask.action];
  return (
    <Dialog title={titleOf(ask)} onClose={() => !busy && onClose()}>
      <form
        className="move"
        aria-busy={busy || (plan === null && error === null && !none)}
        onSubmit={(event) => {
          event.preventDefault();
          void act();
        }}
      >
        {picking && (
          <ul className="move-commits" aria-label="Commits to pick">
            {all.map(({ commit, subject }) => (
              <li key={commit}>
                <label>
                  <input
                    type="checkbox"
                    checked={!out.has(commit)}
                    disabled={busy}
                    onChange={() => toggle(commit)}
                  />
                  <code>{commit.slice(0, 7)}</code>
                  <span title={subject}>{subject}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
        {plan === null
          ? error === null && !none && <p className="quiet">Working out what it does…</p>
          : plan.repos.map((repo) => (
              <Repo key={repo.name ?? ""} ask={ask} changes={plan.changes} repo={repo} listed={!picking} />
            ))}
        {error !== null && (
          <p className="source-error" role="alert">
            <Markdown text={error} inline />
          </p>
        )}
        <div className="source-discard-actions">
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={busy || able.length === 0}>
            {conflicts ? `${name} and resolve` : name}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function Repo({ ask, changes, repo, listed }: { ask: Ask; changes: string; repo: Planned; listed: boolean }) {
  const more = repo.count - repo.commits.length;
  return (
    <section aria-label={repo.name ?? changes}>
      {repo.name !== null && (
        <h3>
          <Icon name="folder" size="sm" />
          {repo.name}
        </h3>
      )}
      {listed && repo.commits.length > 0 && (
        <ul className="move-commits" aria-label="Commits">
          {more > 0 && <li className="quiet">{more} older ones, and</li>}
          {repo.commits.map(({ commit, subject }) => (
            <li key={commit}>
              <code>{commit.slice(0, 7)}</code>
              <span title={subject}>{subject}</span>
            </li>
          ))}
        </ul>
      )}
      {repo.blocked !== null ? (
        <p className="source-error" role="alert">
          <Markdown text={capital(repo.blocked)} inline />
        </p>
      ) : (
        <p>
          <Markdown text={saysOf(ask, changes, repo).join(" ")} inline />
        </p>
      )}
      {repo.blocked === null && repo.files.length > 0 && (
        <div className="move-conflicts">
          <Icon name="warning" size="sm" />
          <div>
            <p>{repo.files.length === 1 ? "1 file conflicts:" : `${repo.files.length} files conflict:`}</p>
            <ul aria-label="Files that conflict">
              {repo.files.map((path) => (
                <li key={path}>
                  <code>{path}</code>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}

const capital = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
