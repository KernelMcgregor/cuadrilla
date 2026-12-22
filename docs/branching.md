# Branches, issues and pull requests

cuadrilla keeps one shared working branch, `next`. Every issue's PR goes into it, so every agent
builds on everything already finished, whatever its milestone. `next` goes into `main` when you
choose, usually at the end of a milestone. Agents and people follow the same flow.

```
main                          releases; only you merge into it
 └── next                     the shared working branch
      ├── feat/<n>-<slug>     one per issue, PR into next
      ├── fix/<n>-<slug>
      └── docs/<n>-<slug>
```

## The rules

1. **Milestones and epics organise the work, not branches.** An epic's issues are its sub-issues;
   they all go into `next`.
2. **Each issue gets a short branch from `next`:** `<kind>/<issue>-<slug>`, where kind is `feat`,
   `fix`, `docs`, `test`, `refactor` or `chore`, matching conventional commits.
3. **Each issue's PR targets `next`.** Its body says `Closes #<issue>` and `Part of #<epic>`. The
   Claude review runs when it opens and on every push. The agent loops on its own: it fixes what
   the review flags, replies on each thread, pushes, and waits for the next review, until a review
   of its latest commit says `REVIEW RESULT: no blockers` and CI is green (at most 3 rounds, then
   it hands over). Then the agent merges it into `next`.
4. **When an issue PR merges into `next`,** `.github/workflows/project-board.yml` closes the issue
   (GitHub only closes linked issues on merges into the default branch) and comments where it went.
5. **Keep `next` current.** Before an agent branches from `next`, it merges `main` into it if `main`
   has moved, and pushes the merge commit (never a force-push). No PR: the Claude review skips
   itself on a PR whose `claude-review.yml` differs from `main`'s, so a `next` behind `main` gets no
   reviews. A merge that conflicts stops for you.
6. **`next` into `main` is yours.** When a milestone's issues are merged, an agent may open the PR
   `next` into `main` (`Closes #<epic>`, and the issues it carries) and run the review loop on it;
   it stops at "ready to merge". Only you merge into `main`. `next` stays: keep working on it.
7. **Small fixes** (a flaky test, a typo) may go straight from `fix/<n>-<slug>` to `main`; `next`
   picks them up at its next sync (rule 5).
8. **Branches are cleaned up by CI.** `.github/workflows/branch-cleanup.yml` deletes a branch when
   its PR closes, and keeps `main`, `next` and any branch that still has an open PR, or an open PR
   based on it. Claude Code sessions can't delete remote branches; don't try.

Until 2026-12 each milestone had its own `task/<slug>` branch. Milestones depend on each other,
so their branches kept drifting apart; they were merged into `next` and retired.

## One worktree per issue

Each issue's agent works in its own git worktree under `.claude/worktrees/issue-<N>/` (gitignored), so you can run several issues at once from one clone. The `work-an-issue` skill moves the session into the worktree before branching. To start one yourself: `claude --worktree issue-<N>`, then type `Work issue #<N>`. Remove a worktree after its PR merges with `git worktree remove .claude/worktrees/issue-<N>`.

## Who does what

| Step | Agent | You |
| --- | --- | --- |
| Create the epic and sub-issues | Proposes them in a plan | Approve |
| Issue branch, commits, PR into `next` | Yes | |
| Review | The Claude review on every push; the agent fixes, replies and loops until clean | Only if the agent hands over after 3 rounds |
| Merge an issue PR into `next` | Yes, once a review of its latest commit is clean and CI is green | |
| Bring `main` into `next` | Yes, before branching, when `main` has moved | Only if the merge conflicts |
| Open the PR `next` into `main` | Yes, when asked or a milestone is done, and runs the review loop on it | |
| Merge into `main` | Never | Yes |

## Commands

```bash
# start an issue
git fetch origin && git switch -c feat/<n>-<slug> origin/next

# open its PR into next
gh api repos/KernelMcgregor/cuadrilla/pulls -f title='<title>' -f head='feat/<n>-<slug>' \
  -f base='next' -f body='Closes #<n>. Part of #<epic>.'
```
