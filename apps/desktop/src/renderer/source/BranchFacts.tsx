// What the host says of a branch's last commit, beside it: its open pull request, where its reviews
// stand and its checks, `#66 · approved · checks passed`. A branch without a pull request shows
// the checks alone, "No CI" when the repository runs none, and nothing when it was never pushed or
// they can't be read.

import type { ChecksState, PullSummary } from "../../main/forge";
import { Dot, type Tone } from "../design/Badge";

export const CHECKS: Record<ChecksState, string> = {
  passed: "checks passed",
  failed: "checks failed",
  pending: "checks running",
  none: "No CI",
  unknown: "checks unknown",
};

export const CHECKS_TONE = {
  passed: "passed",
  failed: "failed",
  pending: "waiting",
  none: undefined,
  unknown: undefined,
} as const satisfies Record<ChecksState, Tone | undefined>;

const REVIEW: Record<NonNullable<PullSummary["review"]>, string> = {
  approved: "approved",
  changes_requested: "changes requested",
  review_required: "needs review",
};

/** What its reviews ask, a comment that waits for you first; null when nothing. */
export function reviewOf({ draft, unresolved, review }: PullSummary): string | null {
  if (unresolved) return `${unresolved} ${unresolved === 1 ? "comment" : "comments"} for you`;
  if (draft) return "draft";
  return review === null ? null : REVIEW[review];
}

export function BranchFacts({
  pull,
  checks = pull?.checks,
  note = null,
}: {
  pull: PullSummary | undefined;
  /** The checks of a branch without a pull request. */
  checks?: ChecksState;
  /** A fact of its own, before the host's. */
  note?: string | null;
}) {
  const review = pull ? reviewOf(pull) : null;
  const known = checks !== undefined && checks !== "unknown";
  if (pull === undefined && !known && note === null) return null;
  return (
    <span className="branch-facts">
      {note !== null && <span>{note}</span>}
      {pull && <span title={pull.title}>#{pull.number}</span>}
      {review !== null && <span>{review}</span>}
      {known && (
        <span className="branch-checks">
          {CHECKS_TONE[checks] && <Dot tone={CHECKS_TONE[checks]} />}
          {CHECKS[checks]}
        </span>
      )}
    </span>
  );
}
