// Assign to agent: an issue becomes a task, as the repo's rules for issues say (spec item 8).
// The issue is read again at Start. An epic, an issue that needs its owner and one blocked by
// an open issue are refused. Otherwise its lead starts, named `issue-<key>`. On a repo host the
// issue is then labelled `status: agent working` and a comment names the task and its branch,
// and the lead posts its own plan; Linear is only read (ADR 0003), so nothing is written there.
// The issue's text goes to the renderer only so that it can be quoted, as untrusted data, in
// the task.

import { ForgeAuthError } from "@openfleet/forge";

import { originOf } from "./forge";
import { type IssueKey, issueLabel, refusalOf, WORKING_LABEL } from "./issueRules";
import type { IssueSource } from "./issueSource";
import { type IssueDeps, LINEAR_HOST } from "./issues";
import { taskName } from "./task";

// What goes into the comment as it is; anything else is left out.
const SAFE_NAME = /^[A-Za-z0-9._/-]+$/;

export interface IssueDetail {
  key: IssueKey;
  title: string;
  /** Untrusted: the host's text. */
  body: string;
  url: string;
  /** Why an agent may not take it now; null when it may. */
  refusal: string | null;
  /** True in Linear: the IDE labels and comments on nothing there. */
  readOnly: boolean;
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

export interface AssignDeps extends IssueDeps {
  /** Starts a task with agentd's `POST /api/agents`. */
  spawn(body: Record<string, unknown>): Promise<{ agent_id: string }>;
  /** The started task's branch, once the live state has it; null if it doesn't come. */
  branchOf(agentId: string): Promise<string | null>;
}

interface Found {
  /** Where the issue is, for messages. */
  host: string;
  title: string;
  body: string;
  url: string;
  labels: string[];
  blockers: IssueKey[];
  /** Labels and comments on the issue once its task started; null where nothing is written. */
  mark: ((labels: string[], agentId: string, branch: string | null) => Promise<void>) | null;
}

/** The issue, its labels and blockers read now from the project's source; a failure comes back
 *  as a message. */
async function read(
  deps: IssueDeps,
  repoPath: string,
  key: IssueKey,
  source: IssueSource,
): Promise<Found | { error: string }> {
  return source.kind === "linear"
    ? readLinear(deps, key, source.team)
    : readHost(deps, repoPath, key);
}

async function readHost(
  deps: IssueDeps,
  repoPath: string,
  key: IssueKey,
): Promise<Found | { error: string }> {
  const remote = await originOf(deps.run, repoPath, "issues");
  if (typeof remote === "string") return { error: remote };
  const number = /^\d+$/.test(key) ? Number(key) : null;
  if (number === null) return { error: `${key} isn't an issue on ${remote.host}.` };
  try {
    const forge = await deps.forge(remote.kind, remote.host);
    const [issue, blockers] = await Promise.all([
      forge.getIssue(remote.repo, number),
      forge.listBlockers(remote.repo, number),
    ]);
    return {
      host: remote.host,
      title: issue.title,
      body: issue.body,
      url: issue.url,
      labels: issue.labels.map((label) => label.name),
      blockers: blockers.map(String),
      async mark(labels, agentId, branch) {
        if (!labels.includes(WORKING_LABEL)) {
          await forge.setIssueLabels(remote.repo, number, [...labels, WORKING_LABEL]);
        }
        const task = SAFE_NAME.test(agentId) ? `Task \`${agentId}\`` : "A task";
        const on = branch !== null && SAFE_NAME.test(branch) ? `, branch \`${branch}\`` : "";
        await forge.addIssueComment(
          remote.repo,
          number,
          `**Starting.** ${task}${on}, assigned from the IDE. The lead posts its plan here.`,
        );
      },
    };
  } catch (error) {
    // The sign-in error says what to run and carries no token; a host's own error might.
    if (error instanceof ForgeAuthError) return { error: error.message };
    return { error: `Couldn't read issue #${number} from ${remote.host}.` };
  }
}

async function readLinear(
  deps: IssueDeps,
  key: IssueKey,
  team: string,
): Promise<Found | { error: string }> {
  // Only the project's team: an identifier from the renderer names no other.
  if (!key.startsWith(`${team}-`)) return { error: `${key} isn't an issue of team ${team}.` };
  try {
    const linear = await deps.linear();
    const [issue, blockers] = await Promise.all([
      linear.getIssue(key),
      linear.listBlockers(key),
    ]);
    return {
      host: LINEAR_HOST,
      title: issue.title,
      body: issue.body,
      url: issue.url,
      labels: issue.labels.map((label) => label.name),
      blockers,
      mark: null,
    };
  } catch (error) {
    if (error instanceof ForgeAuthError) return { error: error.message };
    return { error: `Couldn't read ${key} from Linear.` };
  }
}

/** The issue as New task shows it, with whether an agent may take it. */
export async function readIssue(
  deps: IssueDeps,
  repoPath: string,
  key: IssueKey,
  source: IssueSource,
): Promise<IssueDetailResult> {
  const found = await read(deps, repoPath, key, source);
  if ("error" in found) return { ok: false, error: found.error };
  return {
    ok: true,
    issue: {
      key,
      title: found.title,
      body: found.body,
      url: found.url,
      refusal: refusalOf(key, found.labels, found.blockers),
      readOnly: found.mark === null,
    },
  };
}

/** Starts the issue's task if the repo's rules allow it, then marks the issue as taken where
 *  its source can be written. */
export async function assignIssue(
  deps: AssignDeps,
  repoPath: string,
  project: string,
  key: IssueKey,
  source: IssueSource,
  fields: AssignFields,
): Promise<AssignResult> {
  const found = await read(deps, repoPath, key, source);
  if ("error" in found) return { ok: false, error: found.error };
  const refusal = refusalOf(key, found.labels, found.blockers);
  if (refusal !== null) return { ok: false, error: refusal };

  let agentId: string;
  try {
    ({ agent_id: agentId } = await deps.spawn({
      project,
      task: fields.task,
      name: taskName(key),
      role: "lead",
      worktree: true,
      base: fields.base,
      ...(fields.workflow !== null && { workflow: fields.workflow }),
    }));
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  if (found.mark === null) return { ok: true, agentId, warning: null };

  try {
    await found.mark(found.labels, agentId, await deps.branchOf(agentId));
  } catch {
    // The task runs either way: undoing it would lose what the user just started.
    return {
      ok: true,
      agentId,
      warning: `Started ${agentId}, but couldn't label or comment on ${issueLabel(key)} on ${found.host}.`,
    };
  }
  return { ok: true, agentId, warning: null };
}
