// When an agent may take an issue: the rules Assign to agent checks at Start and the Issues
// panel's Agent-ready filter shows, and the key an issue goes by. No imports: the renderer uses
// it too.

/** An issue's key: a repo host's number as text (`"12"`), or a Linear identifier (`"ENG-123"`). */
export type IssueKey = string;

const NUMBER_KEY = /^[1-9]\d{0,8}$/;
const TEAM_KEY = /^[A-Z][A-Z0-9]{0,9}$/;
const LINEAR_KEY = /^[A-Z][A-Z0-9]{0,9}-[1-9]\d{0,8}$/;

/** A key as the IPC handlers take it from the renderer. */
export function isIssueKey(value: unknown): value is IssueKey {
  return typeof value === "string" && (NUMBER_KEY.test(value) || LINEAR_KEY.test(value));
}

/** A Linear team's key, such as `ENG`: the part before the dash in its issues' identifiers. */
export function isTeamKey(value: unknown): value is string {
  return typeof value === "string" && TEAM_KEY.test(value);
}

/** The issue as people write it: `#12` on a repo host, `ENG-123` in Linear. */
export const issueLabel = (key: IssueKey) => (NUMBER_KEY.test(key) ? `#${key}` : key);

/** Labels an agent may not take an issue with, and what to do instead. */
const STOPS: Record<string, string> = {
  epic: "is an epic: assign its sub-issues to agents instead",
  "needs owner": "needs its owner's decision before an agent can take it",
};

export const STOP_LABELS = Object.keys(STOPS);

/** The label an issue gets once an agent works on it. */
export const WORKING_LABEL = "status: agent working";

/** Why an agent may not take the issue, or null when it may. */
export function refusalOf(key: IssueKey, labels: string[], blockers: IssueKey[]): string | null {
  // Own keys only: a label is host text, and `constructor` is in every object.
  const stop = labels.find((label) => Object.hasOwn(STOPS, label));
  if (stop !== undefined) return `${issueLabel(key)} ${STOPS[stop]}.`;
  if (blockers.length > 0) {
    return `${issueLabel(key)} is blocked by ${blockers.map(issueLabel).join(", ")}.`;
  }
  return null;
}
