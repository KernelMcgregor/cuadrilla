# Branches, issues and pull requests

openfleet keeps a tidy, stacked branch tree: issues roll up into a task branch, and the task branch
rolls up into `main`. Agents and people follow the same flow.

```
main
 └── task/<slug>                 one per task (a feature, a milestone part, an epic)
      ├── feat/<n>-<slug>        one per issue, PR into task/<slug>
      ├── fix/<n>-<slug>
      └── docs/<n>-<slug>
```

## The rules

1. **A task is an epic issue.** It has a branch, `task/<slug>`, cut from the latest `main`, and its
   issues are sub-issues of that epic.
2. **Each issue gets a short branch from the task branch:** `<kind>/<issue>-<slug>`, where kind is
   `feat`, `fix`, `docs`, `test`, `refactor` or `chore`, matching conventional commits.
3. **Each issue's PR targets the task branch, not `main`.** Its body says `Closes #<issue>` and
   `Part of #<epic>`. The Claude review runs when it opens and on every push. The agent loops on
   its own: it fixes what the review flags, replies on each thread, pushes, and waits for the next
   review, until the review says `REVIEW RESULT: no blockers` and CI is green (at most 3 rounds,
   then it hands over). Then the agent merges it into the task branch.
4. **When an issue PR merges into the task branch,** `.github/workflows/project-board.yml` closes
   the issue (GitHub only closes linked issues on merges into the default branch) and comments where
   it went.
5. **Keep the task branch current.** Before an agent branches from a task branch, it merges `main`
   into it if `main` has moved, and pushes the merge commit (never a force-push). No PR: the Claude
   review skips itself on a PR whose `claude-review.yml` differs from `main`'s, so a task branch
   behind `main` gets no reviews. A merge that conflicts stops for you.
6. **When every sub-issue is merged, the agent opens the task PR:** `task/<slug>` into `main`. Its
   body lists `Closes #<epic>` and the issues it carries (`Includes #12, #13, #14`). The review loop
   runs on the whole branch; the agent stops at "ready to merge". Only you merge into `main`.
7. **Small fixes with no task** may go straight from `fix/<n>-<slug>` to `main`.
8. **Branches are cleaned up by CI.** `.github/workflows/branch-cleanup.yml` deletes a branch when its
   PR closes, and keeps any branch that still has an open PR, or an open PR based on it, so a task
   branch survives until its own PR merges. Claude Code sessions can't delete remote branches;
   don't try.

## One worktree per issue

Each issue's agent works in its own git worktree under `.claude/worktrees/issue-<N>/` (gitignored), so you can run several issues at once from one clone. The `work-an-issue` skill moves the session into the worktree before branching. To start one yourself: `claude --worktree issue-<N>`, then type `Work issue #<N>`. Remove a worktree after its PR merges with `git worktree remove .claude/worktrees/issue-<N>`.

## Who does what

| Step | Agent | You |
| --- | --- | --- |
| Create the epic and sub-issues | Proposes them in a plan | Approve |
| Cut `task/<slug>` from `main` | Yes, when starting the first issue of a task | |
| Issue branch, commits, PR into the task branch | Yes | |
| Review | The Claude review on every push; the agent fixes, replies and loops until clean | Only if the agent hands over after 3 rounds |
| Merge an issue PR into the task branch | Yes, once the review is clean and CI is green | |
| Open the task PR into `main` | Yes, when all sub-issues are merged, and runs the review loop on it | |
| Merge into `main` | Never | Yes |

## Commands

```bash
# start a task (once)
git fetch origin && git switch -c task/<slug> origin/main && git push -u origin task/<slug>

# start an issue in that task
git fetch origin && git switch -c feat/<n>-<slug> origin/task/<slug>

# open its PR into the task branch
gh api repos/KernelMcgregor/openfleet/pulls -f title='<title>' -f head='feat/<n>-<slug>' \
  -f base='task/<slug>' -f body='Closes #<n>. Part of #<epic>.'
```
