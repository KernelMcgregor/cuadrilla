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
  `chat` naming the level, and `preset`, `dials` and `merge_branches` to change it, and for a
  project `profile_wins`. It gives the `conflicts` with skills too. `GET` with `project` and `preset`
  gives the profile that a new chat would have on that preset (#710).

## Plan first (#711)

Read as a chat's work starts (`plan_first.py`).

- **A workflow with a plan of its own wins:** a gate between two of its steps, or `gates.plan`. There
  is never a second plan.
- **`always`** starts the lead in plan review ([plans.md](../plans.md)). On a program without plan mode
  its answer is the plan, taken when it has every required section, and the same review waits in the
  Inbox. It is never skipped silently.
- **`large`** is the lead's judgement, from the request, before it changes a file: more than one
  repository, more than about five files, or a schema or API change. It says in one line what it
  chose. We don't measure it: nothing is known of a change's size before it is made.
- **An answer, not a tool,** hands the plan over: it works on programs that take no MCP servers, and
  the plan is in the chat as a message.
- **A workflow that starts with parallel steps** has no lead at work, so each step's agent plans its
  part, for you.
- **Overnight mode** keeps `no`.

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
  to it. `ready` takes it out of draft when what *done means* asks for has passed, the review aside:
  a pull request is where that happens. One you closed stays closed.
- **Merge** (`listed`) goes into the chat's base branch when your list has it, the project allows it
  and what *done means* asks for has passed. The list is read again after the checks, just before
  the merge, so taking a branch off it applies at once; push and pull request follow the profile
  the step started with. Neither runs its checks on changes that are not committed. What passed
  before is not run again on the same files ([Done means](#done-means-675)).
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

## Done means (#675)

A step is done when its work passes the profile's `done_means`, never on the agent's word. The
checks run after the lead's turn, in a process of their own (`core/done_means.py`,
`core/done_check.py`), so they are the same with every program.

- **When.** Before an agent step of a workflow counts as done; outside a running one, before the
  Git steps. Only for work that changed since the last check that passed, so a step that plans or
  reviews costs nothing. A read-only step is not checked. Nor is a parallel step by itself: the
  next step answers for the joined work, or the chat once the workflow has ended.
- **The commands** (`tests`, `lint`, `types`, `build`) are the project's `checks`, as committed on
  its default branch. That list doesn't say which command is which, so any of the four runs them
  all, each with its own result.
- **The Preview** starts the worktree's first dev server (`.claude/launch.json`) and opens it in
  the app's browser: an error in the console fails it.
- **The review** is one agent per chat with the `reviewer` role, in a new session each time. It
  reads the diff against what you asked for. It takes no place of the team's, and its lead hears
  of it only as a failed check.
- **Your OK** is a card in the chat, asked for last. Words instead of an OK go to the lead.
- **Tries.** What failed is the lead's next turn. When the profile's `tries` are used up, a card
  says what failed: let it try again, go on anyway, or stop the workflow. A message of yours
  starts the tries anew. What no agent can solve, such as a review whose turn failed, is asked
  about at once.
- **What nothing can check** (no `checks` named, no dev server, no desktop app for the Preview)
  holds no agent up. The chat says so once, and the check stays unproven.
- **A step can change the checks** with `done_means: {add: [...], skip: [...]}`. The built-in
  workflows whose next step is a review skip the review agent at the step before it.
- **A result holds for the files it was made on.** It is kept with the id of their Git tree, the
  same before and after the commit. So a merge needs every check of the profile, whatever a step
  skipped, on the very files that are merged: what is missing runs then. That
  holds for a workflow that ends in `merge` too, besides its own rules. "Go on anyway" and
  overnight mode's OK prove nothing. Your OK stands when only the base branch was merged in since.
- **Claude Code's Stop hook** runs the commands as the turn ends, so that a failure goes back in
  the same turn, with its context. The issue had the hook written into the worktree and removed
  again. It is given with `--settings` instead, as our other hooks are: nothing is left behind
  after a crash, and the project's own settings stay as they are. The check after the turn is the
  one that counts, so a session without hooks is checked too.

## Ready to test (#678)

Working hands-on is a loop: a change is ready, you try it, you say what is off, the same agents
change the same branch. `core/ready.py` says which chats are at that point, in the live state.

- **When.** Nobody of the chat is at work, and its work either only waits for your OK (`owner` in
  *done means*), or passed the rest of *done means* where `preview_autostart` is on. It is not a
  state of its own: such a chat is Waiting on you, or In review.
- **The Preview starts by itself** with `preview_autostart`: the desktop app runs the confirmed run
  commands in the chat's worktree, once per change, and opens the first page that one of them serves,
  behind what you look at. After the next change it loads that page again. Commands that still run
  are left alone: a server that does not watch its files needs **Restart**.
- **Not at launch.** What got ready before the app started waits until you open its chat, or a launch
  would start the servers of every chat.
- **A comment may go to a worker,** the one that owns the element's file. A turn of any agent of the
  chat takes the question back, and once the chat is at rest its work is checked and asked about
  again. Before, only the lead's turns did that.
- **It ends** with **Looks good**, which is your OK, with a pull request you open (**Open PR**), or
  when you mark the chat done. A commit alone does not end it, as it may be one of several. In a
  running workflow a pull request does not either: your OK would end its step.
- **Nothing is committed or pushed meanwhile** in Hands-on, by its other dials. After **Looks good**
  the app shows Changes, where you commit.

## When a skill says otherwise (#679)

Skills win, visibly (`skill_lines.py`, `automation.with_skills`).

- **Which skills.** Those in the project's folder and the repositories in it, as they are in your
  checkout. Yours and a plugin's are for every project, so they set nothing here. Nor does one in a
  chat's worktree: an agent could write it there and raise what it may do.
- **How they are read.** With fixed rules, not by a model: the same text always sets the same
  dials. What counts is a plain instruction ("When the tests pass, open a pull request"), a command
  in a code block (`gh pr create`), or `Bash` as a whole in `allowed-tools`, not `Bash(git:*)`. A line it does not know,
  or one that holds only at times ("if the user asks, commit"), sets nothing. The first line on a
  dial counts.
- **A conflict** is a line that your levels disagree with. "Open a pull request" fits a draft and a
  ready one, so it conflicts only with *you open it*, and then sets a draft. The first skill in
  conflict has the dial.
- **Shown.** The Automation page quotes each conflict's line and says *Set by skill*; Skills and
  tools warns on the skill. A chat with a profile of its own names in a line what a skill sets over it,
  and quotes its conflicts under the Profile row of its settings, with the same switch (#710).
- **Profile wins,** a switch per conflict, gives the dial back to you for that project. It is kept by
  dial and the skill's file, for the project also when you turn it on from a chat, in a table of its own (`skill_overrules`), so an edit of the skill does
  not undo it. The project's agents are then told not to follow the skill on that matter, since they
  read it too.
- **What never moves:** the deny list, and the branches to merge into. A skill that merges, with no
  branch listed, merges nothing.

## Consequences

- A skill that comes in with a pull or a cloned repository can raise what agents may do, up to the
  deny list, until you turn on *Profile wins*. This is the price of the owner's rule.
- On the Review preset a pull request that a workflow opens is a draft, and a workflow that ends in
  a merge waits on you until the profile lists its base branch.
- A project's `allow_merge` and protected branches (spec item 23) still hold: the profile can only
  narrow what they allow.
- Changing your defaults changes every project that follows them, chats at work included, from
  their next step.
- On Review, the default, each change of an agent costs a review agent's turn on top.
