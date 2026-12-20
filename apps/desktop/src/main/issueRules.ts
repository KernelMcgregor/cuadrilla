// When an agent may take an issue: the rules Assign to agent checks at Start and the Issues
// panel's Agent-ready filter shows. No imports: the renderer uses it too.

/** Labels an agent may not take an issue with, and what to do instead. */
const STOPS: Record<string, string> = {
  epic: "is an epic: assign its sub-issues to agents instead",
  "needs owner": "needs its owner's decision before an agent can take it",
};

export const STOP_LABELS = Object.keys(STOPS);

/** The label an issue gets once an agent works on it. */
export const WORKING_LABEL = "status: agent working";

/** Why an agent may not take the issue, or null when it may. */
export function refusalOf(number: number, labels: string[], blockers: number[]): string | null {
  // Own keys only: a label is host text, and `constructor` is in every object.
  const stop = labels.find((label) => Object.hasOwn(STOPS, label));
  if (stop !== undefined) return `#${number} ${STOPS[stop]}.`;
  if (blockers.length > 0) {
    return `#${number} is blocked by ${blockers.map((b) => `#${b}`).join(", ")}.`;
  }
  return null;
}
