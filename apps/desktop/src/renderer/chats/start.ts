// Starting a chat (`POST /api/projects/<name>/chats`), from New chat's composer or from an issue's
// detail: the message and the choices go to the service, and the issue it starts from, if any, is
// linked to it.

import type { ListedIssue } from "../../main/trackers";
import { workflowFor } from "../issues/issues";
import { withIssue } from "../issues/task";
import { asWorkflowList } from "../workflows/workflows";
import { chatsChanged, chatsPath } from "./api";

export interface WorkflowChoice {
  name: string;
  description: string;
}

/** The workflows the folder can run. */
export async function readWorkflows(project: string): Promise<WorkflowChoice[]> {
  const query = new URLSearchParams({ project }).toString();
  const raw = await window.openfleet.agentd.call("GET", `/api/workflows?${query}`);
  return (asWorkflowList(raw)?.workflows ?? []).map(({ name, description }) => ({
    name,
    description,
  }));
}

/** What the chat runs with; what is absent is the folder's own. */
export interface StartWith {
  issue: ListedIssue | null;
  workflow?: string;
  branch?: string;
  /** The repository the branch is in, in a folder of several. */
  repo?: string;
  /** The program its model and effort belong to. */
  provider?: string;
  model?: string;
  effort?: string;
  /** An automation preset for this chat alone. */
  profile?: string;
}

/** Starts the chat; its id. */
export async function startChat(
  project: string,
  message: string,
  { issue, ...choices }: StartWith,
): Promise<string> {
  const reply = (await window.openfleet.agentd.call("POST", chatsPath(project), {
    message: issue === null ? message : withIssue(message, issue),
    ...choices,
  })) as { chat?: { id?: unknown } } | null;
  const id = reply?.chat?.id;
  if (typeof id !== "string") throw new Error("The service started no chat.");
  if (issue !== null) {
    // The chat runs whether or not the link is kept: the link only tells the Issues view.
    await window.openfleet.issues.link(issue.source, issue.key, id, issue.repo).catch(() => {});
  }
  chatsChanged();
  return id;
}

/** Starts a chat on the issue as its detail would: on Debug for a bug, where the folder has it; its id. */
export async function startOnIssue(project: string, issue: ListedIssue): Promise<string> {
  const asked = workflowFor(issue);
  const has = asked !== null && (await readWorkflows(project)).some(({ name }) => name === asked);
  return startChat(project, "", { issue, ...(has && { workflow: asked }) });
}
