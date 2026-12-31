// Your checkout, the first section of Source control's sidebar: in each repository of the folder its
// branch (Branch.tsx), the uncommitted changes to stage, discard and commit (Changes.tsx), the
// stashes, and in a folder that is one repository the commits to push and to pull.

import { useLayoutEffect } from "react";

import type { SourceCommit, SourceState } from "../../main/source";
import { Icon } from "../design/Icon";
import { useDraft } from "../layout/drafts";
import type { LiveState } from "../tasks/state";
import { Branch } from "./Branch";
import { Changes, type Picked } from "./Changes";
import { usePolled } from "./polled";
import { UNREADABLE } from "./Repos";
import { IDLE, type Run, type RunIn } from "./runs";
import { count, RepoGroup, Section } from "./Section";
import { Stashes } from "./Stashes";

/** What was last read of each repository, by its name ("": the folder's own); null: it has no
 *  Git, or Git can't read it. */
export type Seen = Partial<Record<string, SourceState | null>>;

export const YOURS = "Your checkout";

export function Checkout({
  state,
  repos,
  seen,
  onSeen,
  runs,
  onRun,
  picked,
  onPick,
  onConflicts,
  from,
  onCommitTo,
  unreadable,
}: {
  state: LiveState | null;
  /** The names of several; [undefined]: the folder's own. */
  repos: readonly (string | undefined)[];
  seen: Seen;
  /** One was read; keep it the same between renders. */
  onSeen(repo: string, source: SourceState | null): void;
  runs: Partial<Record<string, Run>>;
  onRun: RunIn;
  /** The file of it that is open beside the sidebar. */
  picked: (Picked & { repo?: string }) | null;
  onPick(file: Picked, repo?: string): void;
  onConflicts(repo?: string, path?: string): void;
  /** The chat a file of the folder came from, by its path from the folder. */
  from(path: string): string | undefined;
  /** Shows your checkout alone, to push a commit or make it on another branch. */
  onCommitTo(): void;
  /** Git can't read the folder's own repository, though there is one. */
  unreadable: boolean;
}) {
  const [open, setOpen] = useDraft("source:open:yours", true);
  const read = repos.flatMap((repo) => seen[repo ?? ""] ?? []);
  const changes = read.reduce((sum, source) => sum + source.changes.length, 0);
  const about = repos.flatMap((repo) => {
    const source = seen[repo ?? ""];
    if (!source) return [];
    const branch = source.branch ?? source.head ?? "no commit";
    return [repo === undefined ? branch : `${repo} ${branch}`];
  });
  return (
    <Section
      title={YOURS}
      mark={<Icon name="you" size="sm" />}
      about={about.join(" · ")}
      counts={read.length === 0 ? "" : changes === 0 ? "no changes" : count(changes, "change")}
      open={open}
      onFold={setOpen}
      keep
    >
      {repos.map((repo) => (
        <Repo
          key={repo ?? ""}
          state={state}
          repo={repo}
          repos={repos}
          onCommitTo={onCommitTo}
          onSeen={onSeen}
          run={runs[repo ?? ""] ?? IDLE}
          onRun={onRun}
          picked={picked !== null && picked.repo === repo ? picked : null}
          onPick={(file) => onPick(file, repo)}
          onConflicts={(path) => onConflicts(repo, path)}
          from={(path) => from(repo === undefined ? path : `${repo}/${path}`)}
          unreadable={repo !== undefined || unreadable}
        />
      ))}
    </Section>
  );
}

function Repo({
  state,
  repo,
  repos,
  onCommitTo,
  onSeen,
  run,
  onRun,
  picked,
  onPick,
  onConflicts,
  from,
  unreadable,
}: {
  state: LiveState | null;
  repo?: string;
  repos: readonly (string | undefined)[];
  onCommitTo(): void;
  onSeen(repo: string, source: SourceState | null): void;
  run: Run;
  onRun: RunIn;
  picked: Picked | null;
  onPick(file: Picked): void;
  onConflicts(path?: string): void;
  from(path: string): string | undefined;
  unreadable: boolean;
}) {
  const source = usePolled(state, () => window.openfleet.git.source(repo));
  // Before it is drawn: the buttons and the counts are of the same read as the branch.
  useLayoutEffect(() => {
    if (source !== undefined) onSeen(repo ?? "", source);
  }, [repo, source, onSeen]);
  const several = repo !== undefined;
  if (source === undefined || source === null) {
    return (
      <RepoGroup repo={repo}>
        {source === undefined ? (
          <p className="source-line placeholder">Reading Git…</p>
        ) : (
          unreadable && (
            <p className="source-error" role="alert">
              {UNREADABLE}.
            </p>
          )
        )}
      </RepoGroup>
    );
  }
  return (
    <RepoGroup
      repo={repo}
      branch={<Branch source={source} state={state} repo={repo} repos={repos} run={run} onRun={onRun} />}
    >
      <Changes
        place={{ repo }}
        changes={source.changes}
        run={run}
        onRun={onRun}
        picked={picked}
        onPick={onPick}
        onConflicts={onConflicts}
        from={from}
        onCommitTo={onCommitTo}
      />
      {source.changes.length === 0 && !several && (
        <p className="source-line placeholder">No uncommitted changes</p>
      )}
      <Stashes repo={repo} stashes={source.stashes} run={run} onRun={onRun} />
      {/* Among several, the branch says how many there are. */}
      {!several && (
        <>
          <Commits title="To push" commits={source.toPush} many={source.ahead} />
          <Commits title="To pull" commits={source.toPull} many={source.behind} />
        </>
      )}
    </RepoGroup>
  );
}

/** The commits on one side; nothing while there are none. */
function Commits({
  title,
  commits,
  many,
}: {
  title: string;
  commits: SourceCommit[];
  /** How many there are; null without an upstream to count from. */
  many: number | null;
}) {
  if (!many) return null;
  return (
    <section className="source-list" aria-label={title}>
      <h3>{title}</h3>
      <ul>
        {commits.map(({ hash, message, author }) => (
          <li key={hash} className="row" title={`${message} · ${author}`}>
            <code>{hash.slice(0, 7)}</code>
            <span className="fact">{message}</span>
          </li>
        ))}
        {many > commits.length && (
          <li className="row placeholder">and {many - commits.length} more</li>
        )}
      </ul>
    </section>
  );
}
