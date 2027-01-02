// The foot of Source control's sidebar: the open pull requests with what they wait for. A chat's
// pull request opens that chat's Pull request tab; any other opens as a new chat: its head is
// fetched into a local branch (src/main/pullChat.ts), and New chat opens on that branch. Why the
// pull requests can't be read shows in their own section, with Sign in when that is what is
// missing (forge/SignIn.tsx).

import { type ReactNode, useCallback, useEffect, useState } from "react";

import type { PullSummary, PullsResult } from "../../main/forge";
import { IconButton } from "../design/Button";
import { ReleaseButton } from "../flow/ReleaseButton";
import { ForgeProblem } from "../forge/SignIn";
import { useReveal } from "../layout/reveal";
import { selectAgent } from "../session/selection";
import { type AgentView, childRepos, type LiveState } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import { CHECKS, reviewOf } from "./BranchFacts";
import { useGitChanges } from "./changed";
import { failure } from "./runs";

/** The folder's open pull requests, of each of its repositories. */
export function Pulls({
  state,
  repos,
  pulls,
  onRead,
  onNew,
  onStartChat,
}: {
  state: LiveState | null;
  /** The names of several; [undefined]: the folder's own. */
  repos: readonly (string | undefined)[];
  pulls: AllPulls;
  /** Reads them again, after a sign-in. */
  onRead(): void;
  /** Opens New pull request (NewPull.tsx), in the repository. */
  onNew(repo?: string): void;
  /** `repo`: the repository the branch is in, in a folder that only holds some. */
  onStartChat(branch: string, repo?: string): void;
}) {
  const project = state?.projects[0] ?? null;
  const { starts } = useLiveState();
  const reveal = useReveal();
  if (project === null || (project.git === false && childRepos(project).length === 0)) return null;
  const archived = new Set(state?.archived ?? []);
  const leads = project.agents.filter((agent) => agent.parent_id === null && !archived.has(agent.id));
  const lists = repos.map((repo) => (
    <PullList
      key={repo ?? ""}
      title={repos.length > 1 ? `Pull requests of ${repo}` : "Pull requests"}
      pulls={pulls[repo ?? ""] ?? null}
      onRead={onRead}
      onNew={() => onNew(repo)}
      newLabel={repo === undefined ? "New pull request" : `New pull request in ${repo}`}
      quiet={repo !== undefined}
      row={(pull) => (
        <PullRow
          key={pull.number}
          pull={pull}
          project={project.name}
          repo={repo}
          lead={leads.find((lead) => branchOf(lead, repo) === pull.branch)}
          onOpen={(lead) => {
            selectAgent(lead.id);
            reveal("pr");
          }}
          onStartChat={onStartChat}
        />
      )}
    />
  ));
  return (
    <>
      <ReleaseButton project={project.name} starts={starts} />
      {lists}
    </>
  );
}

/** The chat's branch in the repository; null: it changed nothing there. */
const branchOf = (lead: AgentView, repo: string | undefined): string | null =>
  repo === undefined
    ? lead.branch || null
    : (lead.repos?.find((each) => each.name === repo && each.changed)?.branch ?? null);

function PullList({
  title,
  pulls,
  onRead,
  onNew,
  newLabel,
  row,
  quiet = false,
}: {
  title: string;
  pulls: PullsResult | null;
  onRead(): void;
  onNew(): void;
  newLabel: string;
  row(pull: PullSummary): ReactNode;
  /** Nothing while there are none. */
  quiet?: boolean;
}) {
  // The newest first.
  const list = pulls?.ok ? pulls.pulls.toSorted((a, b) => b.number - a.number) : [];
  if (quiet && (pulls === null || pulls.ok) && list.length === 0) return null;
  return (
    <section className="source-list" aria-label={title}>
      <div className="source-pulls-head">
        <h3>{title}</h3>
        <IconButton icon="add" label={newLabel} onClick={onNew} />
      </div>
      {pulls === null ? (
        <p className="source-line placeholder">Reading the pull requests…</p>
      ) : !pulls.ok ? (
        <ForgeProblem className="source-line" message={pulls.error} onSignedIn={onRead} />
      ) : list.length === 0 ? (
        <p className="source-line">No open pull requests</p>
      ) : (
        <ul>{list.map(row)}</ul>
      )}
    </section>
  );
}

/** What the pull request waits for: you, if a comment does, else its checks, else its review. */
function waitsFor(pull: PullSummary): string {
  const review = reviewOf(pull);
  const isSettled = pull.checks === "passed" || pull.checks === "none";
  if (review !== null && (pull.unresolved || pull.draft || isSettled)) return review;
  return CHECKS[pull.checks];
}

function PullFacts({ pull }: { pull: PullSummary }) {
  return (
    <>
      <span className="title">
        #{pull.number} {pull.title}
      </span>
      <span className="fact">{waitsFor(pull)}</span>
    </>
  );
}

function PullRow({
  pull,
  project,
  repo,
  lead,
  onOpen,
  onStartChat,
}: {
  pull: PullSummary;
  project: string;
  repo?: string;
  lead: AgentView | undefined;
  onOpen(lead: AgentView): void;
  onStartChat(branch: string, repo?: string): void;
}) {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const openAsChat = async () => {
    setOpening(true);
    setError(null);
    try {
      const result = await window.openfleet.git.openPull(project, pull.number, repo);
      if (result.ok) onStartChat(result.branch, repo);
      else setError(result.error);
    } catch (failed) {
      setError(failure(failed));
    } finally {
      setOpening(false);
    }
  };
  return (
    <li className="source-pull" aria-label={`#${pull.number} ${pull.title}`}>
      <button
        type="button"
        className="row"
        disabled={opening}
        title={lead === undefined ? `Open #${pull.number} as a chat` : pull.title}
        onClick={() => (lead === undefined ? void openAsChat() : onOpen(lead))}
      >
        <PullFacts pull={pull} />
      </button>
      {error !== null && (
        <p className="source-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

/** What was last read of each repository's, by its name ("": the folder's own). */
export type AllPulls = Partial<Record<string, PullsResult>>;

/** The open pull requests of the project's repositories, read again when one changes on the host,
 *  and a way to read them again (after a sign-in). */
export function useAllPulls(
  project: string | null,
  repos: readonly (string | undefined)[],
): [AllPulls, () => void] {
  const [pulls, setPulls] = useState<AllPulls>({});
  const [asked, setAsked] = useState(0);
  const changes = useGitChanges();
  const names = JSON.stringify(repos.map((repo) => repo ?? null));
  useEffect(() => {
    if (project === null) return;
    let gone = false;
    const load = (quiet: boolean) => {
      for (const name of JSON.parse(names) as (string | null)[]) {
        window.openfleet.git
          .pulls(project, name ?? undefined)
          // A later failure nobody asked for leaves what is shown.
          .then(
            (result) =>
              !gone && (result.ok || !quiet) && setPulls((all) => ({ ...all, [name ?? ""]: result })),
          )
          .catch(() => {});
      }
    };
    load(false);
    const stop = window.openfleet.git.onPullsChanged(() => load(true));
    return () => {
      gone = true;
      stop();
    };
  }, [project, names, changes, asked]);
  return [pulls, useCallback(() => setAsked((n) => n + 1), [])];
}

/** The same of one repository. */
export function usePulls(project: string | null, repo?: string): [PullsResult | null, () => void] {
  const [pulls, read] = useAllPulls(project, [repo]);
  return [pulls[repo ?? ""] ?? null, read];
}
