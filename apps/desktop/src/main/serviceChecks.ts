// The checks that agentd watches itself: those of the open pull requests of chats that aren't done
// (`pull_checks` of /api/state; services/agentd's core/pull_watch.py). The app takes them from
// there, so that both say the same and the host isn't asked twice.

import type { ChecksState } from "./forge";

export interface KnownChecks {
  state: ChecksState;
  /** Differs when any check does. */
  print: string;
}

const STATES: Record<string, ChecksState> = {
  not_started: "pending",
  running: "pending",
  passed: "passed",
  failed: "failed",
  none: "none",
};

/** What agentd knows of the checks of the commit `head`, from the live state. Null when it doesn't
 *  watch it, couldn't read it last, or is an older one: the app asks the host itself then. */
export function serviceChecks(state: unknown, head: string): KnownChecks | null {
  const all = (state as { pull_checks?: unknown } | null)?.pull_checks;
  if (!Array.isArray(all)) return null;
  const found = (all as { head?: unknown; state?: unknown; checks?: unknown; error?: unknown }[]).find(
    (each) => each.head === head && each.error == null,
  );
  const known = typeof found?.state === "string" ? STATES[found.state] : undefined;
  if (found === undefined || known === undefined) return null;
  return { state: known, print: JSON.stringify([found.state, found.checks]) };
}
