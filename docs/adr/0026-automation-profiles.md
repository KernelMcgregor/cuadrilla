# ADR 0026: Automation profiles

**Status:** accepted, 2026-12-26

## Context

One project can run itself while another should wait for you at every step. Until now that was
spread over a workflow's gates, `allow_merge` in the project's file and overnight mode, and no
setting said how far agents may go in a project as a whole. The owner decided (#681): three
presets plus Custom, new projects on Review, saved only on the Mac, and skills that win over the
profile, but visibly.

## Options

Where a profile is kept:

1. **In the repo,** as workflows and roles are. A pull request, or anyone's checkout, could then
   raise what agents may do on your machine.
2. **As keys in `settings`.** An older dashboard that saves the settings keeps only the keys it
   knows, so it would drop them (why budgets and overnight mode have tables).
3. **A table of its own.**

What a level stores:

1. **Every dial.** A later change to your defaults would never reach a project that changed one
   dial.
2. **Only what was chosen there.**

## Decision

- **Who decides what.** The profile decides when agents start and what happens around them. A
  workflow decides how they work. *Done means* decides when a step is finished. Skills are
  followed, not enforced.
- **The presets** (`automation.py`):

  | Dial | Hands-on | Review | Autopilot |
  | --- | --- | --- | --- |
  | `permissions` | `edit` | `safe_commands` | `all_but_denied` |
  | `plan_first` | `always` | `large` | `no` |
  | `preview_autostart` | `true` | `false` | `false` |
  | `commit` | `you` | `step` | `step` |
  | `push` | `pr` | `pr` | `commit` |
  | `pull_request` | `you` | `draft` | `ready` |
  | `merge` | `never` | `never` | `listed` |
  | `done_means` | `owner` | `tests`, `lint`, `review` | `tests`, `lint`, `build`, `review` |
  | `tries` | 1 | 3 | 5 |

  `done_means` can also hold `types` and `preview`. It is never empty: "when the checks pass"
  would then be true of any work. `tries` goes up to 10.
- **A table, `automation_profiles`,** with a row per level: your defaults, a project's, a chat's.
  Each holds only what was chosen there, over the level before it. A preset sets every dial anew,
  so picking one takes back the dials changed at that level; no preset follows the level before.
  With nothing chosen anywhere it is Review, so a new project starts on Review until you change
  your defaults, which apply to every project without a profile of its own.
- **Custom is worked out, not stored:** the profile is Custom while a dial differs from the preset
  it is based on. What a skill or overnight mode sets does not count.
- **The branches to merge into are a list beside the dials** (`merge_branches`), empty at first.
  Autopilot needs one to merge at all, so filling it in makes no profile Custom, and picking a
  preset keeps it. Only your defaults and a project hold it: a chat and a skill cannot. Names
  only, no patterns.
- **Each effective value has a source:** `preset`, `defaults`, `project`, `chat`, `skill` (with
  the skill's name) or `overnight`. Skills come after your levels, and only for permissions,
  commit, push, pull request and merge.
- **Overnight mode** sets `plan_first` to `no` while it is on and changes nothing stored. It
  leaves the other dials, as [ADR 0018](0018-overnight-mode.md) leaves permissions and merging.
- **A change applies from the next step.** Whoever acts on a dial reads the profile once, as the
  step starts (a turn, outside a workflow with steps). A change to a chat's profile shows as a
  line in the chat, unless nothing that applies there changed.
- **A chat can start with a preset of its own** (`profile` when it starts), kept before its first
  turn, which reads it. Nothing changed in the chat, so it shows no line.
- **A value this version cannot read** counts as Hands-on's, so a database from a newer version
  never lets agents do more.
- **The API:** `GET /api/automation?project=&chat=` and `POST /api/automation`, with `project` and
  `chat` naming the level, and `preset`, `dials` and `merge_branches` to change it.

## The Git steps (#671)

cuadrilla takes them itself, so they are the same with every program (`core/git_steps.py`,
`core/git_deliver.py`).

- **When.** After each step of a workflow; outside a running one, when the chat is at rest after a
  turn that succeeded. Only in a chat with a worktree of its own, never in your checkout.
- **Commit** (`step`) takes what the step left uncommitted, with a message that names the step, or
  the first line of what you asked. A read-only step, a parallel step (its agent commits, to be
  joined) and a merge with conflicts are left alone. A new file whose name says that it holds a
  secret (`.env`, `.env.local`) stays out, and the chat names it. With `you`, the lead is told to commit nothing.
- **Push** (`commit`) follows each commit. `pr` pushes only with the pull request.
- **Pull request.** `draft` and `ready` open a draft once the chat is done, and push what follows
  to it. `ready` takes it out of draft when the project's `checks` pass. One you closed stays closed.
- **Merge** (`listed`) goes into the chat's base branch when your list has it, the project allows it
  and what *done means* asks for has passed. The list is read again after the checks, just before
  the merge, so taking a branch off it applies at once; push and pull request follow the profile
  the step started with. Neither runs its checks on changes that are not committed. A review, the Preview and your OK have nothing to prove them until #675, so a profile
  that asks for one holds the merge, and the chat says so.
- **A workflow's end is held to the profile too.** `merge` needs the dial and the list, besides the
  project's permission; `pull_request` opens a draft, or leaves it to you. A workflow whose end is
  `none` or `report`, or with `finish.pr: false`, opens and merges nothing, whatever the profile. A
  lead whose workflow has it ask you first (`gates.pr`) still asks, and opens it itself.
- **Open PR (#673)** is the owner's own way, whatever the dial says (`core/open_pr.py`): this
  branch into a base, `next` where the remote has it, else the default branch, with a title and a
  description drafted from the chat to edit first. It pushes, and opens one, a draft only if asked, in
  each changed repository the owner picks. One you closed does not stop it, and one that is open is
  pushed to. It never overlaps the profile's own delivery, so none is opened twice.
- **In the chat.** Each step taken is a line, each failure an error with what to do. A failure
  doesn't stop the chat; the step is tried again after the next turn.

## A commit of what you choose (#672)

You can commit on the chat's branch under every profile (`core/commit_files.py`), so Hands-on does
not have to send you to a terminal. The Changes tab shows it
(screen 34) while no agent of the chat is at work.

- **What you choose from** is what differs from the branch's last commit, not from the chat's
  base as in Changes: files, and in a changed text file its hunks. The message is drafted as
  cuadrilla's own is, from what you last asked for.
- **What you don't choose stays** in the worktree. With `commit: step`, the next step's commit
  takes it.
- **Nothing is committed that you have not seen.** A file that changed since, or a branch that
  moved, is refused. So an agent may be at work meanwhile; while
  the project's hooks run, its own `git add` and commits are refused, as during any `git commit`.
- **A new file whose name says that it holds a secret** is marked, not refused: cuadrilla leaves it
  out of its own commits, but here you decide.
- **In a folder of several repositories** each gets a commit of its own.

## Consequences

- The Git steps follow the profile. The rest does not act on it yet: #670 maps permissions to each
  program, #675 runs the checks and #679 finds what skills set.
- On the Review preset a pull request that a workflow opens is a draft, and a workflow that ends in
  a merge waits on you until the profile lists its base branch.
- A project's `allow_merge` and protected branches (spec item 23) still hold: the profile can only
  narrow what they allow.
- Changing your defaults changes every project that follows them, chats at work included, from
  their next step.
