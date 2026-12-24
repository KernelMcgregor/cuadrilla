#!/usr/bin/env bash
# Wait on a pull request until there is something to do, and say what it is.
#
#   .claude/skills/work-an-issue/pr-wait.sh <PR>
#
# Waits on the PR's head commit and returns as soon as one of these is true, without waiting
# for the rest:
#
#   exit 0   READY              review says no blockers and every check passed: merge it
#   exit 10  CONFLICT           the PR does not merge cleanly, so CI will not run: merge next in
#   exit 11  CHANGES REQUESTED  the review asks for changes (CI may still be running): fix them
#   exit 12  CI FAILED          a check failed (the review may not be in yet): fix it
#   exit 13  NO REVIEW          every check is done and no review of this commit came
#   exit 14  NOT PUSHED         your HEAD is not the PR's head commit: push first
#   exit 20  WAITING            nothing yet after about 9 minutes: run the same command again
#
# A new push cancels the CI run and the review of the commit before it, so fixing a requested
# change at once wastes nothing. The macOS job is left out: it never fails the run (ci.yml),
# and hosted macOS runners often never start it. REPO overrides the repository (owner/name).
set -uo pipefail

PR=${1:?usage: pr-wait.sh <PR number>}
REPO=${REPO:-KernelMcgregor/cuadrilla}
R=repos/$REPO
DEADLINE=$((SECONDS + ${PR_WAIT_SECONDS:-540}))   # under the 10-minute limit of one command
POLL=20
NO_REVIEW_GRACE=90              # seconds after the last check before a missing review counts

pr=$(gh api "$R/pulls/$PR" --jq '[.head.sha, .state, (.merged|tostring)] | join(" ")') || exit 1
read -r SHA STATE MERGED <<<"$pr"
if [ "$MERGED" = true ]; then echo "MERGED: PR #$PR is already merged."; exit 0; fi
if [ "$STATE" != open ]; then echo "CLOSED: PR #$PR is closed."; exit 1; fi
if HEAD=$(git rev-parse HEAD 2>/dev/null) && [ "$HEAD" != "$SHA" ]; then
  echo "NOT PUSHED: your HEAD ${HEAD:0:7} is not the PR's head ${SHA:0:7}. Push, then run this again."
  exit 14
fi
echo "Waiting on PR #$PR at ${SHA:0:7}."

review_body() {
  gh api "$R/issues/$PR/comments?per_page=100" \
    --jq "[.[] | select(.body | contains(\"Reviewed commit: $SHA\"))] | last | .body // empty"
}
inline_comments() {
  gh api "$R/pulls/$PR/comments?per_page=100" \
    --jq ".[] | select(.user.type==\"Bot\" and .commit_id==\"$SHA\") | \"\\(.id) \\(.path):\\(.line // .original_line) \\(.body)\""
}
failed_checks() {
  gh api "$R/commits/$SHA/check-runs?per_page=100" --jq '.check_runs[] | select(.name | test("macos") | not)
    | select(.status=="completed" and (.conclusion|IN("failure","timed_out","cancelled","startup_failure","action_required")))
    | "\(.name): \(.conclusion)  run \(.details_url | capture("runs/(?<id>[0-9]+)").id // "?")"'
}

done_since=""
last=""
while :; do
  merge_state=$(gh api "$R/pulls/$PR" --jq .mergeable_state 2>/dev/null || echo unknown)
  if [ "$merge_state" = dirty ]; then
    echo "CONFLICT: PR #$PR does not merge cleanly into its base, so CI will not start."
    echo "Run: git fetch origin && git merge origin/next   (resolve, run the checks, push)."
    exit 10
  fi

  review=$(review_body)
  result=$(printf '%s\n' "$review" | grep -o 'REVIEW RESULT: [a-z ]*' | tail -1)
  if [ "$result" = "REVIEW RESULT: changes requested" ]; then
    echo "CHANGES REQUESTED on ${SHA:0:7}. Fix them now: your push cancels this commit's CI."
    echo; echo "$review"; echo
    echo "Inline comments (id path:line body), reply to each after the fix:"
    inline_comments
    exit 11
  fi

  checks=$(gh api "$R/commits/$SHA/check-runs?per_page=100" \
    --jq '.check_runs[] | select(.name | test("macos") | not) | "\(.status) \(.conclusion // "-")"' | sort | uniq -c | tr -s ' ' | paste -sd, -)
  failed=$(failed_checks)
  if [ -n "$failed" ]; then
    echo "CI FAILED on ${SHA:0:7}:"; echo "$failed"
    echo "Read it: gh run view <run> --log-failed -R $REPO"
    if [ -n "$result" ]; then echo; echo "The review is in too: $result"; echo "$review"; fi
    exit 12
  fi

  total=$(gh api "$R/commits/$SHA/check-runs?per_page=100" --jq '[.check_runs[] | select(.name | test("macos") | not)] | length')
  pending=$(gh api "$R/commits/$SHA/check-runs?per_page=100" --jq '[.check_runs[] | select(.name | test("macos") | not) | select(.status!="completed")] | length')
  if [ "$total" -gt 0 ] && [ "$pending" -eq 0 ]; then
    if [ "$result" = "REVIEW RESULT: no blockers" ]; then
      echo "READY: review says no blockers and every check passed on ${SHA:0:7}."
      echo "$review" | grep -iE '^\s*[-*].*\bnit\b' | head -5 | sed 's/^/  nit: /'
      exit 0
    fi
    done_since=${done_since:-$SECONDS}
    if [ $((SECONDS - done_since)) -ge "$NO_REVIEW_GRACE" ]; then
      echo "NO REVIEW: every check on ${SHA:0:7} is done and no review comment names it."
      echo "Read the review job's log: gh run view <run> --log -R $REPO | grep -i 'workflow validation'"
      exit 13
    fi
  fi

  now="checks: ${checks:-none yet}; review: ${result:-not yet}; merge: $merge_state"
  [ "$now" != "$last" ] && echo "  $now" && last=$now
  if [ "$SECONDS" -ge "$DEADLINE" ]; then
    echo "WAITING: nothing to act on yet. Run the same command again."
    exit 20
  fi
  sleep "$POLL"
done
