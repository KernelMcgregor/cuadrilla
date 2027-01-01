// A chat's section in Source control's sidebar (docs/design/44-source-by-task.png): in each
// repository it changed, what is not committed in its worktree, to stage, discard and commit there,
// and its commits that haven't landed, each with the agent that made it. Its head says where the
// chat is, and has Land; its menu opens the chat, its changes or its worktree.

import { useState } from "react";

import type { TaskWork, WorkRepo } from "../../main/tasks";
import { type ListedChat, stateOf, summary } from "../chats/list";
import { LandButton } from "../chats/LandMenu";
import { Avatar } from "../design/Avatar";
import { Dot } from "../design/Badge";
import { Icon } from "../design/Icon";
import { Rows } from "../design/List";
import { askCommit } from "../graph/asked";
import { useReveal } from "../layout/reveal";
import { mac } from "../palette/keys";
import { selectAgent } from "../session/selection";
import type { AgentView, DecisionView, LiveState } from "../tasks/state";
import { statusOf } from "../tasks/tree";
import { Changes, type Picked } from "./Changes";
import { UNREADABLE } from "./Repos";
import { failure, IDLE, placeKey, type Run, type RunIn } from "./runs";
import { count, RepoGroup, Section } from "./Section";
import { shortBranch } from "./shortBranch";
import { type Made, useMade } from "./useTasks";

const WORKTREE = mac() ? "Show worktree in Finder" : "Show worktree in its folder";

/** A chat with its work, as the sections and the diff's bar name it. */
export interface Task {
  work: TaskWork;
  title: string;
  /** Null while the chat list doesn't have it, such as a snoozed one. */
  chat: ListedChat | null;
  lead: AgentView | undefined;
  /** The numbers of its open pull requests. */
  pulls: readonly number[];
}

/** Where the chat is: its state, its pull requests, and what its agents do while they work. */
function whereIs(
  { work, chat, lead, pulls }: Task,
  agents: readonly AgentView[],
  decisions: readonly DecisionView[],
): string {
  const branches = [...new Set(work.repos.map((repo) => shortBranch(repo.branch)))];
  const state = chat !== null ? stateOf(chat).label.toLowerCase() : lead ? statusOf(lead) : "";
  const numbers = pulls.length > 0 ? `PR ${pulls.map((number) => `#${number}`).join(", ")}` : "";
  const doing = chat?.state === "working" ? summary(chat, agents, decisions) : "";
  return [branches.join(", "), state, numbers, doing].filter(Boolean).join(" · ");
}

export function countsOf({ repos }: TaskWork): string {
  const changes = repos.reduce((sum, repo) => sum + repo.changes.length, 0);
  const commits = repos.reduce((sum, repo) => sum + (repo.ahead ?? 0), 0);
  const parts = [
    ...(changes > 0 ? [count(changes, "change")] : []),
    ...(commits > 0 ? [count(commits, "commit")] : []),
  ];
  if (parts.length > 0) return parts.join(" · ");
  // One that can't be read, or counted, may have some.
  return repos.some((repo) => repo.unreadable || repo.ahead === null) ? "" : "nothing to land";
}

/** Shows the chat's worktree on the disk; why it can't, or null. */
export async function showWorktree({ branch, repo }: WorkRepo): Promise<string | null> {
  try {
    const result = await window.openfleet.git.showWorktree(branch, repo ?? undefined);
    return result.ok ? null : result.error;
  } catch (failed) {
    return failure(failed);
  }
}

export function ChatSection({
  task,
  state,
  project,
  open,
  onFold,
  runs,
  onRun,
  picked,
  onPick,
  onConflicts,
}: {
  task: Task;
  state: LiveState;
  project: string;
  open: boolean;
  onFold(open: boolean): void;
  runs: Partial<Record<string, Run>>;
  onRun: RunIn;
  /** The file of it that is open beside the sidebar. */
  picked: (Picked & { repo?: string }) | null;
  onPick(file: Picked, repo?: string): void;
  onConflicts(repo?: string, path?: string): void;
}) {
  const [error, setError] = useState<string | null>(null);
  const reveal = useReveal();
  const { work, title, chat } = task;
  const show = (tab: "chat" | "changes" | "pr") => {
    selectAgent(work.chat);
    reveal(tab);
  };
  const several = work.repos.length > 1;
  const agents = state.projects[0].agents;
  return (
    <Section
      title={title}
      mark={<Dot pulses tone={chat === null ? undefined : stateOf(chat).dot} aria-hidden />}
      about={whereIs(task, agents, state.decisions)}
      counts={countsOf(work)}
      open={open}
      onFold={onFold}
      menu={[
        ["Open the chat", () => show("chat")],
        ["Open its Changes", () => show("changes")],
        ...work.repos.map((repo): [string, () => void] => [
          several ? `${WORKTREE}: ${repo.repo}` : WORKTREE,
          () => void showWorktree(repo).then(setError),
        ]),
      ]}
      action={
        work.repos.some((repo) => (repo.ahead ?? 0) > 0) && (
          <LandButton project={project} chatId={work.chat} title={title} onShowPull={() => show("pr")} />
        )
      }
    >
      {error !== null && (
        <p className="source-error" role="alert">
          {error}
        </p>
      )}
      <Work task={task} state={state} project={project} runs={runs} onRun={onRun} picked={picked} onPick={onPick} onConflicts={onConflicts} />
    </Section>
  );
}

/** What the section holds. It is there only while the section is open, as who made what asks git. */
function Work({
  task: { work, lead },
  state,
  project,
  runs,
  onRun,
  picked,
  onPick,
  onConflicts,
}: Omit<Parameters<typeof ChatSection>[0], "open" | "onFold">) {
  const made = useMade(state, project, work.chat);
  const working = lead !== undefined && (lead.status === "running" || lead.children_running > 0);
  return work.repos.map((each) => {
    const repo = each.repo ?? undefined;
    const place = { repo, chat: work.chat };
    return (
      <RepoGroup key={each.repo ?? ""} repo={repo}>
        {each.unreadable && (
          <p className="source-error" role="alert">
            {UNREADABLE}.
          </p>
        )}
        <Changes
          place={place}
          changes={each.changes}
          run={runs[placeKey(place)] ?? IDLE}
          onRun={onRun}
          picked={picked !== null && picked.repo === repo ? picked : null}
          onPick={(file) => onPick(file, repo)}
          onConflicts={(path) => onConflicts(repo, path)}
          working={working}
        />
        {!each.unreadable && <Unlanded work={each} made={made} />}
      </RepoGroup>
    );
  });
}

function Unlanded({ work: { repo, base, changes, commits, ahead }, made }: { work: WorkRepo; made: Made }) {
  if (ahead === null) {
    return (
      <p className="source-line placeholder">
        Its base, {base}, is gone: its commits can&rsquo;t be counted.
      </p>
    );
  }
  if (ahead === 0) {
    return changes.length === 0 ? <p className="source-line placeholder">Nothing to land</p> : null;
  }
  const title = `${count(ahead, "commit")} not landed`;
  return (
    <section className="source-commits" aria-label={title}>
      {changes.length > 0 && <h4>{title}</h4>}
      <Rows>
        {ahead > commits.length && (
          <li className="source-line placeholder">{ahead - commits.length} earlier</li>
        )}
        {/* In the order they were made. */}
        {commits.toReversed().map(({ hash, message }) => {
          const by = made.commit(hash);
          return (
            <li key={hash}>
              <button
                type="button"
                className="source-commit"
                title={message}
                onClick={() => askCommit({ hash, repo: repo ?? undefined })}
              >
                <Icon name="commit" size="sm" />
                <code>{hash.slice(0, 7)}</code>
                <span className="subject">{message}</span>
                {by !== undefined && <Avatar name={by.name} look={by.look} size="line" named />}
              </button>
            </li>
          );
        })}
      </Rows>
    </section>
  );
}

/** The line under the diff's bar: who changed the file, as far as the chat's record tells. */
export function ChangedBy({
  work,
  repo,
  path,
  state,
  project,
}: {
  work: TaskWork;
  repo: WorkRepo;
  path: string;
  state: LiveState;
  project: string;
}) {
  const makers = useMade(state, project, work.chat).file(path, repo.repo ?? undefined);
  const worktree = (
    <>
      worktree <code>{shortBranch(repo.branch)}</code>
    </>
  );
  return (
    <p className="source-about">
      {makers.length > 0 ? (
        <>
          {makers.map(({ name, look }) => (
            <Avatar key={name} name={name} look={look} size="line" />
          ))}
          Changed by <strong>{makers.map(({ name }) => name).join(" and ")}</strong> · {worktree}
        </>
      ) : (
        <>In the chat&rsquo;s {worktree}</>
      )}
    </p>
  );
}
