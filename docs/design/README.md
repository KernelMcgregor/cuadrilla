# Design: the reviewed mockup

The screens still say openfleet; the app becomes cuadrilla in #395.

These are the 24 screens of the window mockup the owner approved on 2026-12-22 (#351). They show
how the app should look and behave after M8 and M9; the plan behind them is in
[`docs/build-plan.md`](../build-plan.md). Each image is 1440 by 900.

The mockup uses a sample project, OpenTicker, and sample agents (lead, core, renderer). Its names
and numbers are placeholders. Branch names, paths and settings files in it are placeholders: the app
assumes no branch names, and its real files are where `docs/configuration.md` says.

| # | Screen | Image |
| --- | --- | --- |
| 1 | A busy chat | [01-chat-busy.png](01-chat-busy.png) |
| 2 | New chat, picking a workflow | [02-chat-new.png](02-chat-new.png) |
| 3 | Chat tab, showing one worker's conversation | [03-chat-one-agent.png](03-chat-one-agent.png) |
| 4 | Team tab: the roster and what agents tell each other | [04-tab-team.png](04-tab-team.png) |
| 5 | Changes tab | [05-tab-changes.png](05-tab-changes.png) |
| 6 | Terminal tab: your own shell in the worktree | [06-tab-terminal.png](06-tab-terminal.png) |
| 7 | Preview tab (only when something runs) | [07-tab-preview.png](07-tab-preview.png) |
| 8 | Plan tab (only when the workflow plans) | [08-tab-plan.png](08-tab-plan.png) |
| 9 | Pull request tab, with GitHub and CodeRabbit comments | [09-tab-pull-request.png](09-tab-pull-request.png) |
| 10 | A folder with no Git: only the tabs that apply | [10-folder-without-git.png](10-folder-without-git.png) |
| 11 | A chat running a workflow | [11-workflow-run.png](11-workflow-run.png) |
| 12 | Workflows library | [12-workflows-library.png](12-workflows-library.png) |
| 13 | Workflow editor: the builder fans out to sub-agents | [13-workflow-editor.png](13-workflow-editor.png) |
| 14 | Roles: saved sub-agents | [14-workflow-roles.png](14-workflow-roles.png) |
| 15 | A chat in review, with its menu | [15-chat-in-review.png](15-chat-in-review.png) |
| 16 | Source control | [16-view-source-control.png](16-view-source-control.png) |
| 17 | Issues from GitHub, Linear and the project itself | [17-view-issues.png](17-view-issues.png) |
| 18 | Board: agents move cards live; your own columns | [18-view-board.png](18-view-board.png) |
| 19 | Memory: per project, learned from your corrections | [19-view-memory.png](19-view-memory.png) |
| 20 | Usage | [20-view-usage.png](20-view-usage.png) |
| 21 | Welcome, no folder open | [21-app-welcome.png](21-app-welcome.png) |
| 22 | Settings, as a window over the app | [22-app-settings.png](22-app-settings.png) |
| 23 | Command palette | [23-app-command-palette.png](23-app-command-palette.png) |
| 24 | Dark theme, with the Inbox open | [24-app-dark-inbox.png](24-app-dark-inbox.png) |

## Added for the rebuild (M10)

Approved by the owner on 2026-12-24 for M10 (Match the design). Where screen 25 and screen 2
differ, screen 25 wins: the composer has one settings button, with no workflow descriptions and
no line under it.

| # | Screen | Image |
| --- | --- | --- |
| 25 | New chat: one settings button for model, effort, workflow and branch | [25-new-chat-settings.png](25-new-chat-settings.png) |
| 26 | Empty state: Memory | [26-empty-memory.png](26-empty-memory.png) |
| 27 | Empty state: Issues with no tracker connected | [27-empty-issues.png](27-empty-issues.png) |
| 28 | Empty state: Usage before any spend | [28-empty-usage.png](28-empty-usage.png) |
| 29 | A folder with two repos: the repo switcher and a side-by-side diff | [29-source-two-repos.png](29-source-two-repos.png) |
| 30 | A chat that works in two repos at once | [30-chat-two-repos.png](30-chat-two-repos.png) |

## Added for hands-on to hands-off (M11)

Approved by the owner on 2026-12-26 for M11 (Hands-on to hands-off). Ethera, a made-up project
of two repos (backend and frontend), stands in for a project you work hands-on. A skill that
changes a setting wins over the profile, labelled "Set by skill" with its line and a switch to
let the profile win; the deny list and merging into unlisted branches never move.

Where screens 22 and 31 differ, 31 wins: the Settings window's size, and its sections in two
groups, the project's and those of all projects, with no line at the foot. The app has a few more
sections than 31 draws: Automation defaults, Workflows, Chats and Advanced. The project's profile
is in the top bar of every screen, not only of 31 to 39. What each does is in
[`docs/automation.md`](../automation.md), and for 36 to 38 in
[`docs/workflows.md`](../workflows.md#skills-and-tools). Screen 31 is shot on OpenTicker, with
Hands-on as the preset sets it and a `release` skill as Ethera's. The app has a short line under each
row's name that 31 doesn't draw, approved by the owner on 2027-01-01 (#815).

Screen 32 leaves out the page-size menu of screen 7; the app keeps it, so that a change can be tried
at a phone's size. Its chat is under Waiting on you, as the chat's state is (ADR 0015).

| # | Screen | Image |
| --- | --- | --- |
| 31 | Project settings › Automation: the presets, their settings, and a skill that overrides one | [31-automation.png](31-automation.png) |
| 32 | Ready to test: the Preview starts, you try it and comment on the page | [32-ready-to-test.png](32-ready-to-test.png) |
| 33 | Run commands: a terminal per repo, each with its port | [33-run-commands.png](33-run-commands.png) |
| 34 | Changes: tick the files and hunks to commit | [34-commit-choose.png](34-commit-choose.png) |
| 35 | Open PR: this branch into a base, one per repo | [35-open-pr.png](35-open-pr.png) |
| 36 | Workflows › Skills and tools: every skill, where it lives, which harnesses read it | [36-skills-and-tools.png](36-skills-and-tools.png) |
| 37 | A skill, rendered | [37-skill-view.png](37-skill-view.png) |
| 38 | A skill in the writing editor, with a Markdown toggle | [38-skill-editor.png](38-skill-editor.png) |
| 39 | The composer's settings, with a profile for this chat only | [39-composer-profile.png](39-composer-profile.png) |
| 40 | The same, with a skill that says otherwise than the chat's profile (#710) | [40-chat-skill-conflict.png](40-chat-skill-conflict.png) |

Screen 40 is the app's own shot, proposed in #710: the owner chose its layout, and has yet to approve the
image.

Source control's sidebar is screen 44's since #742, in place of 16's and 29's; the diff beside it is
still 29's. It has, above each hunk, a
header as screen 34's, with **Stage hunk** or **Unstage hunk** in place of the tick (#703). Screen 29
doesn't draw it. Under the message of both is a **Description**, in one card as on screen 34 (#728).

Since #723, a chat's lead has an icon in its square where these screens draw an **L**, is *Lead* also
as the one a message goes to, and the chat's header ends with how the chat stands (*working*,
*waiting on you*, *ready to test*, *finished*). Since #731 that is a dot and a word after the title, as
on screens 41 and 42, and what the lead runs on is in the composer alone.

Since #734, Skills and tools is laid out as screen 48 in place of 36 to 38: the kinds in a row under
the tabs, and a skill, or its editor, beside the list. What 37 and 38 draw inside a skill's page still
holds, less a title that repeats the skill's name. 48 doesn't draw the arrow before the name, which goes
**Back**, nor the line that spells out a warning.

## Added for easy to follow (M12)

In 24, a finished chat's row has one button more than the image, its next step, which opens the chat
where you take it (#814, the owner's choice of 2027-01-01).

Approved by the owner on 2026-12-29 for M12 (Easy to follow, #721). The same made-up project of
two repos as M11, with one chat worked by four agents named for their jobs. Motion is specified in
[motion.md](motion.md).

Where screens 1, 3, 11, 15 and 30 show a chat otherwise than 41 and 42, these win: each agent's turn
is a group with its name, purpose, time and duration, folded once it is over; cuadrilla's own lines
are small and grey; and at rest a chat of several agents has the Showing bar, with *Lead only* and
*Fold all*. The card *What happened* takes the place of screen 15's bar and of the buttons under the last
reply, the composer is under both columns, and Progress has no card per repository (30).
The Changes tab counts the repositories as on screen 30, the Plan tab shows for any workflow with a plan
(8), and a reviewer that approved is *approved*, as in the Team tab. A worker's own conversation (3) has no groups, as it is all one agent's.

| # | Screen | Image |
| --- | --- | --- |
| 41 | A chat in review: What happened, each agent's turn as a group, a worker's result as a card (#731) | [41-chat-what-happened.png](41-chat-what-happened.png) |
| 42 | A chat while agents work: the live turn open, finished ones folded (#731) | [42-chat-working-groups.png](42-chat-working-groups.png) |
| 43 | Team: what each agent is for, and what the selected one did (#732) | [43-team-agent-detail.png](43-team-agent-detail.png) |
| 44 | Source control by task: your checkout, then each chat's worktree (#742) | [44-source-by-task.png](44-source-by-task.png) |
| 45 | History: a lane per task, who made each commit, details on the right (#733) | [45-history-commit-detail.png](45-history-commit-detail.png) |
| 46 | Land: a pull request, a merge into the base, or a push, per repo (#735) | [46-land-menu.png](46-land-menu.png) |
| 47 | Conflicts: choose per conflict, edit, or let an agent resolve them (#736) | [47-conflicts.png](47-conflicts.png) |
| 48 | Skills and tools: a compact list, the picked skill beside it (#734) | [48-skills-list-detail.png](48-skills-list-detail.png) |
| 49 | At 1280 × 800: chats fold to a strip, Team opens over the chat (#737) | [49-width-1280.png](49-width-1280.png) |
| 50 | At 1920 × 1080: the picked agent opens in a pane (#737) | [50-width-1920.png](50-width-1920.png) |
| 51 | The first chat's guide, step 2 of 5, with a glossary word (#738) | [51-first-run-guide.png](51-first-run-guide.png) |

What screen 44 doesn't draw, the app adds (#742): each repository's branch at the end of its line, which
opens the others, a repository of your checkout with no change, the commit message once a file is
staged, the stashes, and the pull requests at the foot. A head's menu, with the pointer on it, takes
the counts' place. Push is off while there is nothing to push. A new file reads **U**, as elsewhere in
Source control. The line over the diff names a commit only for a commit's file: 44 shows one on a file
that isn't committed. The chats are in the chat list's order.

Where screens 4 and 43 differ, 43 wins. The app's Team tab has what 43 doesn't draw: **All
messages**, beside the picked agent's messages, opens every message of the chat, and the paths an
agent owns are on its card when it may not edit them all. Its files are in the order of their paths,
and a reviewer's card doesn't count the files it read, which not every program reports.

Source control has two pages, **Changes** (44) and **History** (45), with a button beside the view's
name to go from one to the other, which neither draws (#733). The graph of screen 16 is History's now,
and Changes asks for a file where 16 has it.
The lanes' colours start with blue and violet, as 45 draws them, and no longer with the teal and orange
of 16.

In 45, the app's demo has the Export button's commits in frontend, as 44 has them, so backend's
history is shorter, and the Export button there is of the other chat: the first of its workers, so
teal, with its name's letter. A commit's files are in Git's order, by path. `origin/main` has a chip,
as on screen 16, and a commit from a week ago or more has its date. In the top bar, *Overnight* and
"2 repositories" are the app's on every screen, whatever the images of M10 to M12 have.

Since #735, **Land** and **⋯** are in the header of every chat, in place of **Open PR** and **Mark done** (9,
30, 32, 35), and the dialog of 35 opens from Land. The Pull request tab (9) has **Land another way** under
its merge. Automation (31) has a row more, *How work lands*. In 46 the app names the branch in full where
it says what Git runs, and a draft pull request is in the panel only, not in What happened. Land has its
caret in Source control (44) too, as it opens the same panel.

In 47 the header reads *Merging main*, not "Merging into main": main goes into the chat's branch, and Land
comes after (#736, ADR 0033). The chat's **⋯** stays beside **Abort the merge**. *Yours* names the last commit
that changed the file, where the image has the agent, and each side starts at the first line that
differs, as Git's do. The count at the foot is of every conflict left, as the tab's, and **Mark this file
resolved** waits until the file has none. The Changes tab has its counts, and Terminal and Plan show, as
on 41. The chat stays under *In review* in the list. What 47 doesn't draw: a file that one side deleted, or that
is no text, is kept whole from one side; one that an agent or you resolved elsewhere is *to review*, as a
diff; and while an agent resolves them the banner says so, then has **Undo what it did**.

Screens 49 and 50 are the window at 1360 or less, and with the room for three panes (#737). What they
don't draw: on a small window the arrow at the strip's foot opens the chat list over the content, and
**Team** opens the team the same way (it is **Progress** while the agents work). The chat's ⋯ is on its
row in the list there, unless its agent is alone, and *Mark done* is in What happened too. On a wide one the pane starts with a worker, as in Team, and a file picked in the
conversation opens there too. A workflow's run (11) has the same pane from about 1500, for the step
at work or the one picked in its cards, and no team beside it, as the cards list it (#813).
The board's columns (18) are narrower than its image has them, and go
under each other, so that the board never scrolls sideways. The Plan tab shows,
as the chat's workflow plans.

In 51, the small print says that the workers share the chat's own copy of the repository and that
each has its own files to edit, as they do (spec, principle 2), where the image gives each worker a
copy. The rest of the window is screen 42's.

## Added for your codebase's agent (M13)

Approved by the owner on 2026-12-30 for M13 (#779). The same made-up project of two repos. The app
names no other project, licence or source for a capability: credit, where one is owed, goes in the
repository's notices, not on screen.

| # | Screen | Image |
| --- | --- | --- |
| 52 | Commit and push to any branch, in the repos you tick (#781) | [52-commit-and-push.png](52-commit-and-push.png) |
| 53 | A pull request between any two branches, in each repo you pick (#782) | [53-new-pull-request.png](53-new-pull-request.png) |
| 54 | Move work: merge, rebase or cherry-pick onto any branch, or drag a commit (#783) | [54-move-work.png](54-move-work.png) |
| 55 | Branch flow: chats start and land in develop, Release goes to main (#784) | [55-branch-flow.png](55-branch-flow.png) |
| 56 | A quick action, with its confirmation card (#785) | [56-quick-action.png](56-quick-action.png) |
| 57 | A chat's Diagram tab: the plan, before any file changes (#789, #790) | [57-diagram-plan.png](57-diagram-plan.png) |
| 58 | A chat's Diagram tab: what changed, across both repos (#789, #790) | [58-diagram-what-changed.png](58-diagram-what-changed.png) |
| 59 | The project map: both repos, how they connect, the picked part (#791) | [59-project-map.png](59-project-map.png) |
| 60 | Settings › Capabilities: Diagrams and Code graph (#788, #792) | [60-capabilities.png](60-capabilities.png) |

Screen 52 is Source control with *Your checkout* picked in its menu (#781); *All tasks* stays screen 44, and
has, once a file of your checkout is staged, a line under the message that leads to 52. The menu shows in a
folder without chats too. What 52 doesn't draw: **History** beside the menu; the files in Git's order,
by path; the open file's row, selected; the diff with its **Unstage** and the hunk's own, as since
#703, and *Inline* as its menu's name; **A message for each repository**, once two are in the commit; and
**Discard**, with the pointer on a row. A repository left out of the commit steps back in colour only, so
that its text keeps its contrast. Fetch, Pull, the stashes and the pull requests stay under *All tasks*.
Its carets are the app's, as in every menu. The line at the foot is covered in the image: the app's words are its own there.

Screen 53 is shot on Ethera with a third repository, admin, as its dialog has.

Where 45 and 54 differ on History's sidebar, 54 wins (#783): **Branches** has the place of *Show*, and
what that offered is the menu in the bar. What 54 doesn't draw: **By agent**, the count of tasks and
**Find a commit**, as on 45; the **⋯** of a branch, with the pointer or the focus on its row; the other
chat's branch, and `origin/…` chips. The rows of 45 have 54's grip. In the app's shot the menu in the bar
reads *All branches*, as a chat picked there shows its own branch alone, without the release's commit. The
menu's **Land** has no arrow at its end, as it opens the panel of 46 and no menu. The menu says whose branch it is, where the image says how it opens. The lanes keep 45's colours, so the
release is violet. Choosing a branch in the menu, or a drop, opens a dialog that says what will happen
first, which the image leaves out. The dragged commit steps back in colour only, so that its text keeps
its contrast. The line under **Branches** is a hint, which the app has nowhere else; it is here as
approved, since nothing else says that a commit can be dragged.

Screens 57 and 58 are the app's around the drawing (#789). The drawing itself is the page that the
capability draws, in a frame, in the app's colours: its boxes, icons, badges for *new* and *changed*,
labels, frames and routes are its own, and so is how it scales. **What changed** says so until it is
drawn, and names the commit it started from when the chat changed one repository; of several, as in the
app's shot, the branch, with each one's commit on hover (#790). As everywhere in the app, the header has its
menu, the top bar **Overnight**, **Changes** its counts, and the tabs keep the order of 08, with
**Terminal**: Chat, Team once there is more than one agent, Changes, Terminal, Plan, Diagram, Pull request. The shots draw with the real program, which they download. **Map** is on the left bar once the project has a map, which no image shows.

Screen 59 is the app's around the drawing too (#791). The page draws the boxes, icons and routes, and dims what the
picked part has no link with; the app gives the frames the colours of **Repos**. The map isn't drawn
from the code graph (#792), so the image's line at the foot doesn't hold, and the app's replaces it: what a
lead read, at which commit of each repository. The top bar is the app's, as on every screen: *2
repositories* and **Overnight**. The counts of links and of the inbox are the demo's. **Export** also has *Open in browser*. What 59 doesn't draw: a map that is up to
date, which has no line over **Repos**; one that is being drawn; a project of one repository, without
**Repos**; and no map yet, with **Draw the map**, or the way to turn on Diagrams.

Screen 60 is built a part at a time: the **Diagrams** card with #788, and its **Plan diagrams**
with #790. **Code graph** isn't built: #792 was closed after its spike. What 60 doesn't draw: what stands
where *Installed* is while it installs, when it is off, and when Node is missing, where the switch
can't be turned on.

## Added for beyond the code (M14)

Approved by the owner on 2027-01-02 for M14 (#866). The same made-up project of two repos. The services
in the images stand in for any service a project uses; their settings, tools and values are made up.

**Production always asks**, whatever a service's access is set to: *Allow changes* is for test only. Nothing
in a repository, such as a skill, can change these settings.

| # | Screen | Image |
| --- | --- | --- |
| 61 | Connections before any: what it is for, and the services found in the code (#876) | [61-connections-empty.png](61-connections-empty.png) |
| 62 | Connections: each service, test or production, its status and what agents may do (#876) | [62-connections.png](62-connections.png) |
| 63 | One service: what agents may do, and which of its tools change something (#874, #876) | [63-connection-detail.png](63-connection-detail.png) |
| 64 | Changing a service: what it is now, what it becomes, and your OK (#874) | [64-outside-change.png](64-outside-change.png) |
| 65 | One request that changes the code and a service, in a safe order (#881) | [65-code-and-service.png](65-code-and-service.png) |
| 66 | What agents changed outside the code, and how to put it back (#882) | [66-changes-outside.png](66-changes-outside.png) |
| 67 | An issue filed from a chat: a draft you can edit, then your OK (#875) | [67-issue-draft.png](67-issue-draft.png) |
| 68 | Worktrees: what sets up each new copy, and which env file it gets (#869, #871) | [68-worktrees.png](68-worktrees.png) |
| 69 | A chat whose copy failed to set up, and the env file picked for it (#869, #871) | [69-worktree-setup.png](69-worktree-setup.png) |
| 70 | A failed check goes back to the lead, and the merge waits (#877, #878) | [70-checks-back.png](70-checks-back.png) |
| 71 | Two chats on the same files, and what their leads tell each other (#879, #884) | [71-chats-talk.png](71-chats-talk.png) |
| 72 | Tried in the app: each step, the screen sizes and the recording (#885) | [72-tried-in-app.png](72-tried-in-app.png) |
| 73 | The project map with the services around the code (#883) | [73-map-services.png](73-map-services.png) |

Each is built with the issue it names, and is shot as its nearest screen until then. 68 and 69 came with #869,
without their env files, which are #871's: the **Env file** rows and the note at the foot of 68, and in 69 the
bar about the env file and *its own env file*. *What agents changed*
(66) is a tab of Connections. A service that fails or needs you says so in its row (62), with the one step
that mends it. In 71, the notice that another chat changes the same files comes with #879 and the messages
with #884; the number of messages is an example.

64 came with #874. What it doesn't draw: **The exact call**, which opens what runs once you confirm
([ADR 0043](../adr/0043-beyond-the-code.md#who-allows-it)). *You can put it back later.* comes with #882. The
heading has the connection's own name, which has no spaces.

Where 59 and 73 differ, 73 wins: **Services** is under **Repos**, and a picked service says which code uses it,
what agents may do in it and what they last changed.

## What they settle

- **Chats.** A window is a folder and a chat is a task. A chat is Working, Waiting on you, In
  review or Done; you mark it done, and an untouched chat in review moves to Done after 14 days.
- **Progress.** Each agent shows a live checklist; edits show as cards with their changed lines;
  terminal commands fold into one line per batch.
- **Tabs.** Chat, Changes and Terminal always show; Team, Preview, Plan and Pull request only
  when they apply. The Terminal is your own shell in the chat's worktree.
- **Folders without Git** work: agents use a copy, with snapshots to review and undo.
- **Issues** come from GitHub, Linear, both, or the project itself; the Board maps every
  source's statuses onto your own columns.
- **Workflows** have steps, sub-agents (saved roles or the builder's own), gates and loops, and
  end by merging into the base branch only where the project allows it.
- **Look.** A graphite accent you can change to any colour, light and dark themes, Settings as a
  window, spend in its own Usage view.

Code in the images uses the system's monospace font; the app uses JetBrains Mono.

## The screenshot check

A screen merges only when the app's screenshot of it matches its image here. `pnpm shots`, from
the repository's root, builds the desktop app and shoots every screen at 1440 by 900 (49 and 50 at
their own sizes), in light and dark, into `shots/` beside these images (it is git-ignored):

- `shots/NN-name.png` and `shots/NN-name.dark.png`, the screen as built;
- `shots/NN-name.side.png`, the design on the left and the build on the right, for the screen's
  theme here (light, except 24, which is dark);
- `shots/NN-name.1280.png`, `.1600.png` and `.2560.png`, for the screens that use the room in
  other ways at other widths (`widths` in `apps/desktop/shots/screens.ts`), with no image to match;
  the run fails when one of them scrolls sideways;
- `shots/report.json`, per screen: how much of it differs from the image (`differs`, the share
  of pixels whose colour changed by more than a little), and why a screen could not be shot as
  the design shows it (`missing`, `error`).

`SCREENS=02,17 pnpm shots` shoots only those screens. The run shows nothing on the desktop and
uses a temporary home; its window is laid out as on a Mac, whatever it runs on, but without the
window's own buttons. It fails when it cannot reach a screen, after shooting the rest.

**On a pull request.** CI's Screenshots job shoots the screens the pull request's files can
change: those whose renderer folders it touches (`apps/desktop/shots/screens.ts`), every screen
for a file all of them draw on (`design/`, `layout/`, `styles.css`), none for a change outside
the renderer. A comment on the pull request then shows each one, design beside build, light and
dark, with its score (`.github/workflows/shots-comment.yml`; the images live on the `shots`
branch, the latest push's only). A later push that changes no renderer file leaves that comment
as it was: it names the commit its shots are of. The visual review reads both images of each
changed screen.

**The content.** The shots open the app on a demo project made for each run
(`services/agentd/tests/demo/`): OpenTicker with the images' chats, agents, checklists, edits,
messages, plan, workflows, roles, memory, local issues and spend, GitHub and Linear answers
recorded in place of the real ones, a terminal and a running page for the Preview tab. Its
clock is fixed at the demo's moment, the latest Monday at 14:24 UTC. Eight scenes cover the
screens: OpenTicker (most of them, 31 and 39 too), OpenTicker once Number roll has opened its pull request
(9), OpenTicker with nothing learned, spent or tracked (26 to 28), a folder without Git (10),
AlphaLox, a folder of two repos (29, 30, 35), Ethera, one worked hands-on, with skills, hooks and
MCP servers (32 to 34, 36 to 38), the same folder with a chat that four agents worked on and
committed (for 41 to 47, as they are built) or had its diagrams drawn for (57, 58), and no folder at all (21). What the demo can't give is said in the
report:

- The service reads its own clock, so the Usage view's week runs from the demo's Monday to the
  day the shots run.
- Screen 2's workflow menu is a list in screen 25's panel, and its shot shows that.
- A screen the app has nowhere to show yet is shot as the nearest screen, marked `missing`.

**The score ranks; the review decides.** Fonts differ (the images use the system's monospace)
and a dialog's dimmed backdrop counts as a change of every pixel behind it, so a score is no
verdict. The visual review compares the two images of each screen a pull request changes and
lists every difference: layout, spacing, type sizes and weights, colours, icons, borders and
radii, missing and extra parts, text. A difference is a blocker unless the issue names it as
intended. Markdown's own characters (`**`, a table's pipes) in a text whose source is Markdown are a
blocker too ([spec](../spec.md), item 27).
