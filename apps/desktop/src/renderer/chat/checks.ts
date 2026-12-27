// The checks that say whether a chat's work is done, as agentd gives them beside its run
// (`checks` of `/api/projects/<p>/chats/<id>/steps`; done_means.view in services/agentd).

export interface Check {
  /** command, review, preview or owner. */
  name: string;
  /** The command; of one that is unchecked, what is missing in words. */
  text: string;
  /** pending, running, passed, failed, error, unchecked or waiting (on you). */
  state: string;
}

export interface Checks {
  id: number;
  /** running, passed, failed, waiting (on you) or let (you let the work go on). */
  state: string;
  /** Which try of how many. */
  attempt: number;
  tries: number;
  checks: Check[];
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The checks of a `{run, checks}` body; null when none ran, or an older agentd sends none. */
export function asChecks(raw: unknown): Checks | null {
  const checks = isObject(raw) ? raw.checks : null;
  if (!isObject(checks) || typeof checks.id !== "number" || !Array.isArray(checks.checks)) return null;
  const listed = checks.checks
    .filter(isObject)
    .map(({ name, text, state }) => ({ name: String(name), text: String(text ?? ""), state: String(state) }));
  if (listed.length === 0) return null;
  return {
    id: checks.id,
    state: String(checks.state),
    attempt: Number(checks.attempt) || 1,
    tries: Number(checks.tries) || 1,
    checks: listed,
  };
}

const NAMES: Record<string, string> = {
  review: "Review agent",
  preview: "Preview without errors",
  owner: "Your OK",
};

export const checkName = ({ name, text }: Check): string => NAMES[name] ?? text;

/** How it stands, in words, where its mark alone does not say it. */
export const CHECK_STATES: Record<string, string> = {
  failed: "Failed",
  error: "Could not be finished",
  unchecked: "Not checked",
  waiting: "Waiting on you",
};

/** Its state as a checklist's step has it (.checklist in styles.css). */
export const MARKS: Record<string, string> = {
  passed: "done",
  running: "in_progress",
  waiting: "in_progress",
  failed: "failed",
  error: "failed",
};
