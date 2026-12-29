// The foot of Source control's sidebar: each chat's branch with where the chat is and a menu that
// shows its worktree in the Finder, and the open pull requests with what they wait for. A chat's
// pull request opens that chat's Pull request tab; any other opens as a new chat: its head is
// fetched into a local branch (src/main/pullChat.ts), and New chat opens on that branch. Why the
// pull requests can't be read shows in their own section, with Sign in when that is what is
// missing (forge/SignIn.tsx).

import { type ReactNode, useCallback, useEffect, useState } from "react";

import type { PullSummary, PullsResult } from "../../main/forge";
import { groupChats, type ListedChat, stateOf } from "../chats/list";
import { useChatRows } from "../chats/open";
import { readChats, useChatChanges } from "../chats/api";
import { Rows } from "../design/List";
import { ForgeProblem } from "../forge/SignIn";
import { Menu } from "../design/Menu";
import { useReveal } from "../layout/reveal";
import { mac } from "../palette/keys";
import { selectAgent } from "../session/selection";
import { type AgentView, childRepos, type DecisionView, type LiveState } from "../tasks/state";
import { statusOf } from "../tasks/tree";
import { chatName } from "../team/team";
import { CHECKS, reviewOf } from "./BranchFacts";
import { useGitChanges } from "./changed";
import { failure } from "./runs";
import { shortBranch } from "./shortBranch";

const WORKTREE = mac() ? "Show worktree in Finder" : "Show worktree in its folder";

/** One fact of the chat, the one that asks most of you: its plan, its review, its pull request. */
function whereIs(
  chat: ListedChat | undefined,
  lead: AgentView,
  pull: PullSummary | undefined,
  decisions: readonly DecisionView[],
): string {
  const number = pull !== undefined ? `PR #${pull.number}` : null;
  if (chat === undefined) return number ?? statusOf(lead);
  const plan = decisions.some((each) => each.agent_id === lead.id && each.kind === "plan");
  if (chat.state === "waiting") return plan ? "plan" : "waits on you";
  if (chat.state === "in_review") return "in review";
  return number ?? stateOf(chat).label.toLowerCase();
}

/** The project's chats, read again with the live state. Read here too, as the chat list may not
 *  have been open yet. */
function useChats(project: string | null, state: LiveState | null): readonly ListedChat[] {
  const noted = useChatRows();
  const [read, setRead] = useState<readonly ListedChat[] | null>(null);
  const changes = useChatChanges();
  useEffect(() => {
    if (project === null) return;
    let gone = false;
    readChats(project).then(
      (chats) => !gone && setRead(chats),
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [project, state, changes]);
  return read ?? noted;
}

export function ChatsAndPulls({
  state,
  repo,
  onStartChat,
}: {
  state: LiveState | null;
  repo?: string;
  /** `repo`: the repository the branch is in, in a folder that only holds some. */
  onStartChat(branch: string, repo?: string): void;
}) {
  const project = state?.projects[0] ?? null;
  const [pulls, readPulls] = usePulls(project?.name ?? null, repo);
  // A folder that only holds repositories: a chat has a branch in each it changed.
  const holds = childRepos(project);
  const inside = repo ?? holds[0]?.name;
  const without = project?.git === false && holds.length === 0;
  const rows = useChats(without ? null : (project?.name ?? null), state);
  const reveal = useReveal();
  if (project === null) return null;
  if (without) return null;

  const archived = new Set(state?.archived ?? []);
  // In the chat list's order; a lead whose chat isn't listed yet comes last.
  const listed = groupChats(rows).flatMap((group) => group.chats.map((chat) => chat.id));
  const place = (lead: AgentView) => (listed.indexOf(lead.id) + 1 || Infinity);
  const branchOf = (lead: AgentView) =>
    holds.length === 0
      ? lead.branch
      : (lead.repos?.find((each) => each.name === inside && each.changed)?.branch ?? null);
  const leads = project.agents
    .filter((agent) => agent.parent_id === null && branchOf(agent) !== null && !archived.has(agent.id))
    .toSorted((a, b) => (place(a) === place(b) ? 0 : place(a) - place(b)));
  const open = (lead: AgentView, tab: "chat" | "pr") => {
    selectAgent(lead.id);
    reveal(tab);
  };
  const list = pulls?.ok ? pulls.pulls : [];

  return (
    <>
      {leads.length > 0 && (
        <section className="source-list" aria-label="Chats' branches">
          <h3>Chats&rsquo; branches</h3>
          <Rows>
            {leads.map((lead) => {
              const chat = rows.find((each) => each.id === lead.id);
              const pull = list.find((each) => each.branch === branchOf(lead));
              return (
                <ChatRow
                  key={lead.id}
                  branch={branchOf(lead)!}
                  repo={holds.length > 0 ? inside : undefined}
                  title={chat?.title ?? chatName(lead)}
                  fact={whereIs(chat, lead, pull, state?.decisions ?? [])}
                  onOpen={() => open(lead, "chat")}
                />
              );
            })}
          </Rows>
        </section>
      )}
      <PullList
        pulls={pulls}
        onRead={readPulls}
        quiet={holds.length > 0}
        row={(pull) => (
          <PullRow
            key={pull.number}
            pull={pull}
            project={project.name}
            repo={holds.length > 0 ? inside : undefined}
            lead={leads.find((lead) => branchOf(lead) === pull.branch)}
            onOpen={open}
            onStartChat={onStartChat}
          />
        )}
      />
    </>
  );
}

function ChatRow({
  branch,
  repo,
  title,
  fact,
  onOpen,
}: {
  branch: string;
  repo?: string;
  title: string;
  fact: string;
  onOpen(): void;
}) {
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const showWorktree = async () => {
    setError(null);
    try {
      const result = await window.openfleet.git.showWorktree(branch, repo);
      if (!result.ok) setError(result.error);
    } catch (failed) {
      setError(failure(failed));
    }
  };
  return (
    <li>
      <div
        className="with-actions"
        onContextMenu={(event) => {
          event.preventDefault();
          setMenuAt({ x: event.clientX, y: event.clientY });
        }}
      >
        <button type="button" className="row" title={`${title} (${branch})`} onClick={onOpen}>
          <span className="branch">{shortBranch(branch)}</span>
          <span className="fact">{fact}</span>
        </button>
        <span className="row-actions">
          <Menu
            label={`Actions for ${branch}`}
            items={[[WORKTREE, () => void showWorktree()]]}
            at={menuAt}
          />
        </span>
      </div>
      {error !== null && (
        <p className="source-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

/** The open pull requests of one of all the repositories. */
export function Pulls({ project, repo }: { project: string; repo: string }) {
  const [pulls, readPulls] = usePulls(project, repo);
  return <PullList pulls={pulls} onRead={readPulls} />;
}

function PullList({
  pulls,
  onRead,
  row,
  quiet = false,
}: {
  pulls: PullsResult | null;
  /** Reads them again, after a sign-in. */
  onRead(): void;
  /** A row that opens a chat; without it, the pull request is only shown. */
  row?(pull: PullSummary): ReactNode;
  /** Nothing while there are none. */
  quiet?: boolean;
}) {
  // The newest first.
  const list = pulls?.ok ? pulls.pulls.toSorted((a, b) => b.number - a.number) : [];
  if (quiet && (pulls === null || pulls.ok) && list.length === 0) return null;
  return (
    <section className="source-list" aria-label="Pull requests">
      <h3>Pull requests</h3>
      {pulls === null ? (
        <p className="source-line placeholder">Reading the pull requests…</p>
      ) : !pulls.ok ? (
        <ForgeProblem className="source-line" message={pulls.error} onSignedIn={onRead} />
      ) : list.length === 0 ? (
        <p className="source-line">No open pull requests</p>
      ) : (
        <ul>
          {list.map(
            row ??
              ((pull) => (
                <li key={pull.number} aria-label={`#${pull.number} ${pull.title}`}>
                  <div className="row">
                    <PullFacts pull={pull} />
                  </div>
                </li>
              )),
          )}
        </ul>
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
  onOpen(lead: AgentView, tab: "pr"): void;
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
        onClick={() => (lead === undefined ? void openAsChat() : onOpen(lead, "pr"))}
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

/** The project's open pull requests, read again when one changes on the host, and a way to
 *  read them again (after a sign-in). */
export function usePulls(project: string | null, repo?: string): [PullsResult | null, () => void] {
  const [pulls, setPulls] = useState<PullsResult | null>(null);
  const [asked, setAsked] = useState(0);
  const changes = useGitChanges();
  useEffect(() => {
    if (project === null) return;
    let gone = false;
    const load = (quiet: boolean) =>
      window.openfleet.git
        .pulls(project, repo)
        // A later failure nobody asked for leaves what is shown.
        .then((result) => !gone && (result.ok || !quiet) && setPulls(result))
        .catch(() => {});
    void load(false);
    const stop = window.openfleet.git.onPullsChanged(() => void load(true));
    return () => {
      gone = true;
      stop();
    };
  }, [project, repo, changes, asked]);
  return [pulls, useCallback(() => setAsked((n) => n + 1), [])];
}
