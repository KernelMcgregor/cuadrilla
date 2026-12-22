// The Issues view's rows (ADR 0015): the issues of every source the folder's trackers keep, each
// with the chats linked to it, the newest change first; and the filters they are shown through.

import type { TrackerKind } from "@openfleet/forge";

import type { IssueLink, ListedIssue } from "../../main/trackers";

export interface IssueRow {
  issue: ListedIssue;
  /** The chats (their leads) that work on it, the last linked last. */
  chats: string[];
}

/** Which issues show: the open ones, the ones with a chat whatever their state, the closed ones. */
export type Show = "open" | "chat" | "closed";

export const SHOWS: readonly (readonly [Show, string])[] = [
  ["open", "Open"],
  ["chat", "With a chat"],
  ["closed", "Closed"],
];

export const SOURCE_NAMES: Record<TrackerKind, string> = {
  github: "GitHub",
  linear: "Linear",
  local: "Local",
};

/** One issue among every source's: the same key may be in two. */
export const issueId = (issue: { source: TrackerKind; key: string }): string =>
  `${issue.source}:${issue.key}`;

export function rowsOf(issues: ListedIssue[], links: IssueLink[]): IssueRow[] {
  return issues
    .map((issue) => {
      // A Linear issue lists its GitHub twin in `also`: a chat linked to either works on it.
      const ids = new Set([issue, ...(issue.also ?? [])].map(issueId));
      const chats = links.filter((link) => ids.has(issueId(link))).map((link) => link.chat);
      return { issue, chats: [...new Set(chats)] };
    })
    .sort((a, b) => b.issue.updatedAt.localeCompare(a.issue.updatedAt));
}

/** The rows to show, leaving out the sources whose tick is off. */
export function filterRows(
  rows: IssueRow[],
  show: Show,
  hidden: readonly TrackerKind[],
): IssueRow[] {
  return rows.filter(
    ({ issue, chats }) =>
      !hidden.includes(issue.source) &&
      (show === "chat" ? chats.length > 0 : issue.state === show),
  );
}

/** A label that says bug: `bug`, or `bug` after a prefix such as `type: ` or `kind/`. */
const BUG = /^(?:[\w .-]+(?::\s*|\/))?bug$/i;

/** The workflow a chat for the issue starts with: Debug for a bug, else the folder's own (null).
 *  New chat drops a workflow the folder can't run. */
export const workflowFor = (issue: ListedIssue): string | null =>
  issue.labels.some((label) => BUG.test(label.trim())) ? "debug" : null;
