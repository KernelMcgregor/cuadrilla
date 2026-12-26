// The Issues view's rows (ADR 0015): the issues of every source the folder's trackers keep, each
// with the chats linked to it, the newest change first; and the filters they are shown through.

import type { TrackerKind } from "@openfleet/forge";

import { issueLabel, sourceId } from "../../main/issueRules";
import type { IssueId, IssueLink, ListedIssue } from "../../main/trackers";

export interface IssueRow {
  issue: ListedIssue;
  /** The chats (their leads) that work on it, the last linked last. */
  chats: string[];
}

/** Which issues show: the open ones, the open ones assigned to you, the ones with a chat whatever
 *  their state, the closed ones. */
export type Show = "open" | "mine" | "chat" | "closed";

export const SHOWS: readonly (readonly [Show, string])[] = [
  ["open", "Open"],
  ["mine", "Assigned to me"],
  ["chat", "With a chat"],
  ["closed", "Closed"],
];

export const headingOf = (show: Show): string =>
  ({ open: "Open issues", mine: "Assigned to me", chat: "With a chat", closed: "Closed issues" })[
    show
  ];

const plural = (count: number, thing: string) => `${count} ${thing}${count === 1 ? "" : "s"}`;

/** `18 from 3 sources`. */
export const countOf = (issues: number, sources: number): string =>
  `${issues} from ${plural(sources, "source")}`;

export const SOURCE_NAMES: Record<TrackerKind, string> = {
  github: "GitHub",
  linear: "Linear",
  local: "Local",
};

/** The source as its tick names it: GitHub's repository (the folder's name when it is one), the
 *  Linear team, or this project. */
export function sourceTitle(
  { source, scope, repo }: { source: TrackerKind; scope: string; repo?: string },
  folder: string | undefined,
): string {
  if (source === "local") return "This project";
  const reads = source === "linear" ? scope.replace(/^linear:/, "team ") : (repo ?? folder);
  return [SOURCE_NAMES[source], reads].filter(Boolean).join(" · ");
}

/** One issue among every source's: the same key may be in two, or in two repositories. */
export const issueId = (issue: IssueId): string => `${sourceId(issue)}:${issue.key}`;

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

/** Who is signed in to each source (`sourceId`): you, as its issues' assignees name you. */
export type Me = Partial<Record<string, string | null>>;

/** Whether you are among the issue's assignees in its own source. GitHub's logins have no case. */
export function isMine(issue: ListedIssue, me: Me): boolean {
  const you = me[sourceId(issue)]?.toLowerCase();
  return you !== undefined && issue.assignees.some((name) => name.toLowerCase() === you);
}

/** The rows to show, leaving out the sources (`sourceId`) whose tick is off. */
export function filterRows(
  rows: IssueRow[],
  show: Show,
  hidden: readonly string[],
  me: Me = {},
): IssueRow[] {
  return rows.filter(
    ({ issue, chats }) =>
      !hidden.includes(sourceId(issue)) &&
      (show === "chat"
        ? chats.length > 0
        : show === "mine"
          ? issue.state === "open" && isMine(issue, me)
          : issue.state === show),
  );
}

/** The rows with every word of the filter in their title, key, labels or repository. */
export function matching(rows: IssueRow[], filter: string): IssueRow[] {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return rows;
  return rows.filter(({ issue }) => {
    const text = [issue.title, issueLabel(issue.key, issue.repo), ...issue.labels]
      .join("\n")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

const MINUTE = 60_000;
const UNITS: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = [
  ["year", 365 * 24 * 60 * MINUTE],
  ["month", 30 * 24 * 60 * MINUTE],
  ["day", 24 * 60 * MINUTE],
  ["hour", 60 * MINUTE],
  ["minute", MINUTE],
];
const RELATIVE = new Intl.RelativeTimeFormat("en");

/** `2 days ago`; "" for a time that isn't one. */
export function age(iso: string, now = Date.now()): string {
  const past = now - Date.parse(iso);
  if (Number.isNaN(past)) return "";
  const found = UNITS.find(([, length]) => past >= length);
  return found === undefined ? "just now" : RELATIVE.format(-Math.floor(past / found[1]), found[0]);
}

/** A label that says bug: `bug`, or `bug` after a prefix such as `type: ` or `kind/`. */
const BUG = /^(?:[\w .-]+(?::\s*|\/))?bug$/i;

/** The workflow a chat for the issue starts with: Debug for a bug, else the folder's own (null).
 *  New chat drops a workflow the folder can't run. */
export const workflowFor = (issue: ListedIssue): string | null =>
  issue.labels.some(isBug) ? "debug" : null;

export const isBug = (label: string): boolean => BUG.test(label.trim());
