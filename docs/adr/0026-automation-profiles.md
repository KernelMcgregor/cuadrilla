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
- **A value this version cannot read** counts as Hands-on's, so a database from a newer version
  never lets agents do more.
- **The API:** `GET /api/automation?project=&chat=` and `POST /api/automation`, with `project` and
  `chat` naming the level, and `preset`, `dials` and `merge_branches` to change it.

## Consequences

- This holds the profile and does not act on it yet: #670 maps permissions to each program, #671
  does the Git steps, #675 runs the checks and #679 finds what skills set.
- A project's `allow_merge` and protected branches (spec item 23) still hold: the profile can only
  narrow what they allow.
- Changing your defaults changes every project that follows them, chats at work included, from
  their next step.
