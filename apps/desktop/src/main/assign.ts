// Assign to agent: an issue becomes a task, as the repo's rules for issues say (spec item 8).
// The issue is read again at Start. An epic, an issue that needs its owner and one blocked by
// an open issue are refused. Otherwise its lead starts, named `issue-<N>`, the issue is labelled
// `status: agent working`, and a comment names the task and its branch. The lead then posts its
// own plan. The issue's text goes to the renderer only so that it can be quoted, as untrusted
// data, in the task.

import { type Forge, ForgeAuthError, type Issue } from "@openfleet/forge";

import { originOf, type PullDeps, type Remote } from "./forge";
import { refusalOf, WORKING_LABEL } from "./issueRules";
import { taskName } from "./task";

// What goes into the comment as it is; anything else is left out.
const SAFE_NAME = /^[A-Za-z0-9._/-]+$/;

export interface IssueDetail {
  number: number;
  title: string;
  /** Untrusted: the host's text. */
  body: string;
  url: string;
  /** Why an agent may not take it now; null when it may. */
  refusal: string | null;
}

export type IssueDetailResult = { ok: true; issue: IssueDetail } | { ok: false; error: string };

export interface AssignFields {
  /** The lead's first message, as the user left it in New task. */
  task: string;
  /** Null: the project's base branch. */
  base: string | null;
  /** Null: the project's workflow. */
  workflow: string | null;
}

export type AssignResult =
  | { ok: true; agentId: string; warning: string | null }
  | { ok: false; error: string };

export interface AssignDeps extends PullDeps {
  /** Starts a task with agentd's `POST /api/agents`. */
  spawn(body: Record<string, unknown>): Promise<{ agent_id: string }>;
  /** The started task's branch, once the live state has it; null if it doesn't come. */
  branchOf(agentId: string): Promise<string | null>;
}

type Read =
  | { remote: Remote; forge: Forge; issue: Issue; blockers: number[] }
  | { error: string };

/** The issue, its labels and blockers read now; a failure comes back as a message. */
async function read(deps: PullDeps, repoPath: string, number: number): Promise<Read> {
  const remote = await originOf(deps.run, repoPath, "issues");
  if (typeof remote === "string") return { error: remote };
  try {
    const forge = await deps.forge(remote.kind, remote.host);
    const [issue, blockers] = await Promise.all([
      forge.getIssue(remote.repo, number),
      forge.listBlockers(remote.repo, number),
    ]);
    return { remote, forge, issue, blockers };
  } catch (error) {
    // The sign-in error says what to run and carries no token; a host's own error might.
    if (error instanceof ForgeAuthError) return { error: error.message };
    return { error: `Couldn't read issue #${number} from ${remote.host}.` };
  }
}

/** The issue as New task shows it, with whether an agent may take it. */
export async function readIssue(
  deps: PullDeps,
  repoPath: string,
  number: number,
): Promise<IssueDetailResult> {
  const found = await read(deps, repoPath, number);
  if ("error" in found) return { ok: false, error: found.error };
  const { issue, blockers } = found;
  const labels = issue.labels.map((label) => label.name);
  return {
    ok: true,
    issue: {
      number: issue.number,
      title: issue.title,
      body: issue.body,
      url: issue.url,
      refusal: refusalOf(issue.number, labels, blockers),
    },
  };
}

/** Starts the issue's task if the repo's rules allow it, then marks the issue as taken. */
export async function assignIssue(
  deps: AssignDeps,
  repoPath: string,
  project: string,
  number: number,
  fields: AssignFields,
): Promise<AssignResult> {
  const found = await read(deps, repoPath, number);
  if ("error" in found) return { ok: false, error: found.error };
  const { remote, forge, issue, blockers } = found;
  const labels = issue.labels.map((label) => label.name);
  const refusal = refusalOf(number, labels, blockers);
  if (refusal !== null) return { ok: false, error: refusal };

  let agentId: string;
  try {
    ({ agent_id: agentId } = await deps.spawn({
      project,
      task: fields.task,
      name: taskName(number),
      role: "lead",
      worktree: true,
      base: fields.base,
      ...(fields.workflow !== null && { workflow: fields.workflow }),
    }));
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }

  try {
    if (!labels.includes(WORKING_LABEL)) {
      await forge.setIssueLabels(remote.repo, number, [...labels, WORKING_LABEL]);
    }
    const branch = await deps.branchOf(agentId);
    const task = SAFE_NAME.test(agentId) ? `Task \`${agentId}\`` : "A task";
    const on = branch !== null && SAFE_NAME.test(branch) ? `, branch \`${branch}\`` : "";
    await forge.addIssueComment(
      remote.repo,
      number,
      `**Starting.** ${task}${on}, assigned from the IDE. The lead posts its plan here.`,
    );
  } catch {
    // The task runs either way: undoing it would lose what the user just started.
    return {
      ok: true,
      agentId,
      warning: `Started ${agentId}, but couldn't label or comment on #${number} on ${remote.host}.`,
    };
  }
  return { ok: true, agentId, warning: null };
}
