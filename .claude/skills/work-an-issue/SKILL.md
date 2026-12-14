---
name: work-an-issue
description: Use whenever you pick up, work on, stop, or open a PR for a GitHub issue, and whenever you find a bug, follow-up or blocker outside your task. Moves the card on the project board and keeps the issue's comments as the owner's record.
---

# Work an issue

The owner watches the **openfleet** board to see what agents are doing, and reads the issue's comments to see how it went. You can't touch the board directly; `.github/workflows/project-board.yml` moves cards when you do the steps below. Do every step, in order.

Write the full path, `repos/KernelMcgregor/openfleet`, in every command: shell variables don't carry from one command to the next.

## 1. Before you plan

```bash
gh api -X GET search/issues -f q='repo:KernelMcgregor/openfleet is:issue is:open <keywords>' --jq '.items[] | "#\(.number) \(.title)"'
gh api repos/KernelMcgregor/openfleet/issues/<N> --jq '.title, .body, (.labels|map(.name)), .milestone.title'
gh api repos/KernelMcgregor/openfleet/issues/<N>/comments --jq '.[].body'          # what earlier agents reported
gh api repos/KernelMcgregor/openfleet/issues/<N>/parent --jq '"#\(.number) \(.title)"'
gh api repos/KernelMcgregor/openfleet/issues/<N>/sub_issues --jq '.[] | "#\(.number) \(.state) \(.title)"'
gh api repos/KernelMcgregor/openfleet/issues/<N>/dependencies/blocked_by --jq '.[] | "#\(.number) \(.state) \(.title)"'
```

Stop and tell the owner if the issue is an `epic` (work its sub-issues instead), is blocked by an open issue, or has `needs owner`.

## 1a. Work in your own worktree

Every issue runs in its own git worktree, so several agents can work from one clone without switching branches under each other.

- **Already in a worktree** (your working directory is under `.claude/worktrees/`, or the session was started with `claude --worktree`): stay there.
- **Otherwise:** call the `EnterWorktree` tool with the name `issue-<N>`. It creates `.claude/worktrees/issue-<N>/` and moves this session into it. Do this before creating any branch or editing any file.
- **No `EnterWorktree` tool available:** stop and ask the owner to restart the session with `claude --worktree issue-<N>`.

Then set up the worktree (a fresh checkout has no virtual environment): run `uv sync` in `services/agentd/` (in the root on a branch from before the M0 move, which has no `services/agentd/`).

The worktree starts on a throwaway branch (`worktree-issue-<N>`); step 1b creates the real branch inside it. When you finish, leave the worktree in place: the owner removes it after the PR merges (`git worktree remove .claude/worktrees/issue-<N>`), or Claude Code offers to when the session ends.

## 1b. Pick the branch (docs/branching.md)

- **The issue has a parent epic with a task branch** (`task/<slug>`, named in the epic's body): branch from it. If the task branch doesn't exist yet and this is the epic's first issue, cut it from the latest `main` and push it, then add `Task branch: \`task/<slug>\`` to the epic's body.
- **No epic** (a small fix): branch from `main`.

**Bring `main` into the task branch first.** The Claude review skips itself when the PR's `claude-review.yml` differs from `main`'s, and the skill you are reading comes from your branch, so a task branch behind `main` means no review and stale instructions. If `main` has commits the task branch lacks, merge them in and push (a merge commit, never a force-push; no PR, because the PR's own review would skip itself):

```bash
git fetch origin
if [ -n "$(git rev-list origin/task/<slug>..origin/main)" ]; then
  git switch -c sync-task origin/task/<slug> && git merge --no-edit origin/main \
    && git push origin HEAD:task/<slug> && git fetch origin && git switch --detach && git branch -D sync-task
fi
```

If the merge conflicts, run `git merge --abort` and stop (step 7): the owner resolves it. Then re-read this skill from the updated branch if the merge changed it.

```bash
git push origin origin/main:refs/heads/task/<slug>                     # only when creating the task branch
git switch -c <kind>/<N>-<slug> origin/task/<slug>                      # or origin/main for a small fix
```

`<kind>` is `feat`, `fix`, `docs`, `test`, `refactor` or `chore`.

## 2. Start: card to In Progress

```bash
gh api repos/KernelMcgregor/openfleet/issues/<N>/labels -f 'labels[]=status: agent working'
gh api repos/KernelMcgregor/openfleet/issues/<N>/comments -f body="$(cat <<'MD'
**Starting.** Branch `<branch>`.

**Plan:** <the approach in two or three sentences>
- Files: <the main files>
- Tests: <what proves it works>
- Unsure: <anything the spec or issue leaves open, or "nothing">
MD
)"
```

## 3. While you work

Comment when something changes the plan, not for routine progress:

```bash
gh api repos/KernelMcgregor/openfleet/issues/<N>/comments -f body="**Decision:** <what you decided, the options, and why>. <Spec or ADR it touches>."
```

## 4. Found something outside the task: one finding, one issue

```bash
NEW=$(gh api -X POST repos/KernelMcgregor/openfleet/issues --input - --jq .number <<'JSON'
{"title": "<the problem or thing to build>",
 "labels": ["area: <area>", "<bug|enhancement|documentation>"],
 "milestone": <milestone number>,
 "body": "Found while working on #<N> (PR #<P> if open).\n\n<context: spec, ADR, file and line>\n\n**Fix:** <what to do>\n\n**Done when:** <tests, ADR, screenshots>"}
JSON
)
gh api -X POST repos/KernelMcgregor/openfleet/issues/<epic>/sub_issues -F sub_issue_id=$(gh api repos/KernelMcgregor/openfleet/issues/$NEW --jq .id)   # if it belongs under an epic
gh api repos/KernelMcgregor/openfleet/issues/<N>/comments -f body="Filed #$NEW: <one line>."
```

Milestone numbers: `gh api repos/KernelMcgregor/openfleet/milestones --jq '.[] | "\(.number) \(.title)"'`. Pick the milestone where the work belongs, not your current one, unless it blocks you.

**If it blocks your issue:** link it and stop (step 6).

```bash
gh api -X POST repos/KernelMcgregor/openfleet/issues/<N>/dependencies/blocked_by -F issue_id=$(gh api repos/KernelMcgregor/openfleet/issues/$NEW --jq .id)
```

A decision only the owner can make gets `needs owner` on the new issue, with the question in its body.

## 5. Open the PR: card to In Review

Run the `spec-reviewer` agent on your diff first and fix its blockers. Then open the PR **into the branch you started from**: the task branch, or `main` for a small fix.

```bash
gh api repos/KernelMcgregor/openfleet/pulls -f title='<conventional title>' -f head='<branch>' \
  -f base='task/<slug>' -f body="$(cat <<'MD'
Closes #<N>. Part of #<epic>.

<what changed and why, in a few lines>

**Checks:** <the commands you ran and their result>
MD
)"
```

The PR body has one closing keyword per finished issue: `Closes #<N>, closes #<M>`, plus `Part of #<epic>` (or `Closes #<epic>` if this finishes its last sub-issue). Don't open it as a draft unless you mean to; a draft moves nothing. The workflow takes `status: agent working` off.

After the merge (step 5c), report on each issue it closes:

```bash
gh api repos/KernelMcgregor/openfleet/issues/<N>/comments -f body="$(cat <<'MD'
**Implemented in PR #<P>.**

**What was built:** <short list>
**Departures:** <from the spec or issue, and why; or "none">
**Problems hit:** <what went wrong and how it was solved; or "none">
**Checks:** `uv run pytest -n auto`, `uv run ruff check`, `uv run ruff format --check` <pass>
**Issues:** filed #<X> (<why>); related #<Y>
MD
)"
```

## 5a. Review loop: you own it, the owner doesn't read reviews

The Claude review runs on every push to the PR. Don't stop after opening the PR, and don't ask the owner to read the review: wait for it, act on it, and repeat.

1. **Wait** for CI and the review of your current commit (each command runs under 10 minutes; run it again while it says `running`):

   ```bash
   R=repos/KernelMcgregor/openfleet; PR=<P>; SHA=$(git rev-parse HEAD); sleep 60
   for i in $(seq 1 16); do
     s=$(gh api $R/commits/$SHA/check-runs --jq '[.check_runs[].status] | if length==0 then "running" elif all(.=="completed") then "done" else "running" end')
     [ "$s" = done ] && break; sleep 30; done; echo "checks: $s"
   gh api $R/commits/$SHA/check-runs --jq '.check_runs[] | "\(.name): \(.conclusion)"'
   gh api "$R/issues/$PR/comments" --jq "[.[] | select(.body | contains(\"Reviewed commit: $SHA\"))] | last | .body"
   gh api "$R/pulls/$PR/comments" --jq ".[] | select(.user.type==\"Bot\" and .commit_id==\"$SHA\") | \"\\(.id) \\(.path):\\(.line) \\(.body)\""
   ```

   PRs into a task branch run the tests on Ubuntu only; macOS joins on PRs into `main`. If a macOS job sits queued with no runner until it is cancelled, re-run it once; if that happens again, stop (step 7): it is GitHub's capacity, not your change.

   The review is done when a comment contains `Reviewed commit: <your SHA>`; its last line is `REVIEW RESULT: no blockers` or `REVIEW RESULT: changes requested`.

   **A green `review` check is not a review.** If the checks are done and there is no such comment, read the review job's log (`gh run view <run-id> --log | grep -i "workflow validation"`). A skip for workflow validation means your base is behind `main`: bring `main` into the task branch (step 1b), merge the task branch into your branch, push, and go back to 1. Any other missing review: wait one more round of the command above, then stop (step 7).
2. **If changes are requested:** fix every blocker and should-fix item on the same branch (nits: fix if quick). Reply on each inline thread with what you changed: `gh api $R/pulls/$PR/comments/<id>/replies -f body='Fixed in <sha>: <what>.'`. If you disagree with a finding, reply with why instead of changing the code. Run the checks and `spec-reviewer`, commit, push. Go back to 1.
3. **If CI fails:** read the failing job's log (`gh run view <run-id> --log-failed`) and fix the cause. If it's a known flaky test with an open issue (for example #72), re-run once: `gh run rerun <run-id> --failed`.
4. **Stop after 3 review rounds** that still request changes, or CI that fails for a reason outside your change: comment on the PR and the issue with what's left, and stop (step 7). That's the only point where the owner needs to look.

## 5c. Merge into the task branch

Only when a review comment for your latest commit (`Reviewed commit: <SHA>`) ends in `REVIEW RESULT: no blockers` and every check passed. No comment, no merge:

- **Base is a task branch** (`task/<slug>`): merge it yourself, then post the step 5 report.

  ```bash
  gh api -X PUT repos/KernelMcgregor/openfleet/pulls/<P>/merge -f merge_method=merge
  ```
- **Base is `main`** (a task PR or a small fix): never merge. Comment on the PR "Review clean, CI green, ready for the owner to merge." and stop.

After merging, if this was the last open sub-issue of its epic, open the task PR (step 5b).

## 5b. Finishing a task

When every sub-issue of an epic is merged into its task branch, open the task PR: `task/<slug>` into `main`, with `Closes #<epic>` and `Includes #<a>, #<b>, …` in the body. Run the review loop (step 5a) on it too, then stop at "ready for the owner to merge". Only the owner merges into `main`.

## 7. Stop or blocked: card back to Todo

```bash
gh api repos/KernelMcgregor/openfleet/issues/<N>/comments -f body="**Stopped.** Done: <what>. Left: <what>. Blocked by: #<X> / <reason>. Branch \`<branch>\` <pushed or not>."
gh api -X DELETE "repos/KernelMcgregor/openfleet/issues/<N>/labels/status:%20agent%20working"
```

## After merge (or close)

The card moves to Done and the issue closes (for a PR into a task branch, the board workflow closes it). The remote branch is deleted by `.github/workflows/branch-cleanup.yml` when the PR closes; Claude Code can't delete remote branches, so don't try. Clean up locally:

```bash
git switch main && git pull origin main      # or the task branch you return to
git worktree remove <path>        # if you used a worktree
git branch -D <branch>
```

If you abandon work, close its PR (with a comment on the issue saying why) so the branch is cleaned up too. Never push to a branch whose PR is closed; start a new branch from the task branch (or `main`). If an epic's sub-issues are all closed and your PR didn't say `Closes #<epic>`, close it with a one-line comment.
