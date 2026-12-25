// How a pull request's checks are said, and the colour of their dot.

import type { PullSummary } from "../../main/forge";
import type { Tone } from "../design/Badge";

export const CHECKS: Record<PullSummary["checks"], string> = {
  passed: "Checks passed",
  failed: "Checks failed",
  pending: "Checks running",
  none: "No checks",
  unknown: "Checks unknown",
};

export const CHECKS_TONE = {
  passed: "passed",
  failed: "failed",
  pending: "waiting",
  none: undefined,
  unknown: undefined,
} as const satisfies Record<PullSummary["checks"], Tone | undefined>;
