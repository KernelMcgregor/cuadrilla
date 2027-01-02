# Changelog

The changes of each release of cuadrilla (before the renames, of openfleet and Spartito) that
matter to the people who use it. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); how the version number is chosen is
in the [versioning rule](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/releasing.md#the-version).

## [Unreleased]

## [0.4.0] - 2027-01-01

### Added

- The desktop app's status bar names the programs that can run a chat, and the Chats icon counts
  the chats that wait on you ([apps/desktop](apps/desktop/README.md#the-layout)).
- **File › New Window** (Cmd+Shift+N) in the desktop app opens another welcome screen, which now
  has the command palette, the Inbox and the state of the service. Its recent folders say how many
  chats are at work in each, or when it was opened
  ([apps/desktop](apps/desktop/README.md#opening-a-folder)).
- **Add note** in the desktop app's Memory view: write down what agents should remember, for this
  project, for all your projects or only for you, without waiting for one to suggest it
  ([apps/desktop](apps/desktop/README.md#the-memory-view)).
- A folder that is no repository but holds some one level down, such as `my-app/frontend` and
  `my-app/backend`, is a project of those repositories: agents are told which it holds, and
  `/api/state` lists each with its branch
  ([docs/concepts.md](docs/concepts.md#folders-with-several-repositories)).
- The Issues view, its board and New chat take in the GitHub issues of every repository of a folder
  that holds several, each named with its own (`frontend #12`), and an agent names one as
  `frontend#12` ([apps/desktop](apps/desktop/README.md#issue-trackers)).
- Source control, the top bar and pull requests take in every repository of a folder that holds
  several: a list with each one's branch and state, and a switcher for one of them or all
  ([apps/desktop](apps/desktop/README.md#source-control)).
- A chat in review says so over its conversation, with the open pull request, **Ask for changes** and
  **Mark done**, and the lead's last reply leads to the pull request, the changes and the preview
  ([apps/desktop](apps/desktop/README.md#the-chat-tab)).
- One agent's conversation has the agent beside it: its checklist, the files it changed, the paths it
  owns and whom it talked with. Click an agent in Progress to open it.
- The plan you approved stays in the conversation, with its text one click away, and the composer
  changes the lead's model.
- A chat's menu opens where you right-click it.
- The desktop app's Pull request tab merges the pull request, as you, after you confirm and only at
  the commits you see ([apps/desktop](apps/desktop/README.md#the-pull-request-tab)).
- In a folder that holds several repositories, a chat's Changes tab names each file's repository and
  reverts it there, and its Pull request tab has a switcher between the repositories it changed, each
  with its own merge ([apps/desktop](apps/desktop/README.md)). A pull request there can be opened as a
  chat and reviewed with agents.
- In a folder that holds several repositories, a chat shows where it works: a chip for each repository
  it changed, the repository before each file's path, a card for each in Progress with its lines and
  its tests, and in the chat list "web editing · frontend" or "both repos · PR #8, #31"
  ([apps/desktop](apps/desktop/README.md#the-chat-tab)).
- In a folder that holds several repositories, a chat has a worktree and a branch in each of them, and
  commits its work there. The folder's other files stay a copy, which you apply. A chat's worktrees
  and branches are cleaned up only when each repository it changed is merged
  ([docs/concepts.md](docs/concepts.md#folders-with-several-repositories)).
- A workflow works across them: its rules read the changes of every repository the chat changed, and
  its end opens a pull request, or merges, in each
  ([docs/workflows.md](docs/workflows.md#several-repositories)).
- Source control stages, unstages, discards and commits: each changed file has its buttons, and
  ⌘Enter in the message box commits what is staged. Discard asks first, and a new file goes to the
  Trash ([apps/desktop](apps/desktop/README.md#source-control)).
- A click on a changed file in Source control shows it before and after, side by side or inline
  ([apps/desktop](apps/desktop/README.md#source-control)).
- A click on a commit in Source control shows its whole message and the files it changed, and a
  click on one of those its diff ([apps/desktop](apps/desktop/README.md#the-commit-graph)).
- Source control shows each branch's pull request, review and checks beside it, or "No CI", and says
  when a pull request is approved ([apps/desktop](apps/desktop/README.md#source-control)).
- Source control switches, creates, renames and deletes branches: a click on the branch opens the
  list. Delete asks first and says which commits would be lost
  ([apps/desktop](apps/desktop/README.md#source-control)).
- Source control stashes your changes, new files too, and lists the stashes to apply or drop; a
  chat's branch shows its worktree in the Finder
  ([apps/desktop](apps/desktop/README.md#source-control)).
- The board groups its cards by source or assignee, and can leave out sub-issues. Columns and
  statuses can let agents write statuses back to GitHub and Linear
  ([apps/desktop](apps/desktop/README.md#the-board)).
- The desktop app's Issues view writes new issues, on GitHub, on Linear or in the project
  ([apps/desktop](apps/desktop/README.md#the-issues-view)).
- The desktop app's Workflows view has a Roles page: see the roles an agent can start with, and
  make, duplicate and edit them; a save changes only what you changed in the role's file
  ([apps/desktop](apps/desktop/README.md#the-roles-page)).
- **Start a chat with workflow…** in the desktop app's command palette opens New chat at its list of
  workflows.
- Memory has three more kinds, conventions, gotchas and the code map, which agents can propose
  ([docs/adr/0025-memory-kinds.md](docs/adr/0025-memory-kinds.md)).
- The desktop app moves a memory between this project and all your projects, names the chat and the
  day of each correction it was kept from, and says how many agents were given it
  ([apps/desktop](apps/desktop/README.md#the-memory-view)).
- The desktop app's Settings has the code font, and new sections: General (overnight mode, keep
  awake), Chats (when they move to Done, when idle agents are archived), Git and GitHub,
  Notifications, Keyboard and Advanced
  ([apps/desktop](apps/desktop/README.md#settings)).
- The desktop app's Usage view shows the chats and how many were merged, the agents' time, the workflow
  that costs least per merged pull request, the spend by workflow, and the period's costliest chats;
  it exports them as CSV ([apps/desktop](apps/desktop/README.md#the-usage-view)).
- A folder's budget and its alert can be set in the desktop app, under **Budgets and alerts** in Usage.
- The desktop app carries the GitHub CLI (`gh`) and the GitLab CLI (`glab`), so Issues and pull
  requests work on a Mac without them. A `gh` or `glab` you installed yourself is still used
  first. About cuadrilla names both, with their licence.
- Sign in to GitHub or GitLab from inside the desktop app. When `gh` or `glab` isn't signed in,
  Issues, Source control, the Pull request tab and Review requests show **Sign in to GitHub**
  (or GitLab). It
  shows the one-time code and opens the page to type it into, so no Terminal is needed.
- The service lists every skill, instruction file, hook, MCP server, built-in tool and role that
  shapes a project's agents, with the harnesses that read each. It warns when two skills share a
  name and when a skill sits in only one harness's folder
  ([configuration](docs/configuration.md#what-shapes-a-projects-agents)).
- The desktop app has a project's automation profile in Settings › **Automation**: Hands-on,
  Review or Autopilot, and a row for each thing agents may do without you. Your own defaults are
  under **Automation defaults**, and the top bar shows the profile next to the project's name
  ([apps/desktop](apps/desktop/README.md#automation)).
- A chat can have a profile of its own: the **Profile** row in New chat's settings and in an open
  chat's composer, or `profile` when a chat starts over HTTP.
- What agents may do without asking follows the project's automation profile in every agent
  program: read and edit files, also run safe commands, or everything but a deny list
  ([providers](docs/providers.md#permissions)).
- When Claude Code, OpenCode or Gemini CLI needs your approval, the turn stops and the Inbox asks.
  What you allow stays allowed in that chat.
- cuadrilla takes a chat's Git steps itself, as its automation profile says and with any program:
  it commits each step, pushes, opens the pull request as a draft or ready when the checks pass, and
  merges into the branches you list. Each step shows in the chat with its result
  ([ADR 0026](docs/adr/0026-automation-profiles.md#the-git-steps-671)).
- Commit from the Changes tab: tick the files and hunks to take, edit the drafted message, and
  **Commit**. What you untick stays in the chat's worktree. In a folder of several repositories, each
  gets its commit ([apps/desktop](apps/desktop/README.md#the-changes-tab)).
- **Open PR** in a chat's header opens its pull request: this branch into a base you pick, with a
  title and a description drafted from the chat, one for each changed repository in a folder of
  several. It pushes first, and then shows the pull request's number and state
  ([apps/desktop](apps/desktop/README.md#the-chats-header)).
- The desktop app's Workflows view has a Skills and tools page: every skill with the harnesses that
  read it and what to watch for, each opened as a page, and the instructions, tools, MCP servers,
  hooks and roles of your agents ([apps/desktop](apps/desktop/README.md#skills-and-tools)).
- A role's Tools and skills offers the folder's skills as you type.
- cuadrilla checks itself whether work is done, as the automation profile's *Done means* says: the
  project's `checks`, the Preview without console errors, a review agent that reads the diff
  against what you asked, and your OK. What fails goes back to the agent, up to the profile's
  tries; then the chat asks you. The checks show in the chat's Progress
  ([ADR 0026](docs/adr/0026-automation-profiles.md#done-means-675)).
- A workflow's step can add checks or leave some out with `done_means`
  ([docs/workflows.md](docs/workflows.md#done-means)).
- The desktop app finds what a project runs to be tried (`package.json`, `Procfile`, `Makefile`,
  `pyproject.toml`, a compose file, `.claude/launch.json`), for you to confirm or edit in
  Settings › **Run commands**. Nothing runs before you have. A chat's Terminal tab then runs them
  side by side in the chat's worktree, each with its port and **Restart**
  ([apps/desktop](apps/desktop/README.md#run-commands)).
- In a folder of several repositories, **+ New terminal** opens a shell in the one you pick.
- Agents are told of the confirmed run commands ([ADR 0029](docs/adr/0029-run-commands.md)).
- The desktop app edits your project's skills: their text as it will look or as Markdown, with the
  name and description as fields, saved to the same `SKILL.md`. A plugin's skill or one of your own
  can be copied to the project, and **New skill** makes one
  ([apps/desktop](apps/desktop/README.md#the-skill-editor)).
- A chat whose change waits for you to try it says **Ready to test**. Where the project's profile has
  the Preview start by itself (Hands-on), the desktop app runs the confirmed run commands in the
  chat's worktree and opens the page. Comment in the chat or on an element of the page: the same
  agents change the same branch, and the page loads again. **Looks good** is your OK
  ([apps/desktop](apps/desktop/README.md#ready-to-test)).
- When a skill of the project says otherwise than its automation profile on commits, pushes, pull
  requests, merges or permissions, the skill wins and Settings › **Automation** shows it: *Set by
  skill*, the skill's line, and a **Profile wins** switch for the project. Skills and tools warns of
  it too. The deny list and the branches to merge into never move
  ([ADR 0026](docs/adr/0026-automation-profiles.md#when-a-skill-says-otherwise-679)).
- Factory Droid as a provider, `droid`: agents run `droid exec` headless at the autonomy level
  their profile sets (`--auto low` for Hands-on, `medium` from Review on). The deny list goes in
  as Droid's block rules. When Droid stops at an action above its level, the Inbox asks you about
  it. Each agent gets a Factory home of its own with the `orch` MCP server added, linked to
  yours. Written from Factory's documentation and the published CLI; it hasn't run with a
  signed-in CLI yet, which #719 follows
  up ([docs/providers.md](docs/providers.md#factory-droid-droid)).
- **Open PR**, an automation profile's pull request and a workflow's `pull_request` end work in a
  repository on GitLab: they find, open and mark ready a merge request with the GitLab CLI
  (`glab`), and ask GitLab whether a branch is protected.
- **Stage hunk** and **Unstage hunk** in Source control's diff: commit some of a file's changes and
  keep the rest for later ([apps/desktop](apps/desktop/README.md#source-control)).
- A chat with a profile of its own shows where a skill says otherwise, under the **Profile** row of
  its settings, with the project's **Profile wins** switch. New chat shows it before the chat starts
  ([docs/automation.md](docs/automation.md#skills-and-the-profile)).
- A chat's workers are named for the job they do ("Fix home strip odds"), and say in one line
  what they are for. The app shows that line and the worker's role with its name, in the Team tab
  and in the chat ([names](docs/agents.md#names)).
- In a folder that holds several repositories, a chat's header has a chip for each one, with the lines
  the chat changed there or "no changes". A click shows that repository's files alone in the Changes
  tab ([apps/desktop](apps/desktop/README.md#the-chats-header)).
- The lead of such a chat says in its plan or first message which repositories the task touches, and
  why the others aren't.
- The desktop app moves: views and tabs slide in, menus and panels grow or slide from what opened
  them, lists close the gap of a row that is gone, and a state's colour fades to the next. Nothing
  waits on it. With Settings › Appearance › Reduce motion, or when the system asks for less motion,
  things only fade ([apps/desktop](apps/desktop/README.md#motion)).
- A chat in review or done starts with **What happened**: how the work ended, what changed in each
  repository, the checks that ran or did not, what is still open, and the one next step as a button.
  Its team is beside it, with what each agent was for and what it did
  ([apps/desktop](apps/desktop/README.md#the-chat-tab)).
- Source control has a **History** page: a lane for each chat, named for it, and a commit's details in
  a pane beside the list instead of between its rows. Show one chat, one branch or what one agent
  made, and find a commit by its subject, hash or author
  ([apps/desktop](apps/desktop/README.md#the-commit-graph)).
- `GET /api/inventory/instruction` gives a listed instruction file's text
  ([configuration](docs/configuration.md#what-shapes-a-projects-agents)).
- **Land** a chat's work your way, from its header, What happened, the Pull request tab or Source control:
  open a pull request, merge into the base with none, or push onto a base that hasn't moved. Each says
  what it will do first, and every changed repository lands in one go. The base can be another chat's
  branch, to stack work ([apps/desktop](apps/desktop/README.md#the-chats-header)).
- A draft pull request has **Mark ready and merge**.
- The automation profile has *How work lands*: with a pull request, or merged into the base directly
  ([docs/automation.md](docs/automation.md#the-settings)).
- **Resolve merge conflicts** in the app. When Land finds that the base changed the same lines, **Resolve
  the conflicts** merges it into the chat's branch and opens the **Conflicts** tab: keep yours, theirs or
  both, or edit the result, then finish the merge or abort it. Source control shows the same for a merge,
  a pull or a rebase that conflicts in your checkout
  ([apps/desktop](apps/desktop/README.md#conflicts)).
- **Let an agent resolve them**, in a chat: it gets both sides, what the chat is for and the base's
  commits, and you review what it wrote before the merge is finished, or undo it.
- On a wide screen, a chat has a pane beside its team with what the picked agent did, or every edit
  of the file you pick. A pull request's checks and the board's columns take the extra room too
  ([apps/desktop](apps/desktop/README.md#small-and-wide-windows)).
- A folder's first chat has a short guide: what a chat is, who works in it, where the changes are, how
  to test them and how to land the work. You can skip it, and it doesn't come back
  ([apps/desktop](apps/desktop/README.md#the-first-chats-guide)).
- The app's own words, such as lead, worktree and *Apply to folder*, say what they mean in a tooltip.
- A chat that waits for your answer says so over its conversation, with the way to its plan or its
  question.
- The desktop app's Source control groups changes by task: your checkout, then each chat's worktree
  with its changes, its commits that haven't landed and who made them. You can stage, discard and
  commit in each, show one alone, and land a chat's work from there
  ([apps/desktop](apps/desktop/README.md#source-control)).
- A file you applied to the folder from a chat says which chat it came from, until it changes again.
- Dictation works with nothing to set up: click the microphone, and it uses the Mac's own speech
  recognition, with no key, no download and no audio leaving the Mac. It shows when it is connecting
  and listening, with a live waveform of your voice, and Esc stops it
  ([apps/desktop](apps/desktop/README.md#dictation)).
- The microphone is in the Team tab's message box and in comments on a diff, a pull request, a draft
  review and an element of the preview too.
- Commit to any branch in Source control, under **Your checkout**: tick the files and the repositories,
  pick the branch each commits to, and your changes go along. One message, or one for each repository
  ([apps/desktop](apps/desktop/README.md#commit-and-push)).
- **Commit and push**, to the branch's remote, to another remote branch or a new one, or with a pull
  request. A repository with commits not pushed has a **Push** of its own.
- **New branch from…** any branch or commit, in one repository or under the same name in several.
- **New pull request** in the desktop app's Source control: from any branch into any other, in one
  repository or each one you tick, without a chat. It shows the commits and files it would bring,
  refuses an empty one, and has the lead draft the title and description if you ask
  ([apps/desktop](apps/desktop/README.md#source-control)).
- Move work between any two branches, a chat's or yours: **Merge into…**, **Rebase onto…** and
  **Cherry-pick onto…**, from a branch's menu in Source control or a chat's **⋯**. In History, drag a
  commit onto a branch to cherry-pick it there. Each says first what it will do and which files
  conflict, conflicts open in **Conflicts**, and a worktree whose agents are at work refuses it
  ([docs/usage.md](docs/usage.md#moving-work-between-branches)).
- **Branch flow**, in a project's settings: for each repository, the branch chats start from and land in,
  such as `develop`, and the one releases go into. A skill can name another, shown as *Set by skill*
  ([docs/automation.md](docs/automation.md#where-chats-start-and-land)).
- **Release**, in the top bar and over the pull requests while the work branch is ahead: one pull request
  into the release branch in every repository with changes.
- Chat branches can begin with `feature/` instead of `orch/`.
- **Quick actions:** ask in a chat for a branch, a commit, a merge, a rebase, a cherry-pick, a push or a
  pull request ("open a PR from develop into main"), in one repository or in each, and the lead does
  it on your checkouts, with no workers and no worktree. A card shows what will run and where before
  anything changes, unless your automation profile allows it; protected branches take pull requests
  only ([docs/agents.md](docs/agents.md#quick-actions)).
- **Diagrams**, in Settings › Capabilities, off by default: a chat's lead can draw a plan, a change or
  how your repositories connect as an interactive page, whichever program it runs on. Turning it on
  installs what it needs once, in cuadrilla's own folder, and turning it off removes it. It needs Node
  18 or later ([docs/capabilities.md](docs/capabilities.md#diagrams-diagrams)).
- A **Diagram** tab in the desktop app, once a chat's lead has drawn one: the drawing, what is new or
  changes in it, and **Approve the plan** while the plan waits. Click a box to trace what it calls
  ([apps/desktop](apps/desktop/README.md#diagrams)).
- A **Map** view, which shows the diagrams described in the project's `.knowledge/map/`.
- Diagrams are saved as PNG or PDF, or opened in your browser. In the app their pages reach no network,
  and a link in one asks before it opens.
- With **Diagrams** on, a chat's lead draws its plan before you review it, and once the work is done
  what changed: the project before and after, compared and checked against the Git diff
  ([capabilities](docs/capabilities.md#the-plan-and-what-changed)). Both are in the Diagram tab, and
  What happened leads to the second.
- **Plan diagrams**, in Settings › Capabilities: draw the plan every time, for large tasks or never.
- **Draw the map** in the Map view: a chat reads every repository of the project and draws one diagram of
  their parts and how they connect, in `.knowledge/map/`. Each part is linked to its file, which is
  checked against the code first ([docs/capabilities.md](docs/capabilities.md#the-project-map)).
- The map says how many commits it is behind each repository's work branch, with **Redraw** beside it. It
  is drawn again by itself once a chat has landed.
- Click a part of the map, or find it by name, to see what calls it, what it calls and the chats that
  changed it, to open its file or to ask about it. Untick a repository to leave it out.
- The lead of every chat reads the map, and knows when it is stale.
- Guides for quick actions, committing to a branch, pull requests between branches and the branch flow
  ([docs/usage.md](docs/usage.md#quick-actions)), and for what your codebase's agent and its map are
  ([docs/concepts.md](docs/concepts.md#your-codebases-agent)).
- **Attribution**, a setting in the desktop app (Settings › Git and GitHub), the dashboard and
  `cuadrilla config attribution on|off`: whether agents add attribution lines to commits and pull
  requests ([docs/configuration.md](docs/configuration.md#attribution-attribution)).
- A finished chat in the Inbox has its next step as a button (Test it, Land, Commit the changes,
  Mark done or Tell the lead how to go on), which opens the chat where you take it
  ([apps/desktop](apps/desktop/README.md#the-inbox)).
- The Memory view says what each kind of memory holds (*Gotchas*, *Conventions*, *Code map* and the
  others) when you point at it or reach it with the keyboard, and under the kind you choose for a note
  ([apps/desktop](apps/desktop/README.md#the-memory-view)).
- The workflow editor's buttons (Agent, Sub-agents, Gate, Loop and Parallel) each say what they add
  in a tooltip, under the pointer or with the keyboard
  ([apps/desktop](apps/desktop/README.md#the-workflows-panel)).
- In the desktop app, the dot of an agent, a chat or a workflow run at work pulses every two
  seconds, and the new lines of an edit fade in from their green tint, in an agent's conversation
  and in the Changes tab. With Reduce motion, the dot stays still
  ([apps/desktop](apps/desktop/README.md#motion)).

### Changed

- On macOS the desktop app's window has no separate title bar: the close, minimise and
  full-screen buttons sit in the app's top bar, next to the project's name, and the window is
  dragged by that bar.
- The desktop app's window follows its design: text in Inter, new colours, spacing and icons, and
  slimmer bars. In a narrow window the top bar's search field shrinks first and then the branch is
  cut short, so that Overnight and the Inbox always fit.
- The desktop app says errors only, in one line where they happened: a button or a view that
  changed shows what worked ([apps/desktop](apps/desktop/README.md#errors-only)).
- An edit in the workflow form keeps the file's comments
  ([apps/desktop](apps/desktop/README.md#the-workflows-panel)).
- A page of the desktop app with nothing in it keeps its layout and shows one drawing, one line and
  one button: Issues offers to connect GitHub or write an issue, Source control in a folder without
  Git offers to initialize it, and the tabs beside the chats offer to start one
  ([apps/desktop](apps/desktop/README.md#empty-pages)).
- The desktop app's Usage view shows its figures at zero and an empty chart with **Start a chat**
  before anything is spent, in place of "n/a"
  ([apps/desktop](apps/desktop/README.md#the-usage-view)).
- The Memory view keeps its layout while it is empty, with one line and **Add a note**.
- The desktop app opens a folder on **New chat**, whichever view was open last, and the composer has
  one settings button for the model, effort, workflow and branch in place of five menus
  ([apps/desktop](apps/desktop/README.md#new-chat)).
- The desktop app's chats follow their design: the chat's title, branch, model and Stop are over the
  tabs, agents have colours, replies show their formatting, edits show line numbers, and Progress
  shows the workflow's steps in a row.
- In the chat's composer Enter sends and Shift+Enter starts a new line, as in New chat. **Queue** is in
  its **+** menu.
- **Search chats** moved into the **Archive** at the foot of the sidebar; it still finds every chat.
- The **Plan review** tab is called **Plan**.
- The desktop app's Team and Changes tabs look as designed: a colour for each agent, one line with
  what it is at and the files it owns, and one box to message an agent
  ([apps/desktop](apps/desktop/README.md#the-team-tab)).
- In a chat whose agents share a worktree, the Changes tab says whose each file is, and sends what
  you ask about it to that agent ([apps/desktop](apps/desktop/README.md#the-changes-tab)).
- In a folder without Git, the desktop app's top bar says so, and a chat says that its agents work on
  a copy, with Initialize Git and Apply to folder beside it
  ([apps/desktop](apps/desktop/README.md#source-control)).
- The desktop app's Plan tab matches its design: the steps are a table with who does each and how
  long it takes, your comments are cards beside their lines, and Ask for changes and Approve plan
  are the two answers ([apps/desktop](apps/desktop/README.md#the-plan-tab)).
- The desktop app's Preview tab matches its design: one bar, the console's count in it, and the
  server's port at the foot. Picking an element of the page asks what to change right beside it,
  and sends it to the agent that owns its file
  ([apps/desktop](apps/desktop/README.md#the-preview)).
- The Pull request tab matches its design: a card for each comment, with the checks, the merge and
  the issues it closes beside them. The diff is in the Changes tab
  ([apps/desktop](apps/desktop/README.md#the-pull-request-tab)).
- The desktop app's Terminal tab matches its design: a chat can have several terminals, each named
  by the program that runs in it, a server on the chat's ports shows as a card over the terminal,
  and `` ⌃` `` shows the tab from anywhere and goes back
  ([apps/desktop](apps/desktop/README.md#the-terminal-panel)).
- The chat list says "Question for you" for a chat that asks something, and "3d" for one that last
  changed three days ago.
- Source control's sidebar follows its design: staged files apart from the rest, new files by their
  own names, and a pull request that no chat has opens as a chat with a click. Why the pull
  requests can't be read shows in their own section only.
- Source control draws your branches as VS Code's Source Control Graph does: a coloured lane for
  each, with every commit's branch, author and age, chips for tags and remote branches, and a menu
  that narrows it to one branch
  ([apps/desktop](apps/desktop/README.md#the-commit-graph)).
- The desktop app's board matches its design: cards with a bar for their sub-issues and the agent
  at work, a moved card outlined for a minute, and Columns and statuses as a panel over the board
  that saves each change at once ([apps/desktop](apps/desktop/README.md#the-board)).
- The desktop app's Issues view matches its design: a filter, a tick and a count per source, the
  views with their counts, a line per issue with the chat that works on it, and the picked issue's
  detail with its status as a menu. It opens as a list or a board, whichever you used last in that
  folder ([apps/desktop](apps/desktop/README.md#the-issues-view)).
- An issue's detail starts its chat right there: pick the workflow and the model, then Start chat
  ([apps/desktop](apps/desktop/README.md#the-issues-view)).
- The desktop app's Workflows view matches its design: a sidebar with the sources and what runs
  now, and a card per workflow with its steps, its use and a menu
  ([apps/desktop](apps/desktop/README.md#the-workflows-panel)). It shows the window's folder only;
  `cuadrilla workflow copy` copies a workflow to another project.
- The desktop app's workflow editor matches its design: the steps on a canvas with gates,
  sub-agents, loops and the end as drawn, and an inspector made for the step you pick. The Form view
  is gone; the inspector and the YAML hold all it did
  ([apps/desktop](apps/desktop/README.md#the-workflows-panel)).
- A chat on a workflow other than Default shows its run over the conversation: a card per step with
  its agent, the agents it started, the checklist of the one at work and what the end will do, and
  **Edit workflow** in its header.
- The desktop app's command palette follows its design. A chat at work says how far it is, a file the
  open chat changed says who edited it, a command shows its shortcut, and a memory is found by what
  it says ([apps/desktop](apps/desktop/README.md#the-command-palette)).
- The desktop app's Inbox follows its design: a row for each thing waiting, with its chat and when.
  A plan can be approved there, and says how many steps, workers and minutes it has. **Mark all
  read** puts the finished chats away ([apps/desktop](apps/desktop/README.md#the-inbox)).
- On macOS the desktop app draws its text as thin as its design, not bolder.
- The desktop app's Memory view follows its design, with the newest entries first.
- The desktop app's Settings window follows its design. The accent colours have names, and a preview
  shows the one picked. Skills are under Agents and models, and overnight mode is under General.
- The desktop app's Usage view follows its design: each day is stacked by program, no longer by
  model. The spend by model stays under **By model**.
- The desktop app draws Markdown wherever a text is Markdown: issues, review comments, agents'
  messages and questions, plans, memory, descriptions and `.md` files, with tables, task lists,
  links and images ([apps/desktop](apps/desktop/README.md#text-that-is-markdown)).
- A link in a text opens in your browser.
- The desktop app's Settings window is larger, with the project's sections before those of all
  projects ([apps/desktop](apps/desktop/README.md#settings)).
- Agents can no longer use `sudo`, force a push, delete a repository or publish a package, in the
  programs that take a deny list ([the list](docs/providers.md#the-deny-list)).
- A chat's work is committed when a step or a turn ends, unless its profile leaves commits to you
  (Hands-on). A pull request that a workflow opens is a draft.
- A workflow that ends in a merge also needs your automation profile to list its base branch;
  otherwise the chat waits on you ([docs/workflows.md](docs/workflows.md#endings)).
- Settings opens Skills and tools instead of a skill list of its own. How often a skill was given to
  an agent and used no longer shows in the app; `GET /api/skills` still has it.
- A step of a workflow, and a chat's commit, now wait until the work passes those checks. On
  Review, the default, that includes a review agent's turn after each change.
- Autopilot merges into a listed branch once the review has passed too, on the very files that are
  merged.
- A new chat gets a title that sums up its task in 3 to 6 words, such as *Show odds from every
  source*, instead of keeping its first line cut short. A cheap model of the chat's own program
  writes it, on Claude Code and Codex; a title you give is never replaced
  ([chat titles](docs/configuration.md#chat-titles)).
- A chat's lead shows as *Lead*, with an icon of its own, wherever the app names it: the chat's
  lines, Team, Changes, the Inbox and Usage. It was called by a cut of the task's text. The
  chat's header says its title once, and always how the chat stands.
- What an agent does with the app's own tools is said in words, such as *Lead reported the step's
  result*, instead of `mcp__orch__step_result`.
- The desktop app's Chat and Team tabs write paths short: a file of an agent's worktree from the
  worktree's top, your home folder as `~`. A batch of commands says what it did ("Ran 4 commands ·
  grep, sed, pytest"), and its details hold each command as it ran
  ([apps/desktop](apps/desktop/README.md#the-chat-tab)).
- A worker's result shows in the chat as a card, not as JSON: how it went, the summary, its commits,
  the tests and what is still open. A commit opens in Source control's graph, and **Show raw** has
  the JSON ([apps/desktop](apps/desktop/README.md#the-chat-tab)).
- A chat's branch and worktree folder are named after its title, such as
  `orch/show-odds-every-source`, and an agent with a branch of its own adds its name:
  `orch/show-odds-every-source--home-strip`. The app shows them without `orch/`, with the full
  name on hover. Branches you have already keep their names
  ([names of branches](docs/concepts.md#names-of-branches)).
- Agents write a commit as a subject of at most 72 characters, a blank line and a body that says
  why. On Claude Code, an agent whose subject is longer is told so and can reword it
  ([commit messages](docs/concepts.md#commit-messages)).
- Source control's commit box has a line for the subject and a field for an optional body, and a
  commit's details in the graph show its body as Markdown
  ([apps/desktop](apps/desktop/README.md#source-control)).
- Files a chat changed in such a folder outside any repository show as one plain line that names
  them, with **Apply**, in the chat and in the Changes tab
  ([apps/desktop](apps/desktop/README.md#the-changes-tab)).
- A chat is easier to follow: each agent's turn is a group with its name, what it is for, how long it
  took and when, open while it works and folded to its last message once it is over. cuadrilla's own
  lines are small and grey. At rest, **Showing** has **Lead only** and **Fold all**
  ([apps/desktop](apps/desktop/README.md#the-chat-tab)).
- When an agent's workers finish, the chat says so in words ("core and tests finished; still
  working: docs"), not as JSON.
- A chat's header says how it stands right after its title. Progress is shorter in a folder of
  several repositories.
- The desktop app's Team tab says what each agent is for and what it did: a card has its role, its
  purpose, the repositories, files and commits it changed, how long it worked and what that cost. A
  click on it shows its result, its commits, files and messages, and its brief on the right, with
  **All messages** for the whole chat. Nothing scrolls sideways or is cut off any more
  ([apps/desktop](apps/desktop/README.md#the-team-tab)).
- The card of a worker's result is easier to read: a check mark or a cross says how it went, and the
  tests' outcome has its colour ([apps/desktop](apps/desktop/README.md#the-chat-tab)).
- Source control's graph shows which agent made each commit, with its colour, and the chat's title
  in place of its branch's name. A commit that can't be traced to an agent says *Not known*, where
  it used to name the chat's lead
  ([apps/desktop](apps/desktop/README.md#the-commit-graph)).
- The desktop app's Skills and tools page is a compact list with the picked row beside it: a skill or
  an instruction file with its text, a tool, an MCP server, a hook or a role with its facts. The list
  stays in place, filters as you type, and tells what claude.ai synced and what each plugin brought
  from what is yours. Back or Escape closes the details
  ([apps/desktop](apps/desktop/README.md#skills-and-tools)).
- A chat's header has a **⋯** menu with **Mark done** and the chat's other actions.
- While a merge is unfinished in a chat's worktree, cuadrilla checks, commits, pushes and merges nothing
  there.
- On a small window (1360 px or less) the chat list folds to a strip of dots, and it, the team and
  the progress open over the chat. The chat's header has its repositories in one menu.
- The app opens at 1440 × 900 where the screen has the room, and its window is at least 800 px wide.
- **What happened** also names the next step when files are left to commit, or when the lead's last
  turn failed or was stopped. Over the conversation, a change that is ready to test has **Test it**
  ([apps/desktop](apps/desktop/README.md#the-chat-tab)).
- In the desktop app, Usage and a workflow's runs name models as people know them (*Opus 5.5*), not by
  their ids, and a run's results read as words
  ([apps/desktop](apps/desktop/README.md#the-usage-view)).
- The desktop app's Terminal tab says which project's worktree it opens in, without the folder
  cuadrilla keeps it in; the full path is on its hover.
- On a wide window, a role's form keeps a readable line, and names in Usage and on the board no
  longer wrap. The command palette says what to try when it finds nothing, and Settings says what
  Workflows are for.
- Fetch, Pull and Push in Source control are of every repository in the folder at once.
- A new chat's title sums up its task on OpenCode, Cursor, Gemini CLI, Antigravity CLI, Grok Build and
  Factory Droid too, written by a cheap model of the chat's own program. **Draft with Lead** of a new
  pull request works on them as well ([chat titles](docs/configuration.md#chat-titles)).
- The desktop app's motion follows its specification: the Inbox's and the tabs' counts roll to their
  new value, a row that is removed from a list fades out before its gap closes, and menus, panels
  and dialogs move a little slower and further. With Reduce motion, every fade takes 120 ms
  ([apps/desktop](apps/desktop/README.md#motion)).
- Dictated words go where the cursor is, not always at the end, and the box can be edited as soon as
  dictation stops.
- Dictation is set up in **Settings › Dictation**, where Deepgram and whisper.cpp stay as choices. The
  microphone button no longer opens a setup panel. An engine you had chosen is kept.
- Switching branch takes your uncommitted changes along where they fit, also when a changed file differs
  between the two branches. Where they conflict, it says so and changes nothing.
- History's sidebar lists the branches. What shows, such as one chat's work, is picked in a menu over
  the commits.
- A rebase, a cherry-pick or a revert that is unfinished in a chat's worktree makes the chat wait, as a
  merge does.
- New chats start from the project's work branch (`next` where there is one, else the default branch), not
  from what was checked out when the project was added.
- Agents can't push to a release branch that is apart from the work branch, and cuadrilla merges nothing
  into it by itself, also with nothing chosen where a repository has both `next` and `main`.
- A chat on Auto that changes no file, a question or a quick action, runs no workflow, and in a folder of
  several repositories it makes no worktrees
  ([docs/workflows.md](docs/workflows.md#auto)).
- Agents no longer add attribution lines to your commits and pull requests unless **Attribution**
  is on, and Claude Code's, Cursor's and Factory Droid's own are turned off for their turns.
- On a wide window, a chat that runs a workflow shows the details of the step at work beside the
  conversation: its agent's checklist, result and edits. Pick another step or worker in the cards
  over it to see theirs ([apps/desktop](apps/desktop/README.md#small-and-wide-windows)).
- Each row of Settings › **Automation** says under its name what it does
  ([apps/desktop](apps/desktop/README.md#automation)).
- On a wide window the Memory view puts its entries in two columns, and gives the entry picked the
  rest, in lines short enough to read
  ([apps/desktop](apps/desktop/README.md#the-memory-view)).
- The desktop app's Usage view says under a table what the `*` after a cost means, and a budget's last
  choice reads **When it is spent: Keep working / Start nothing new**
  ([apps/desktop](apps/desktop/README.md#the-usage-view)).

### Removed

- The desktop app's success messages, the explanations under its fields and buttons, and raw
  values such as `null` in the workflow form.
- **Snooze until…** a day: a chat is snoozed for a week.
- The list of branches over the graph, with how far each is ahead and behind and its worktree, and
  the warning for a task branch far behind the base.

### Fixed

- The desktop app opened from the Dock or Finder finds `gh`, `glab`, `uv` and the agents'
  programs: it takes your login shell's PATH at start, so a project's GitHub issues and pull
  requests show instead of "gh is not installed".
- The app's icon shows the logo in Finder's list and column views too, instead of coloured
  noise.
- In full screen on macOS, the desktop app's top bar no longer leaves room for the window's
  buttons, which macOS hides there.
- **Revert file**, **By commit** and the count of commits in the desktop app's Changes tab: the app
  refused to pass these requests on to the service
  ([apps/desktop](apps/desktop/README.md#the-changes-tab)).
- In the desktop app, a preview page no longer stays over the window after the app's page
  reloads; it comes back when the Preview tab is opened again.
- A branch added in the workflow editor, or a case drawn on its canvas, starts on a condition a
  chat can run: the result of the step before it, else `no_new_dependencies`, instead of
  `checks_pass`, which a chat refuses in a branch. The editor's check now also says why a chat
  would not start on a workflow, without stopping the save
  ([apps/desktop](apps/desktop/README.md#the-workflows-panel)).
- The desktop app runs the service it was built with: a new build with the same version kept the
  service of the build before it, so a folder with several repositories offered **Initialize Git**
  instead of listing them ([apps/desktop](apps/desktop/README.md#packaging)).
- A folder macOS doesn't let cuadrilla read says so in Source control, with a button to Privacy &
  Security, instead of looking like one without Git.
- The desktop app's Usage view says that usage couldn't be loaded and what to do, no longer "agentd
  answered 404", when the service still running is older than the app. No error of the service or of
  the update check shows a status code any more.
- After a message of yours to a worker, the chat's work is checked again and you are asked again
  whether it is done. Before, only the lead's turns did that.
- **Plan first** in a project's automation profile now does what it says. On *Always*, a chat whose
  workflow has no plan of its own starts with one, and changes nothing until you approve it, on every
  agent program. On *Large tasks*, the lead judges your request first and says whether it plans
  ([automation](docs/automation.md#plan-first)).
- The desktop app's window no longer scrolls sideways when a chat's title, branch and actions are
  longer than it is wide: they are cut short ([apps/desktop](apps/desktop/README.md#the-chats-header)).
- Nothing scrolls sideways any more, at any width: the chat's header and tabs, the board, Memory and
  Roles did on a small window.
- A chat no longer shows *In review* for a moment between the end of its turn and the checks or
  the next step that follow it: it stays *Working* until what follows is decided
  ([docs/usage.md](docs/usage.md)).
- A chat that commits more after its pull request was merged, by a merge commit or a squash, can land
  that too: **Land** is offered again, and opens a new pull request
  ([apps/desktop](apps/desktop/README.md#the-chats-header)).
- **Resolve the conflicts** in Land, and **Let an agent resolve them**, were refused by the desktop app.
- Finishing a cherry-pick whose commit changes nothing any more, as when you kept your own side, no
  longer fails.
- The desktop app's **Pick an element** box follows the window: resize it, or choose another
  device, while the box is open, and the page behind it is drawn again at the new size, with what
  you typed kept ([apps/desktop](apps/desktop/README.md#selecting-an-element)).
- A chat no longer shows *In review* for a moment between the end of a check of its work and the
  step, the turn or the question that follows it: it stays *Working* until that is decided
  ([docs/usage.md](docs/usage.md)).

### Security

- An agent can no longer answer its own request for approval, a workflow's step or change a
  project's run commands by calling the service: when the desktop app started the service, these
  need a secret that only the app holds
  ([docs/providers.md](docs/providers.md#when-an-agent-needs-your-approval)).

## [0.3.0] - 2026-12-23

### Added

- `cuadrilla workflow copy` copies a workflow and the roles it names between projects and your own
  folder, and `cuadrilla workflow import` takes a workflow file, an Archon workflow or a Claude
  Code subagent. Both say what did not carry over.
  The desktop's Workflows library has **Copy to…**, and its **Import YAML** takes Archon's files too
  ([docs/workflows.md](docs/workflows.md#copying-and-importing)).
- A guide to writing a workflow, and a section on each built-in workflow with its steps and when to
  use it. The workflows page now starts from steps, and says how a workflow uses roles
  ([workflows.md](docs/workflows.md#writing-a-workflow)).
- A chat's record shows the edits of Antigravity CLI and Grok Build agents with their files,
  counts and diffs, as it does for the other providers
  ([docs/providers.md](docs/providers.md#antigravity-cli-agy)).
- The desktop app's welcome screen has **Clone repository…**, which clones a URL into a folder you
  pick, and **New project**, which creates a folder, with Git unless you turn it off. Each then
  opens as Open Folder does, and one line says why when it can't
  ([apps/desktop](apps/desktop/README.md#opening-a-folder)).
- `GET /api/live?chat=<chat id>` also pushes the chat's record, `event: record`: its latest
  entries, then the ones that are new or changed ([usage.md](docs/usage.md)).
- The chat's Pull request tab can apply a suggested change from a review comment. **Apply
  suggestion** writes the suggested lines into the task's worktree in place of the lines the
  comment is on, and leaves the change uncommitted. It refuses, saying why, while an agent
  works in that worktree, or when those lines changed after the pull request's head.
- A workflow step's `owns` now works: while the step runs, its agent may change only those
  paths, and the agents it starts may only narrow them. A step without `owns` takes its role's
  `owns`. Owned paths need Claude, so a step on another program is refused or waits on you
  ([workflows.md](docs/workflows.md#owned-paths-on-a-step)).
- A workflow step's `read_only` now works: its agent runs without the file-writing tools, and
  cuadrilla checks the team's worktrees when the step ends. A step that changed them fails, and
  the chat waits on you ([workflows.md](docs/workflows.md#read-only-steps)).
- In the desktop app's Source control view, a folder without Git offers **Initialize Git**: it
  commits the folder's files and makes each chat's copy a worktree on a branch of its own. A
  repository with no remote has a **Remote URL** field that adds it as `origin`, so Publish can
  push the branch there ([apps/desktop](apps/desktop/README.md#source-control)).
- Source control: a pull request opened outside the app has **Open as chat**. It fetches the
  pull request's head into a local branch and opens New chat on that branch
  ([apps/desktop](apps/desktop/README.md#source-control)).
- The Issues view's **Show** has **Assigned to me**: the open GitHub and Linear issues assigned
  to you, as your `gh` login and your Linear API key's user
  ([apps/desktop](apps/desktop/README.md#the-issues-view)).
- A workflow may start with parallel steps. Your first message is the chat's task, and the
  steps start with it at once, without a turn of the chat's lead first
  ([workflows.md](docs/workflows.md#3-the-first-step)).
- Parallel steps work in a folder without Git. Each step works on a copy of the chat's copy, and
  their changes are joined into the chat's copy when they are done. Two steps that changed the
  same lines leave both versions marked in the chat's copy for you to settle
  ([workflows.md](docs/workflows.md#parallel-steps)).
- In the Changes tab, **Ask for a change** sends the agent that changed a file what to change
  in it, and a line's number opens a comment on that line of the diff for the same agent
  ([apps/desktop](apps/desktop/README.md#the-changes-tab)).
- The Changes tab lists the files **By agent** (each worker's worktree at once) and
  **By commit** beside By file, and marks who changed each file
  ([apps/desktop](apps/desktop/README.md#the-changes-tab)).
- Under the Changes tab's list of files: how many commits the branch has and whether it is
  pushed ([apps/desktop](apps/desktop/README.md#the-changes-tab)). The service's
  `GET /api/agents/<id>/code/commits` lists the branch's commits with their files
  ([usage](docs/usage.md)).
- **Revert file** in the Changes tab puts a file of a chat in a Git repository back as its
  base branch has it, as an uncommitted change, and **Put it back** undoes that
  ([apps/desktop](apps/desktop/README.md#the-changes-tab)). The service's
  `POST /api/agents/<id>/code/revert` does it ([usage](docs/usage.md)).
- The Changes tab's diff can be split: the file before the change beside it after
  ([apps/desktop](apps/desktop/README.md#the-changes-tab)).
- A parallel step of a workflow may have `sub_agents`: its agent starts agents of its own, within
  the step's own list and limit, in its worktree or on branches from it, and their work joins with
  the step's. A chat no longer refuses such a workflow. See
  [docs/workflows.md](docs/workflows.md#sub-agents).
- Overnight mode: `cuadrilla overnight on --until 07:00` lets agents act without asking until
  that time. Gates pass, plans are approved and questions get the agent's own best guess, each
  recorded as overnight mode's. Worktrees, the merge permission, protected branches, caps,
  budgets and secrets still hold. It turns itself off and leaves a morning summary
  (`cuadrilla overnight`). See [docs/overnight.md](docs/overnight.md). In the app, the
  **Overnight** button in the top bar and Settings turn it on and off, and the summary is the
  first card of the Inbox.
- The Workflows panel tries a saved workflow with steps on one of the folder's open issues. Try
  on an issue starts a `Trial: …` chat that works in its own worktree. Its end checks the rules
  and then stops before a merge or a pull request: it says what it would have done, and nothing
  is merged, pushed or opened. The issue is left as it is. The run shows in the run history,
  marked as a trial ([workflows.md](docs/workflows.md#trying-a-workflow-on-an-issue)).
- A new chat on Auto, in a project that names no default workflow, runs the workflow its lead
  picks: its first turn picks one of the workflows the chat can run with the new
  `pick_workflow` tool, and tells you which and why; the chat notes the pick, and the
  workflow's first step starts with your message. A turn that picks nothing runs `default`.
  Before, such a chat ran `default`'s team without steps
  ([workflows.md](docs/workflows.md#auto)).
- The built-in workflows have steps, and three are new: `spec-build-approve` (a spec you
  approve, a build, and a separate approver whose approval, with the checks, lets it merge or
  ask you), `loop-until-green` (one step run again until the project's checks pass) and
  `triage` (an issue's labels, size and workflow, written for you). A new chat that picks
  `default` plans in a step that you approve at a gate. A lead outside a chat runs the same
  files as one team, as before
  ([workflows.md](docs/workflows.md#built-in-workflows)).
- The desktop app edits a workflow on a canvas. The Workflows panel's new Visual view shows its
  steps, sub-agents, loops and branches. A palette adds agent steps, gates, loops, parallel
  steps, branches and the end, and an inspector edits the selected block's fields. Wiring the
  format can't hold is refused as you draw. Every edit is written into the YAML with the file's
  comments kept, and the service checks it as you edit
  ([the Workflows panel](apps/desktop/README.md#the-workflows-panel)).
- The desktop app's Workflows view opens on a library: a card for each workflow with its steps,
  where it comes from (built in, this repo or yours), how many chats used it and how many run it
  now; filters by source, the chats running a workflow now with their step, and Duplicate and
  Import YAML ([the Workflows panel](apps/desktop/README.md#the-workflows-panel)).
- In the app, a chat that runs a workflow with steps shows them in a strip over the conversation
  and in the Progress panel, the current one marked. Under the editor of a workflow, the Workflows
  view lists the project's runs of it, each step with its agent, time, cost and result
  ([workflows.md](docs/workflows.md#watching-a-run)).
- A workflow's end can merge the chat's branch into its base without you, when the project
  allows it with `allow_merge: true` in `.agents/config.yaml` on its default branch, and never
  into a branch the project lists in `protected_branches` or the host protects. The end's rules
  are checked on the exact commit merged ([workflows.md](docs/workflows.md#endings)).
- A workflow's end can write a report of the run or open a pull request: cuadrilla checks the
  end's rules, pushes the chat's branch and opens the pull request into the base branch with
  `gh`, once, and the chat is In review. When a rule or the push fails, the chat waits on you to
  try the end again or stop ([workflows.md](docs/workflows.md#endings)).
- cuadrilla checks a workflow's rules itself: `checks_pass` runs the checks your project's
  `.agents/config.yaml` names on its default branch, `max_changed_lines` counts the lines changed
  against the base branch, `allowed_paths` takes globs such as `src/**`, and
  `no_new_dependencies` reads the manifests and lockfiles of npm, pnpm, Yarn, Python, Cargo, Go
  and Bundler. A loop or a parallel block can wait for any of them, and a branch for the rules on
  the diff ([workflows.md](docs/workflows.md#rules)).
- A step of a workflow can fan out to agents (`sub_agents`): only the saved roles it names, those
  and agents its lead makes itself, or only its own; at most so many at once, in one shared or in
  separate worktrees. The instructions of an agent the lead makes are kept in the chat, and it
  gets no more access than the lead has ([workflows.md](docs/workflows.md#sub-agents)).
- Gates, loops and parallel steps run in a workflow with steps. A gate waits for you to approve,
  send the work back with a comment or stop, with an optional timeout. A loop goes back until a
  step's result or a command says it is done, and waits on you when its rounds are used up.
  Parallel steps each work on a branch of their own, which cuadrilla merges once all are done, or
  it takes the first that passes ([workflows.md](docs/workflows.md#running)).
- The desktop app's chats have a **Changes** tab: the files the chat's branch changes against its
  base branch, by folder, with the lines added and removed, and the diff of the one you pick. An
  edit card in the conversation opens its file there. In a folder without Git it shows what the
  chat changed in its copy, with **Undo changes** for a file and **Apply to folder**, which asks
  before it overwrites what changed there since
  ([apps/desktop](apps/desktop/README.md#the-changes-tab)).
- The desktop app's Source control view shows the folder's Git as VS Code does: the branch with
  Fetch, Pull and Push (Publish for a branch not on a remote yet), the uncommitted changes, the
  commits to push and to pull, each chat's branch with its state, and the open pull requests with
  their checks and the comments waiting for you, beside the branch graph. Pull only
  fast-forwards ([apps/desktop](apps/desktop/README.md#source-control)).
- The desktop app's Chats sidebar has **Search chats**: it finds any chat of the folder by its
  title or its record, archived and snoozed ones too, whatever program ran it. A result opens the
  chat, and a message continues it, from a summary when the program's session is gone
  ([apps/desktop](apps/desktop/README.md#history)).
- The desktop app's Usage view shows this week's or this month's spend, with each day's spend
  stacked by model, the weekly limit and what needs a look, and every chat's and every model's
  spend. This replaces the Token ledger panel; the limit is set in Settings
  ([apps/desktop](apps/desktop/README.md#the-usage-view)).
- Settings in the desktop app opens with ⌘, (Ctrl+, elsewhere) and from the app menu, and has
  the sections of the reviewed design that hold something today: Appearance, Agents and
  models, Skills, Workflows, and Usage and limits, where the weekly limit is set. Each says
  whether it holds your settings or the folder's
  ([apps/desktop](apps/desktop/README.md#settings)).
- The desktop app's Memory view shows the folder's memory only, sorted into kinds with their
  counts: Learned from you, then the entry types. The entry picked shows beside the list, with
  why it was saved and whom it applies to, and **Edit**, **Still valid** and **Forget**. Memory
  cards from your corrections wait under **Waiting for your OK**, to keep for this project or
  all of them. This replaces the Memory panel's project picker and filters
  ([apps/desktop](apps/desktop/README.md#the-memory-view)).
- The desktop app's Issues view has a **Board**: your columns side by side, with every source's
  issues as cards that show their source, key, title, sub-issue progress and the agent working on
  each. Drag a card, or pick its column, to change its status. A card an agent moves slides to its
  new column with a short highlight (only a fade with Reduce Motion), and the sidebar's **Live**
  list says who moved what. **Columns and statuses…** names, orders, adds and removes the columns
  and places each status of GitHub and Linear in one
  ([apps/desktop](apps/desktop/README.md#the-board)).
- The desktop app's Issues view lists the folder's issues from GitHub, Linear and its own
  `.agents/issues/` in one list, each marked with its source: Open, With a chat or Closed, and a
  tick per source. An issue's detail has **Start a chat for this issue**, which opens New chat
  with the issue attached (on the Debug workflow for a bug), and **Open chat** once it has one.
  **Connect Linear…** turns Linear on with a team and an API key. This replaces the Issues
  panel's single source and its Assign to agent
  ([apps/desktop](apps/desktop/README.md#the-issues-view)).
- The desktop app's Inbox, in the top bar, opens the chat of each card: **Open chat** goes to
  the chat at its question, and a plan's card to its Plan tab. Chats whose agents finished (In
  review) wait there too, with their result one click away, and the top bar's count adds them.
- New chat in the desktop app picks the program, model and effort the chat runs on. Each
  starts as the folder's, and only programs installed and signed in are offered. Settings has an
  **Agents and models** section for the folder's program, and its chats' model and effort
  ([apps/desktop](apps/desktop/README.md#new-chat)).
- The desktop app's Terminal, Preview, Plan review and Pull request tabs are the open chat's:
  its shells, its pages, its plan and its pull request, and nothing of another chat. A tab shows
  when it applies (Preview while a server runs for the chat, Plan review when its workflow
  plans), and `+` adds any other, which stays. The Terminal lists the servers on the chat's
  ports, each with Open in browser and Show in Preview
  ([desktop README](apps/desktop/README.md#the-chats-tabs)).
- New chat in the desktop app fills the main area, as a chat app does: a large composer with
  attach, dictation, a workflow picker (Auto runs the folder's default) and, in a Git folder,
  the branch to start from, then cards of the folder's open issues to start from. Send starts the
  chat and opens it; ⌘N opens New chat. `POST /api/projects/<name>/chats` takes a `branch`
  ([apps/desktop](apps/desktop/README.md#new-chat)).
- A new chat runs a workflow with steps, one agent step at a time: each step's lead starts in a
  new session, earlier steps hand over through files in the task folder, a step gives its result
  with the `step_result` tool, and a branch on a result skips ahead. The run keeps the workflow
  it started with and goes on at the right step after a crash or a sleep. A turn cut short is
  retried once; a cap on turns, minutes or cost, or a second failure, puts the chat in Waiting
  on you with Retry and Stop. Sub-agents, most rules and endings that merge or open a pull
  request are refused when the chat starts, until they are built
  ([workflows.md](docs/workflows.md#running)).
- The desktop app's sidebar lists the folder's chats: Working, Waiting on you, In review and
  Done, each with one line of what is happening. A chat's menu marks it done (⌘D), moves it back
  to working, snoozes, renames, archives and deletes it; the snoozed and archived chats are at
  the foot. The tree of agents is folded under them. A task started without a name is titled from
  its first line ([apps/desktop](apps/desktop/README.md#the-chat-list)).
- Roles as files in `.agents/roles/`, in a project or in `~/.agents/roles/` for all of them: a
  name, a description, the program, model and tools, the files the role may change, and its
  instructions. A project's Claude Code subagents in `.claude/agents/` are roles too, so one named
  like a built-in role, such as `reviewer`, now takes its place there (`lead` and `orchestrator`
  stay). A role that a workflow uses keeps the files it may change
  ([configuration.md](docs/configuration.md#roles)).
- A command palette in the desktop app: ⌘K searches the folder's chats, files, commands,
  workflows and memory in one box, worked by the keyboard. `>` keeps only the commands, and ⌘↵
  opens a result beside what is open. A file opens to read, in a tab of its own
  ([desktop README](apps/desktop/README.md#the-command-palette)).
- The desktop app's Team tab, for a chat with more than one agent: its agents as a tree, each with
  its model, the files it owns and its checklist, every message between them with the contracts
  marked, and a box to message one agent. Team messages in the Chat tab link to it
  ([apps/desktop](apps/desktop/README.md#the-team-tab)).
- The desktop app's Chat tab, in place of the Session tab: the chat as a conversation, your
  messages and its lead's replies, with its whole team's work in it. A file an agent edits shows
  as a card with its changed lines, the commands it runs fold to one line (a failure opens by
  itself), and team messages and other tool uses are quiet lines. A live line says what each
  agent does now, and Progress beside it shows each agent's checklist. Showing picks everyone or
  one agent; Stop stops the chat's agents at work
  ([apps/desktop](apps/desktop/README.md#the-chat-tab)).
- Linear as an issue source, for the desktop app's coming Issues view and board: a team's issues,
  sub-issues and comments next to GitHub's and the project's own, read every two minutes within
  Linear's rate limit. The API key is kept encrypted with the OS keychain. Each team's statuses
  map onto the board's columns, and a new status shows as Unmapped until you place it. An issue
  linked in both GitHub and Linear shows once. Leads can move Linear issues once you allow it
  ([desktop README](apps/desktop/README.md#issue-trackers)).
- Workflow files can have steps: agent steps with sub-agents, gates, loops, parallel steps,
  branches and an end that merges, opens a pull request, writes a report or does nothing, with
  conditions on rules and on each step's declared results. A file with steps is checked and shown
  by `cuadrilla workflow show`; a new chat runs its agent steps (above). Files without steps
  work as before, as one step. `.agents/config.yaml` can name the project's `base`
  branch and its `checks` ([workflows.md](docs/workflows.md#workflows-with-steps)).
- Memory learned from your corrections: when you correct an agent the same way twice in a project
  ("no, use pnpm"), a memory card suggests remembering it, with your words as evidence. Keep it
  for this project, in `.knowledge/learned/`, or for all your projects; nothing is saved without
  your OK. Messages that look like they hold a secret are left out
  ([agents.md](docs/agents.md#learned-from-your-corrections)).
- Any folder opens, with or without Git. In a folder without Git each chat works on a copy of it
  (instant where the disk can share the blocks), without what `.gitignore` files exclude,
  packages and caches, and files over 100 MB; the chat says what was left out. Snapshots are taken
  before and after each change, so a file can be put back as it was. The folder itself changes
  only when a chat's changes are applied to it, and never over a change of yours without asking.
  Initializing Git turns the chats' copies into worktrees with branches. Snapshots, undo, apply
  and initialize are in the JSON API, for the desktop app's coming screens; the app hides Graph
  and Pull request in such a folder
  ([concepts.md](docs/concepts.md#folders-without-git)).
- Issues from several places at once, for the desktop app's coming Issues view and board: the
  repository's GitHub issues, with their status in a GitHub Project if you choose one, and the
  project's own, one Markdown file each in `.agents/issues/`. A status changed in the app shows at
  once, and waits while GitHub can't be reached. A lead can move the issue its chat works on:
  local issues from the start, GitHub's once you allow it
  ([agents.md](docs/agents.md#issue-statuses)).
- Live checklists in the JSON API, for the desktop app's coming Progress panel: the steps each
  agent of a chat works through, pending, in progress or done, pushed as they change. They come
  from the agent's own task list, todos or plan, or else from its lead's plan. Agents on Claude
  Code now get its task tools for this, whatever their role's `tools` list
  ([providers.md](docs/providers.md#checklists)).
- A chat's record tells what each edit changed, for the desktop app's coming edit cards: the
  file, the lines added and removed, the diff and the agent. Commands an agent runs one after
  another are one entry, each with its exit code and how long it took. This works for Claude
  Code, Codex, OpenCode, Cursor and Gemini CLI
  ([usage](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/usage.md)).
- Each chat has ports of its own, so two chats can run the same dev server side by side: `PORT` and
  `ORCH_PORTS` are set for its agents, its terminals and its dev servers. A server that starts in a
  chat, whoever started it, is found and noted in the chat with its port, and a dev server that
  cannot have its port says which chat holds it
  ([configuration.md](docs/configuration.md#ports-per-chat)).
- The desktop app has a designed look, light and dark, and you choose how it appears:
  **Appearance** in Settings sets the theme (or follows the system), the accent (graphite, or any
  colour), the density and the text size
  ([the app's README](https://github.com/KernelMcgregor/cuadrilla/blob/main/apps/desktop/README.md#appearance)).
- Chats have states in the JSON API, for the desktop app's coming chat list: working, waiting on
  you, in review (the agents have finished) and done. You mark a chat done, move it back to
  working, snooze it for a week or until a date, or delete it with its worktrees and local
  branches. A chat in review moves to done by itself after 14 idle days, and says so;
  `cuadrilla config done-after` changes the number of days or turns it off
  ([configuration.md](docs/configuration.md#chats-done-by-themselves-done_after_days)).
- Grok Build (`grok`) is the seventh supported harness: the CLI of Cursor's successor runs an
  agent's turns headless and resumes its session, with its cost when xAI reports one.
  `cuadrilla providers` checks its version and whether a login is there. The `cursor` provider
  stays for Cursor's own CLI. It reports no context size, and has not been tried with a
  signed-in CLI yet ([providers.md](docs/providers.md#grok-build-grok)).
- Antigravity CLI (`agy`) is the sixth supported harness: Google's CLI for personal accounts
  (free, Google AI Pro and Ultra) runs an agent's turns headless, resumes its conversation and
  takes effort and answer schemas. `cuadrilla providers` checks its version and login. Its agents
  cannot reach the `orch` tools yet, so they work alone; it reports no cost and no context size,
  and has not been tried with a signed-in CLI yet
  ([providers.md](docs/providers.md#antigravity-cli-agy), which also says which Google account
  needs which CLI).
- Gemini CLI (`gemini`) is the fifth supported harness: Google's CLI runs an agent's turns
  headless and resumes its session. `cuadrilla providers` checks its version and which login is
  set. Google serves this CLI only to Gemini Code Assist licences and paid API or Vertex AI
  keys. It reports no cost and no context size, and has not been tried with a signed-in CLI yet
  ([providers.md](docs/providers.md#gemini-cli-gemini)).
- The full record of every chat: messages, replies, tool uses, test runs and team messages are
  kept in cuadrilla's own database, in one shape for every supported harness,
  until you delete the chat. In tool input and output, tokens of well-known formats are replaced
  by `[redacted]`; other secrets stay
  ([state.md](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/state.md#what-a-backup-holds)).
  The JSON API searches a project's chats by text and reads a chat's record
  ([usage](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/usage.md)).
- A chat goes on after its session is gone (Claude Code deletes its sessions after 30 days): the
  next message starts a new session from a summary of the chat's record, with a line in the
  chat. Before, the turn failed, or the agent had silently forgotten the conversation
  ([providers.md](docs/providers.md#when-a-conversations-session-is-gone)).
- DeepSeek, Grok and the other models connected in OpenCode, for the desktop app's coming model
  picker: `GET /api/models` lists the models of every available provider in one shape, each with
  the vendor it comes from. **Check again** (`?refresh=1`) now asks the CLIs for their models
  anew, so a provider connected in OpenCode shows up without restarting the service
  ([providers.md](docs/providers.md#connecting-deepseek-grok-or-a-local-model)).
- Cursor (`cursor`) is the fourth supported harness: its CLI, `cursor-agent`, runs an agent's
  turns headless in Cursor's sandbox and resumes its chat. `cuadrilla providers` checks its
  version and login, and says when a team's administrator has turned headless mode off. It
  reports no cost and no context size. It has not been tried with a signed-in CLI yet; the
  `grok` CLI that Cursor now points to is not supported
  ([providers.md](docs/providers.md#cursor-cursor)).
- Open Folder in the desktop app: **File › Open Folder…** (Cmd+O) and a welcome screen with the
  recent folders. A folder's git repository becomes a project by itself, with an offer to run
  `git init` where there is none, and each folder has a window and a panel layout of its own (it
  starts from the default layout)
  ([apps/desktop](apps/desktop/README.md#opening-a-folder)).
- Chats in the service, for the desktop app's coming redesign: list a project's chats, start one
  from a message, rename and archive it over the JSON API. A chat starts without a worktree and
  gets one when you ask for a change
  ([usage](https://github.com/KernelMcgregor/cuadrilla/blob/main/docs/usage.md)). A message to
  the project lead (`cuadrilla ask`) no longer lands in a task's lead when the project has no
  lead yet.
- cuadrilla as a Mac application. `pnpm package` builds `cuadrilla.app` and a `.dmg`, unsigned
  for now. The app carries the service and uv; its first launch installs Python 3.14 and the
  service into `~/Library/Application Support/cuadrilla/`, and it then runs with the real home
  and port 8787 without a terminal. `cuadrilla upgrade` in the app's environment says to
  replace the app ([README](README.md#the-mac-app), [apps/desktop](apps/desktop/README.md#packaging)).
- **cuadrilla › Install Command Line Tool…** in the Mac app links `/usr/local/bin/cuadrilla` to
  the app's own `cuadrilla` command, asking for an administrator's password where needed. It
  never replaces a file or another link that is already there
  ([apps/desktop](apps/desktop/README.md#packaging)).
- The desktop app says when a newer release of cuadrilla is out: the status bar links to the
  release's page, and **cuadrilla › Check for Updates…** asks any time. The packaged app asks
  GitHub once at launch (`OPENFLEET_UPDATE_CHECK=off` turns that off); nothing is downloaded
  ([apps/desktop](apps/desktop/README.md#updates)).
- Linear issues in the desktop app's Issues panel. A project can take its issues from a Linear
  team (**Issues from** › **Linear**, with the key in `LINEAR_API_KEY`). The panel lists the
  team's open issues as `ENG-123`, with the same filters, and **Assign to agent** starts their
  tasks under the same rules. Linear is only read: nothing is labelled or commented there
  ([apps/desktop](apps/desktop/README.md#issues-from-linear)).
- Plan review in the desktop app. **Review plan** in the Inbox opens the plan in a Plan review
  tab, rendered as Markdown under its heading. Comment on any line and send the comments back
  with **Keep planning**, edit the plan and **Approve with my edits**, or **Approve** it.
  Earlier versions are one click away
  ([apps/desktop](apps/desktop/README.md#the-plan-review-tab)).
- An Inbox in the desktop app, in place of the Questions panel. It lists everything waiting on
  you: questions and question cards, which you answer with an option or in your own words
  (dictation too), memory cards, which you answer with a scope, and plan reviews. Each card
  says who asked and what happens until you answer
  ([apps/desktop](apps/desktop/README.md#the-inbox)).
- The service serves a plan review's plan: `/api/decisions/<number>/plan` returns the plan
  with its heading, the submitted copy and its earlier versions. Posting to it saves your
  edits before Approve with my edits. Each listed decision also says what happens until you
  answer it ([docs/plans.md](docs/plans.md#answering), [docs/agents.md](docs/agents.md#decisions)).
- See which memory entries an agent was given: `cuadrilla memory --agent AGENT` lists the
  entries its latest turn's Memory section held, and the agent view's **About** shows them
  too ([docs/usage.md](docs/usage.md#memory)).
- Dictation on this machine. In the dictation settings (right-click the microphone button),
  choose **On this machine**: whisper.cpp turns what you say into text locally, with no key and
  nothing sent anywhere. It needs `whisper-server` (`brew install whisper-cpp`) and a one-time
  download of its 148 MB speech model
  ([apps/desktop](apps/desktop/README.md#dictation), ADR 0009).
- Plain Claude Code sessions read memory too. A memory write imports the user index into
  `~/.claude/CLAUDE.md` and the project's indexes into `.claude/rules/agents-memory.md`, which
  says which memory wins; a global user entry is marked `global` in the index
  ([docs/agents.md](docs/agents.md#in-plain-claude-code)). Claude agents leave that rules
  file out of their turns: their Memory section already lists the same entries.
- The curator turns the day's memory log and its task's reports into memory candidates. A
  correction that came up more than once reaches you as one memory card, for the agent that
  started the curator; one that memory or an open card already holds isn't asked again
  ([docs/agents.md](docs/agents.md#the-curators-memory-candidates)).
- Review requests, in the desktop app's Pull request panel. It lists the open pull requests
  that wait for your review. **Review with agents** fetches one's head, a fork's too, and
  starts the read-only `review-pr` team on it in a worktree of its own, as the lead
  `review-<N>`. Its answer opens in the panel as a draft review: edit the verdict, the text
  and the line comments, then **Submit review** and confirm. Nothing is posted to the host
  until you confirm, and a posted review shows as posted, so it isn't posted twice
  ([apps/desktop](apps/desktop/README.md#the-draft-review)).
- Mark a user memory entry global without editing its file: `cuadrilla memory edit ENTRY_ID
  -s user --global` (or `--no-global`), or **Global** in the Memory window's edit dialog.
  Listings show such an entry as `[global]`, the window as a **global** chip
  ([docs/usage.md](docs/usage.md#memory)).
- An Issues panel in the desktop app. It shows a project's open issues, grouped by milestone or
  by label, and filters them to the ones assigned to you, the ones an agent may take, or the
  ones that aren't blocked. Each issue shows the open issues blocking it, its task, the task's
  branch and that branch's pull request
  ([apps/desktop](apps/desktop/README.md#the-issues-panel)).
- Assign to agent, from the Issues panel. New task opens from the issue, and the issue's text
  is quoted to the lead as untrusted data. Start reads the issue again and refuses an epic, an
  issue that needs its owner, or one that is blocked. Otherwise it starts the lead `issue-<N>`,
  labels the issue `status: agent working` and comments the task's branch on it. New task's
  Workflow field lists the project's workflows, and its default is now the project's own
  ([apps/desktop](apps/desktop/README.md#assign-to-agent)).
- A workflow's `team.worktrees` applies at run time. In a `shared` task (`default` and most
  built-ins), the lead's workers start in the task's one worktree; in a `separate` task
  (`best-of-n`, `debug`), each gets its own. The lead's `Team` line says which
  ([workflows.md](docs/workflows.md#worktrees)).
- Dictation in the desktop app. A microphone button on the composer and the New task dialog:
  tap to start and stop, or hold while you talk. It streams to Deepgram with your project and
  agent names as hints; the API key is kept encrypted with the system keychain
  ([apps/desktop](apps/desktop/README.md#dictation), ADR 0009).
- Your answers become memory candidates. Each question you answer is proposed for memory on a
  card of its own (This project, All projects, Private or Don't remember), as type `decision`
  in `answers.md` with the question as its source. An answer you keep is never asked again,
  even after the decision is gone ([agents.md](docs/agents.md#writing-memory)).
- Task estimates in the token ledger. A lead records what its task should cost with
  `set_task_estimate` after sizing it, and you can set, show or remove it with
  `cuadrilla estimate AGENT [AMOUNT] [--clear]`. The desktop app's Token ledger panel flags a
  task that spent past its estimate ([usage.md](docs/usage.md#cost-and-budgets)).
- A daily memory log. Each finished turn and each compaction of an agent in a project adds a
  line to `.agents/memory/log/YYYY-MM-DD.md`: the agent, its role, the run and its summary
  (a compaction: what the last turn did). The folder is kept out of git, and notes that look
  like secrets are left out ([agents.md](docs/agents.md#the-daily-log)).
- Writing memory with your confirmation. A lead proposes an entry with `propose_memory`, from
  your correction, a "remember ..." request or a worker's result, whose new `memory` field lists
  candidates; you choose This project, All projects, Private or Don't remember on a decision
  card, and only then is it written. An entry with the same title and other text in that place
  is superseded, not kept beside the new one ([agents.md](docs/agents.md#writing-memory)).
- Select an element in the desktop app's preview to chat about it. **Select** in the Preview
  panel lets you point at the page, as the browser's inspector does; the element you click
  goes to the composer of the agent that opened the tab (else the agent of its worktree), with
  its selector, HTML, text, computed styles, box, a screenshot and, when the build tags it with
  `data-source` or React's dev build records it, the file and line that made it.
- `packages/source-tags`, a Vite plugin for an app's dev server that tags each JSX element with
  `data-source="file:line:col"`, so an element selected in the preview maps to the line that
  made it ([packages/source-tags](packages/source-tags/README.md)).
- An element selected in the preview of a React 19 app maps to its source without tags too:
  the desktop app follows React's record of where the element's JSX ran back through the dev
  server's source map.
- The built-in `frontier` workflow: a Fable lead with Opus workers, for hard or high-stakes
  work. Fable spends usage credits, so a lead whose workflow runs a role on Fable needs your
  consent, `cuadrilla config fable-usage-credits on` (off by default; also in the dashboard's
  Settings), and an account whose model list offers Fable; otherwise it runs `default` and its
  note says why ([workflows.md](docs/workflows.md#fable)).
- Six more built-in workflows next to `default`: `solo` (one Sonnet agent with an Opus
  advisor), `budget` (an `opusplan` lead and a cheaper team), `review-pr` (a read-only team
  reviews a pull request), `research` (read-only explorers and a report), `best-of-n`
  (competing approaches in separate worktrees) and `debug` (competing hypotheses for a bug).
  `cuadrilla workflow list` shows each with when to use it
  ([workflows.md](docs/workflows.md#built-in-workflows)).
- Choose a task's workflow when its lead starts: `cuadrilla spawn -r lead --workflow NAME`,
  `workflow` in the `spawn_agent` tool and in `POST /api/agents`. A repo sets its default in
  `.agents/config.yaml` (`workflow: NAME`); without either a lead runs its task's workflow,
  else the built-in `default`. An unknown or invalid workflow is refused before the lead
  exists, and the lead keeps the workflow it started with when the repo's default changes.
- A project's vendored agent definitions are roles. A Claude Code agent file under
  `.agents/agents/vendor/<set>/` that its set's `vendor.toml` lists as `reviewed` can be given
  to a sub-agent with `spawn_agent(role=…)` and is listed by `list_roles`; cuadrilla-only keys
  go in a `[role.<name>]` table so the file stays as it is upstream. This repository vendors
  Everything Claude Code's `python-reviewer` and `typescript-reviewer`, read-only, each with
  its language's patterns skill ([configuration.md](docs/configuration.md#vendored-agents)).
- A question gate. Before planning, a lead checks its memory, the knowledge base and the
  project's earlier answers (its `## Workflow` section lists the last 10) and asks only what
  they leave open; a question you answered before in the project gets your earlier answer
  back instead of a new decision ([agents.md](docs/agents.md#decisions)).
- Question cards. An agent can put up to six questions, each with options, on one decision
  (`request_decision`'s `more`); you answer them together in the dashboard's Decisions window
  or with `cuadrilla decide ID ANSWER...`, and the agent gets every answer in one message. The
  desktop app's Session panel shows each question with its answer.
- Worker questions go through the lead. A task's other agents are told to check memory first,
  ask their lead with a blocking message, and wait or go on with a stated assumption as the
  workflow's question gate says. A lead forwards a question it cannot answer with
  `request_decision`'s `for_message`, and your answer goes back to the agent that asked. If
  the decision is withdrawn instead, or the lead is removed, that agent is told no answer will
  come ([agents.md](docs/agents.md#questions-from-a-team)).
- Agents read memory. Every agent's system prompt lists the memory entries that apply to it,
  each with the date it was last validated: user memory and its project's project and private
  memory, entries with `paths` only for agents whose owned paths they match. Private wins over
  project, and project over user, unless a user entry is marked `global: true`. A new
  `memory_read` tool, which workers get too, reads a topic's entries in full
  ([agents.md](docs/agents.md#memory)).
- Team awareness. Every agent's system prompt lists its team (each member's role and owned
  paths) and the messaging rules, and the identity file each agent keeps
  (`.agents/identity/<agent-id>.md`: its role, owned paths and current focus) is given back
  at the start of every session, so it survives a compaction
  ([agents.md](docs/agents.md#team-and-identity)).
- Leads size their team with a built-in `lead-task` skill, preloaded on every lead's turn in
  any project: read the issue, the knowledge base and memory; one worker for small work, two
  or three on separate paths for large work; owned paths, done conditions and contract files
  per slice; the workflow's worker model by default and `hard-worker` only for hard slices;
  the plan with why each agent exists; and a brief template for each worker. A project's own
  `lead-task` replaces it. The lead's `## Workflow` section now states the team limits, and,
  without a plan gate, the file the plan goes to.
- Per-role models in the settings. `cuadrilla config set --role ROLE` sets a role's model,
  effort and Claude advisor per provider, globally or with `-p` for one project, without copying
  the role file; the values win over the role file's and the tier's. `cuadrilla config show`
  lists them and the dashboard's Settings window has a Per role tab
  ([configuration.md](docs/configuration.md#per-role-models-role_models)).
- Attachments in the Session panel's composer: a file of the agent's worktree, the text
  selected in its terminal, or one hunk of its changes, written into the message.
- The Session panel's composer: **Queue** a message for an agent's next turn without starting
  one (the service's new `POST /api/agents/<id>/inbox`, sender `user`), or **Send now** to start
  a turn. A queued message shows in the session until a turn reads it.
- The desktop app's Session panel: open an agent from the Tasks panel (its name, or **Open
  session** in its menu) to see its prompts and replies, its tool calls folded into groups, the
  bus messages it sent or received and the decisions it asked for, in time order, with its
  routed skills, owned paths and the memory it reads. New events stream in. The service's
  `GET /api/agents/<id>/events` now gives the agent's `skills` and `owned_paths`, its latest
  `messages` and its `decisions` ([apps/desktop/README.md](apps/desktop/README.md)).
- The desktop app's Workflows panel: edit a workflow file in a form generated from its JSON
  Schema, or as YAML, with the first mistake shown at its field; save it to the repo's or your
  `.agents/workflows/`, a built-in one as a copy. The service gives it through
  `/api/workflows`, `/api/workflows/schema`, `/api/workflows/check` and `/api/workflows/save`
  ([apps/desktop/README.md](apps/desktop/README.md)).
- The desktop app's Skills panel: a project's skills by source, with their trust and how often
  they were routed to its agents and invoked, a filter, each skill's details and the skills that
  could not be read. The service gives it through `GET /api/skills?project=`
  ([apps/desktop/README.md](apps/desktop/README.md)).
- The desktop app's Memory panel: the user memory and a project's project and private memory
  as cards, filtered by scope, type and text, with the stale and conflict flags; edit an entry,
  mark it still valid or delete it ([apps/desktop/README.md](apps/desktop/README.md)).
- The desktop app's Graph panel: a project's commits on every branch, each agent's badge at
  the head of the branch it works on (a click shows its session), each branch's count of
  commits ahead of and behind the base, its open pull or merge request with checks and
  unresolved threads (GitHub or GitLab, through your `gh` or `glab` sign-in), and a warning when
  a `task/…` branch falls more than 20 commits behind
  ([apps/desktop/README.md](apps/desktop/README.md)).
- The desktop app's Pull request panel: the selected agent's task's pull or merge request, with
  its checks (**Show log** on a failed one reads the end of its log) and its diff by file, each
  review thread under the line it points at. A bot's comments, CodeRabbit's included, carry a
  badge, known by the account; on GitLab, name more bot accounts in `OPENFLEET_GITLAB_BOTS`
  ([apps/desktop/README.md](apps/desktop/README.md#the-pull-request-panel)).
- Review threads go to the agent that owns the code. In the Pull request panel, **Send to
  agent** on a thread, or **Send all unresolved**, sends the task's lead one message with each
  thread's file, line and comments and the agent that owns the file. The lead passes them on,
  replies on each thread once the fix is pushed, and resolves it only if you allowed that when
  sending. `/api/state` now gives each agent's `owned_paths`
  ([apps/desktop/README.md](apps/desktop/README.md#sending-review-threads-to-the-lead)).
- Clean up a merged task. Once its pull request is merged, the Pull request panel's **Clean up
  the task** removes the lead and its agents with their worktrees and local branches
  (`POST /api/agents/<lead>/cleanup`). It refuses, changing nothing, while any of them has
  commits the merged pull request lacks or uncommitted changes. A lead now starts the curator
  before it opens the pull request, so the knowledge base's notes are part of what you merge
  ([apps/desktop/README.md](apps/desktop/README.md#after-you-merge)).
- The desktop app's Terminal panel: **Open terminal** in an agent's menu opens a shell in its
  worktree, one per agent, as a tab. The shells run in the app's main process, so a reload of
  the window keeps them and their output; a tab is marked when its terminal asks for attention
  (OSC 9 or OSC 777).
- Take-over in the desktop app: **Take over** in an agent's menu continues its conversation
  in a terminal (`claude --resume`) while its turns wait; **Hand back**, leaving the CLI,
  closing the tab or quitting the app gives it back, and the queued turns run in order.
- The desktop app's Token ledger panel: the recorded spend per task, agent and day, the week's
  spend against a weekly limit you enter in USD, and a flag for a lead whose context keeps
  growing ([apps/desktop/README.md](apps/desktop/README.md)). The service gives it through
  `GET /api/ledger`, and keeps the limit as the global setting `weekly_limit_usd`.
- Take-over: `cuadrilla attach` now pauses the agent while you drive its session, so no
  headless turn starts alongside you; messages queue and run in order when you leave. The
  state shows `paused_by_user`, `POST /api/agents/{id}/takeover` and `/handback` do the same
  for the desktop app, and `cuadrilla handback` clears a take-over left behind.
- `GET /api/live`: the dashboard's state, and with `?agent=` an agent's new events, pushed as
  server-sent events when they change, for the desktop app; a client that reconnects with its
  `Last-Event-ID` gets only what changed since.
- The desktop app's first skeleton in `apps/desktop/` (Electron, TypeScript and React):
  `pnpm dev` opens a window that shows the service's health. The app uses a running service
  of the same `ORCH_HOME`, starts one when none answers and restarts it when it dies
  ([apps/desktop/README.md](apps/desktop/README.md)). In development it refuses to start
  unless `ORCH_HOME` and `OPENFLEET_SERVICE_PORT` name a home other than `~/.orchestrator`
  and a port other than 8787.
- The desktop app's IDE layout: tasks and issues on the left, tabs for session, terminal,
  preview, graph and pull request in the centre, and message bus, token ledger, questions and
  memory on the right. Columns resize, panels fold and move between areas (drag them, or use
  their "⋯" menu), and the arrangement is saved in `<ORCH_HOME>/desktop/layouts/`. The panels
  are placeholders until their screens are built.
- The desktop app's way to the service, for the IDE's screens. Its main process calls a few
  routes on the window's behalf: the state, spawning an agent, and an agent's stop, compact,
  archive and model. It refuses any other route. While the service runs, it reads the live
  state (`GET /api/live`) and passes each change to the windows
  ([apps/desktop/README.md](apps/desktop/README.md)).
- The desktop app's Tasks panel shows each project's agents as a live tree. Each agent shows a
  status dot, its model, how full its context is, and a "Waiting on you" badge while it has a
  question open. Its `⋯` menu stops, compacts or archives it, or changes its model and effort.
- The desktop app's New task dialog starts a task in a registered project, from free text and a
  base branch: a lead agent in a worktree of its own. The workflow is the default until
  workflow files exist.
- Skill routing. A sub-agent with owned paths, or skills or tags named in `spawn_agent`'s new
  `skills` and `skill_tags`, starts with at most 8 skills that fit its slice (by their `paths`,
  then tags, then name), preloaded into its system prompt; with Claude Code every other skill
  is hidden from it. Each turn logs the routed skills' size against every skill's, and each
  skill an agent invokes is logged ([configuration.md](docs/configuration.md#skill-routing)).
- A vendored skill routed to a Claude agent comes with its set's `[claude.<skill>]` table from
  `vendor.toml` merged into its frontmatter; other providers get the skill as it is. The
  skill registry lists the table as `claude_overlay`, and a bad one under `problems`
  ([configuration.md](docs/configuration.md#skill-registry)).
- Leads start each turn with superpowers' `using-superpowers` skill preloaded, when the project
  can route it (a reviewed vendored copy, or a repo or user one); workers never get it
  ([configuration.md](docs/configuration.md#skill-routing)).
- Workflow files: YAML files in a repo's `.agents/workflows/`, in `~/.agents/workflows/` or
  built in that set a task's roles and models, team, message bus policy, gates, review and
  finish, checked against a JSON Schema when they load. An unknown model, a lead weaker than
  its workers, the message bus turned off and a team of zero fail with a clear message.
  `cuadrilla workflow list` and `cuadrilla workflow show NAME` list and check them. A built-in
  `default` workflow ships. Choosing a workflow for a task comes later.
- A task runs its workflow's roles. A lead's first turn writes them into
  `.agents/tasks/<task>/roles/`, and the task's agents on Claude run with the workflow's
  model, effort, advisor, tools and skills; an edited role file there is kept. A lead with no
  workflow runs the built-in `default`: an Opus lead at high effort, and Sonnet workers with
  an Opus advisor ([workflows.md](docs/workflows.md#at-run-time)).
- Team limits. `spawn_agent` refuses a sub-agent past the workflow's `team.max_subagents`
  running at once, and, when `team.hard_slice_worker` is false, a `hard-worker` or a model
  stronger than the workflow's worker, saying why
  ([workflows.md](docs/workflows.md#team-limits)).
- Message bus settings from the workflow. A task's `messaging.cap_chars`,
  `messaging.blocking_budget`, `messaging.scope` (`task` lets any agent of the task message any
  other) and `messaging.digest` apply to its agents, held within safe bounds
  ([workflows.md](docs/workflows.md#message-bus)).
- Workflow gates. A lead whose workflow sets `gates.plan` starts in plan mode, and its plan
  waits for your approval; the built-in `default` does, so a new Claude lead now plans first.
  The lead's system prompt states `gates.questions` (`wait` or `assume`) and `gates.pr` (ask
  you with `request_decision` before a pull request)
  ([workflows.md](docs/workflows.md#gates)).
- Finishing as the workflow says. With `finish.commits: lead` (the default) the agents that
  share the lead's worktree may not commit: on Claude a hook refuses `git commit`. The lead's
  system prompt states whether it opens a pull request (`finish.pr`) and starts the curator
  (`finish.curator`); with `finish.curator: false`, `spawn_agent` refuses the curator
  ([workflows.md](docs/workflows.md#finish)).
- Plan review. `cuadrilla spawn --plan` (and `spawn_agent(plan: true)`) has an agent plan
  first, in Claude Code's plan mode. Its plan, with the required sections, goes to
  `.agents/tasks/<task>/plans/`, and you approve it, approve it with your edits, or send it
  back with comments that quote its lines (`cuadrilla decide`). A lead reviews its workers'
  plans with `review_plan` ([plans.md](docs/plans.md)).
- Messaging for every agent. Every agent now gets the `orch` MCP server; one that is not a
  lead sees only the new `post_message`, `read_inbox` and `list_team` tools. An agent may
  message its parent and siblings, and a lead every agent below it; a body is at most 2,000
  characters (longer ones go in a file under `.agents/notes/`), and a worker may send 5
  blocking messages ([agents.md](docs/agents.md#messages)).
- Message delivery. Waiting messages are put at the start of the recipient's next turn,
  each exactly once; a blocking message starts a turn, and one to a worker that has finished
  its task goes to its lead ([agents.md](docs/agents.md#messages)). Deleting an agent
  withdraws its waiting messages, and removing a project deletes its messages.
- A digest of team messages for leads. When a lead's agents finish, the notification lists,
  for each, how many messages it sent and received during that work, its contract questions
  and whether it spent its blocking messages; every message is in full in a `messages.md`
  file the notification names ([agents.md](docs/agents.md#notifications)).
- The message bus in the dashboard. **Messages** in an agent's header shows its team's
  messages as a thread, with each one waiting, delivered or withdrawn; the routes
  `/api/agents/<id>/inbox` and `/api/teams/<lead-id>/messages` serve them
  ([usage.md](docs/usage.md#dashboard)).
- File ownership in a shared worktree. `spawn_agent` takes `owned_paths`, the paths a worker
  may edit in the worktree it shares with its lead; Write and Edit outside them are refused as
  they happen, with the reason (Claude only, by a `PreToolUse` hook)
  ([agents.md](docs/agents.md#dependencies-and-results)).
- Owned paths for roles. A role file's new `owns` key gives its agents owned paths, which a
  spawn's `owned_paths` may only narrow; the packaged `curator` now owns `.knowledge/`, and
  its edits anywhere else are refused ([configuration.md](docs/configuration.md#owned-paths)).
- Per-role models and the advisor. A role file's `model` and new `effort` now win over the
  tier settings (for agents of the role's provider), and its new `advisor` field turns on
  Claude Code's advisor tool with that model (`--advisor`). New packaged roles: `explorer`
  and `test-runner` (Claude, Haiku, read-only) and `curator` (Claude, Sonnet, edits the
  knowledge base in `.knowledge/`) ([configuration.md](docs/configuration.md#precedence),
  [the advisor](docs/configuration.md#the-advisor)).
- Memory you can see and change: `cuadrilla memory` lists, searches and shows the user memory and
  a project's project and private memory, and `memory edit`, `memory validate` and `memory rm`
  change, revalidate and delete entries. The dashboard has a **Memory** window per project,
  backed by `/api/memory`. Entries not validated for 90 days are marked stale, and entries
  with the same title but different text are marked as conflicts.
- The desktop app's Preview panel shows the app an agent builds, in a browser of its worktree's
  own: tabs, back, forward, reload, a URL bar and device sizes (responsive, phone, tablet,
  laptop). Each worktree has its own session, kept in `<ORCH_HOME>/desktop/previews/`, so two
  tasks' apps never share cookies or storage. A preview opens only http and https addresses,
  is granted no permissions, and opens a page's new windows as tabs. The Preview tab shows only
  when an agent's worktree has a `.claude/launch.json`, or while a preview tab is open: a repo
  that runs no app sees no browser. An agent's view says which worktrees have one
  (`launch_config`).
- The desktop app serves browser tools for agents (`packages/browser-tools`): open, navigate,
  read, screenshot, click, hover, type, dialogs and the console, as an MCP server on
  `127.0.0.1`. The tools reach the preview through `webContents.debugger`, with no debugging
  port. An agent sees only the tabs it opened and those shared with it, and its own tabs open in
  the background, in its worktree's session. The app passes the server's address and a secret
  to the service it starts; only a caller signed with that secret gets an answer
  ([ADR 0005](docs/adr/0005-agent-browser-tools.md)).
- The `preview` capability gives a Claude agent the desktop app's browser tools, as an MCP
  server signed for the agent and its worktree. It is off by default (`cuadrilla capabilities on
  preview --role worker`), and `unavailable`, and skipped, in a service the desktop app didn't
  start. The secret never reaches what an agent runs. Workers and testers that change a web page
  check it in the preview (a screenshot and the console) before they report done. No MCP
  server you add may be named `preview`
  ([docs/capabilities.md](docs/capabilities.md#preview-preview-browser-tools)).
- The Preview panel names the agent that opened a tab, and its **Share** menu shares the active
  tab with an agent, or stops sharing it, so that agent's browser tools can use it
  ([apps/desktop/README.md](apps/desktop/README.md#agents-in-the-preview)).
- A drawer under the preview shows the active tab's **Console** (each message's level, source
  and line) and **Network** (each request's method, URL, status, type and time), as plain text.
  Each tab keeps its newest 500 messages and 500 requests; **Clear** empties them
  ([apps/desktop/README.md](apps/desktop/README.md#the-preview)).
- OpenCode (`opencode`, 2.2.3 or later; tested with 2.3.2) is the third supported harness,
  after Claude Code and Codex: projects and agents can run on it, and `spartito providers`
  checks its version, lists its models (outside any project) and reads which providers are
  connected (`opencode auth list`); with none listed it stays usable as `unknown`, since a key
  in a config file is not listed there. Each turn runs with a private opencode server, the
  role prompt every turn, its loadout as opencode permissions and policies, and leads get the
  `orch` MCP server; a project's `opencode.json` cannot replace the turn's permissions,
  shell or MCP servers. The user's global opencode config applies to its agents, with the
  turn's permissions and policies on top. Its cost and context size are reported; it cannot
  compact, so it shows no automatic compaction threshold, has no Claude in Chrome, does not
  get MCP servers added in Spartito yet, and only asks for an answer schema in the prompt
  ([providers.md](docs/providers.md#opencode-opencode)).
- The loadout key `opencode_user_config` (default `true`): OpenCode agents keep the user's
  global opencode config (custom providers and models, plugins, skills, global `AGENTS.md`)
  and run their commands in the user's shell, whatever `setting_sources` says, so a model of
  a provider defined only in `~/.config/opencode/opencode.json` works for them. OpenCode's
  skills are allowed too: neither `slash_commands = false` nor a `tools` list without `Skill`
  denies them, only `tools = none`; with `mcp = strict` the global config's MCP servers stay
  refused. `opencode_user_config = false` in `~/.orchestrator/loadout.toml` restores the
  isolation. A project's own files can only
  turn it off. Claude Code and Codex are not affected
  ([configuration.md](docs/configuration.md#opencode)).
- `spartito providers` checks which of the supported harnesses, Claude Code, Codex and
  OpenCode, this machine can run: each CLI is looked for on `PATH` and in the usual install
  directories and asked its version, without a network request or an agent turn; only
  OpenCode's login is checked, by the providers it lists. `--json` adds each provider's
  features, limits and models.
- Every provider choice in the dashboard lists all supported providers: the add-project and
  new-agent dialogs, a project's **Default provider** in the **Models and effort** window
  (applied at once), and a `provider` select next to each agent's model and effort, the
  Maestro's included before its first message. A provider that is not available is disabled
  with the reason, a hint with **Check again** appears when the provider that would apply is
  not available, and the new-agent dialog starts on the role's provider when the role names
  one.
- `spartito project provider` changes the provider of a project's new agents; existing agents
  keep theirs. The dashboard's project settings and the MCP tool `set_project_provider` do the
  same.
- `spartito model AGENT --provider` moves an agent, the Maestro included, to another provider.
  Spartito keeps the agent's last conversation on each provider: the first move to a provider
  starts a new conversation there, and moving back continues the earlier one. Nothing is
  carried over between providers. The agent's own model and effort are cleared; its worktree,
  branch, board items and sub-agents stay. It asks first when the agent has a conversation
  (`--yes` skips the question), and says whether the next message continues an earlier
  conversation or starts a new one; the dashboard's `provider` select asks the same way.
- `spartito ask --provider` (and `provider` in the MCP tool `ask_project_lead`) chooses the
  provider of a new project lead.
- Agent capabilities: extras an agent's CLI gets for its turns, turned on and off globally,
  per project, per role and per agent; a role's `off` is final. The first one is `chrome`,
  Claude in Chrome's browser tools for Claude agents. It is off by default:
  `spartito capabilities on chrome` turns it on for every agent, `off` turns it off again, and
  `inherit` goes back to the default. It drives your real, signed-in browser, so read
  `docs/capabilities.md` first. `spartito capabilities` lists them with their status,
  `spartito capabilities show` and `spartito status` show what an agent's next turn gets,
  `spartito spawn --capabilities` and `capabilities` in the MCP tools `spawn_agent` and
  `send_message` set an agent's own (an agent can give only what its own turns have, also
  through the command run in its turn), and `spartito providers` has a `CAPABILITIES` column.
  The dashboard has a **Capabilities** box in its settings, an inherit / on / off choice per
  capability in an agent's setup panel and the new-agent dialog, and a badge on agents that
  have one. More capabilities can be registered with `ORCH_CAPABILITIES`.
- The loadout key `tool_search` (`auto`, `always`, `never`) decides when Claude agents load MCP
  tools on demand; `always` defers a lead's `orch` tools too, about 4,300 fewer prompt tokens
  per request (`docs/configuration.md`).
- MCP servers as capabilities: `spartito mcp add NAME --command CMD` (a local server) or
  `--url URL` (a remote one) adds an MCP server, which becomes the capability `mcp:NAME`, off
  until turned on with `spartito mcp on NAME` (or `spartito capabilities on mcp:NAME`) at the
  same levels as `chrome`. A Claude agent's turn with a server on gets it, with the `orch`
  server, in one private MCP configuration file (mode `0600`, removed when the turn ends),
  still under `--strict-mcp-config`; Codex agents skip it with a note. Env values, header
  values and the URL's query values must be `${VAR}` references, so Spartito stores no secret
  in them (the command, arguments and URL path are stored as given and must hold none; a URL
  with a fragment is refused), and
  Claude Code reads the values from the turn's environment. A server name starts and ends
  with a letter or digit and holds no `__`. A turn where a referenced variable is not set leaves the
  server out with a note such as `DOCS_DB_URL is not set`; the background service passes no
  such variable on, so its turns skip those servers (`docs/mcp.md#the-variables`). Only the
  owner adds and removes servers, in their own shell: never an agent, nor a `spartito chat`
  session. `spartito mcp` lists them with their
  levels and the status the last turn recorded, `spartito mcp show` gives one,
  `spartito mcp remove` removes one and its settings, `spartito capabilities` lists them in a
  section of their own, `spartito capabilities show` gives each one's last status, and
  `spawn --capabilities mcp:NAME` works. Read `docs/mcp.md` first: a server runs as you or
  receives the agent's tool calls.
- Providers registered with `ORCH_PROVIDERS` can declare more optional attributes:
  `min_version` (an older CLI is listed as `not_installed`), `reports_context`,
  `cache_effect`, `config_env`, `carries_mcp_servers` and `credit` (`docs/providers.md`).
- Board items can be deleted for good, with their history and decision links: the MCP tool
  `delete_board_item` (a lead: its own project only), `spartito board rm` and **Delete** in an
  item's detail on the dashboard.
- The top-level orchestrator can remove a project with the MCP tool `remove_project`, after
  you agree to delete the archived agents its first reply names.
- The desktop app keeps pull requests in sync with GitHub and GitLab: comments and reviews from
  people and bots such as CodeRabbit, their suggested changes, and checks show about a minute
  after they are made. You can reply and resolve threads from the Pull request panel, and
  **Send to agent** goes straight to the agent that owns the file. What someone who isn't a
  collaborator wrote is sent only once you OK it. Near the host's rate limit the sync slows
  down, and the status bar says so
  ([the app's README](https://github.com/KernelMcgregor/cuadrilla/blob/main/apps/desktop/README.md#keeping-up-with-the-host)).

### Changed

- The desktop app's Dock icon is the cuadrilla logo, on a rounded square like other Mac apps.
- **Clean up the task**, after its pull request is merged, keeps the chat: its team, worktrees and
  branches are removed, and the chat moves to the Archive with its whole record, where it can be
  searched and reopened. Deleting a chat stays a separate action
  ([apps/desktop](apps/desktop/README.md#after-you-merge)).
- The worktrees of a chat that is archived, or done for 30 days, are removed once they are clean
  and their work is merged or pushed. The branches stay, unpushed work is never removed, and a
  message to the chat checks its worktrees out again
  ([configuration.md](docs/configuration.md#chats-done-by-themselves-done_after_days)).
- The desktop app's Chat tab shows what agents do within about a second, pushed by the service,
  instead of reading the whole conversation again every few seconds
  ([apps/desktop](apps/desktop/README.md#the-chat-tab)).
- `setting_sources` with `user` in it and `codex_user_config = true` in a project's own files (its
  `.orch/loadout.toml` and its role files) are ignored, with an `info` event on the turn naming the
  file, as `mcp = "inherit"` is: a repository could otherwise load your own Claude Code or Codex
  setup into its agents. A project that relied on them needs them in your
  `~/.orchestrator/loadout.toml`, where they apply to every project
  ([configuration.md](docs/configuration.md#overrides-loadouttoml)).
- In the desktop app, each agent's card in the Team tab has its actions: stop, compact, archive,
  change model, open terminal and take over. A chat with one agent has them in the Chat tab's
  header. Agents outside any chat are listed under the chats, and open as a card with the same
  actions. The tree of agents in the sidebar is gone
  ([apps/desktop](apps/desktop/README.md#an-agents-actions)).
- The desktop app shows a chat's Pull request tab only in a repository with a remote. `+` adds it
  anywhere else ([apps/desktop](apps/desktop/README.md#the-chats-tabs)).
- The desktop app works better by keyboard and with VoiceOver on every screen: the focus always
  shows, every control has a name, a dialog keeps Tab inside, and what agents are doing and the
  steps they finish are read out politely. An accent that looks like a colour with a meaning, such
  as the green of Working, is shown a little darker or lighter. While the service
  is not running, a notice says so and the text no longer fades
  ([apps/desktop](apps/desktop/README.md#accessibility)).
- The desktop app's window has fixed parts in place of the panels you moved by hand: a top bar with
  the folder, its branch, the commits to push and the Inbox; a left bar with Chats, Source control,
  Issues, Memory, Workflows, Usage and Settings; the tasks in a sidebar beside the tabs; and a
  status bar. A layout saved by an older version is not carried over. A message you have not sent
  stays while you look at another tab or view
  ([the app's README](https://github.com/KernelMcgregor/cuadrilla/blob/main/apps/desktop/README.md#the-layout)).
- `cuadrilla version --check` asks the project's GitHub Releases for the latest release, with
  the page to download it from, instead of PyPI: cuadrilla ships as a Mac application, not on
  a package index. `cuadrilla upgrade` no longer names a `uv tool upgrade` or `pip install
  --upgrade` command ([usage.md](docs/usage.md#version-and-upgrades)).
- Agents no longer add a `Co-Authored-By` trailer for Spartito's bot (`spartito-dev[bot]`) to
  their commits. cuadrilla has no GitHub App of its own yet, so `bot_coauthor` is off by
  default and adds no trailer even when on. The pull request line links to cuadrilla's
  repository ([configuration.md](docs/configuration.md#bot-co-author-bot_coauthor)).
- A role file's `model` now wins over the project and global tier settings; it used to be
  the last resort. A role file of your own that names a model runs on it even where a tier
  setting names another ([configuration.md](docs/configuration.md#precedence)).
- The packaged `reviewer` role runs on Claude with Sonnet, whatever the worker tier says
  and on a project of another provider too, unless the request names a provider; override
  the role file to change it ([configuration.md](docs/configuration.md#packaged-roles)).
- Renamed to the working name cuadrilla: the command is `cuadrilla` (was `spartito`, then
  `openfleet`; `openfleet` still runs for this release, with a notice, and then goes), and the
  Python package and distribution are `agentd` (were `orchestrator` and `spartito`), so every
  process runs `<python> -m agentd`. The window, notifications and messages say cuadrilla; the
  service's label is `local.cuadrilla.web` and the launcher is `cuadrilla.app` /
  `cuadrilla.desktop`. The home `~/.orchestrator`, `orch.db`, the `ORCH_*` variables, the
  `orch` MCP server and the `orch/` branches keep their names
  ([ADR 0004](docs/adr/0004-working-name.md)). An existing install stops working once the
  checkout has the new code: uninstall its service and launcher with the old command first,
  then install again
  ([upgrading](docs/usage.md#upgrading-to-the-distribution-name-agentd); from `openfleet`:
  [upgrading](docs/usage.md#upgrading-from-openfleet)). The Mac app is `cuadrilla.app`: its
  first launch sets up its environment again, and the old
  `~/Library/Application Support/openfleet` and `/usr/local/bin/openfleet` can be removed.
- The repository is now `KernelMcgregor/cuadrilla`: the update check, the attribution line and
  the links point there; the old address still redirects.
- `version --check` asks nothing and `upgrade` names no package index: the distribution
  `agentd` is not this project's on PyPI yet (#83).
- The Python code moved into `services/agentd/` of a pnpm and Turborepo workspace. A checkout
  now runs `uv sync`, `uv run …` and `uv tool install --editable` there, and `pnpm lint` and
  `pnpm test` at the root run the checks.
- `spartito project rm` and the dashboard's **Remove** no longer require a project without
  agents. They remove the project with its settings, budget, board items and decisions, and
  delete its archived agents (worktrees too, branches kept) after a confirmation that names
  them (`--yes` skips it). Agents that are not archived, and archived ones with unmerged or
  uncommitted work, still stop the removal, and the refusal names the commands that clear
  them. A removal that stops part way says what was deleted; running it again completes it.
  What the deleted agents had spent stays in the cost history under the project's name.
- `withdraw_decision` is no longer limited to an agent's own decisions: the top-level
  orchestrator and `spartito chat` may withdraw any open decision, and a lead those of the
  agents in its project. The decision notes who withdrew it, and its agent gets a message
  that no answer will come, unless it is archived.
- The dashboard's **Settings & usage** section shows its groups as tabs (Capabilities, Usage,
  About, Changes) instead of accordions, and so does the **Settings** dialog for its sections
  (the tiers, Archive, compaction, Capabilities, the switches, Version): the same content in
  the same order, one tab per section and the first section active. A section that is not
  shown has no tab; the tab you chose is remembered across polls, agents and visits, and
  Left/Right, Home/End move between the tabs.
- **Incompatible:** `spartito mcp` without a subcommand now lists the MCP servers instead of
  running Spartito's own `orch` MCP server on stdio; `spartito mcp serve` runs it. Spartito's
  agents and `spartito chat` never started it through the command and are not affected. If
  another tool starts it as `spartito mcp`, change its arguments to `mcp serve`
  (`docs/usage.md#mcp-servers`).
- New projects and agents get a provider that is available here. `spartito project add`
  without `--provider` takes the first available one instead of always `claude`, and prints
  it. An explicit provider that is not available is refused, naming the available ones. When
  a role's or a project's provider is not available, the agent runs on the first available one,
  and says so in the agent's log and in the reply: a `note:` line on the command line, a `note`
  in the MCP and JSON replies, and a message in the dashboard after starting an agent or
  sending a message.
- Codex can be chosen for the Maestro (in the dashboard, or with
  `spartito model orchestrator --provider codex`) and for project leads (through the project's
  default provider, or `spartito ask --provider`). The Maestro runs on the first available
  provider unless another is chosen.
- A role's `model` applies only to agents of the role's own provider.
- Every Claude turn runs with `CLAUDE_CODE_ENABLE_CFC=0` unless `chrome` is on for it, so that
  your own Claude in Chrome setting does not reach agents.
- Agents with a capability that brings MCP tools, such as `chrome`, use Claude Code's tool
  search when their role restricts the built-in tools: the browser tools' schemas are loaded on
  demand instead of being sent with every request, which takes the extra prompt tokens of
  `chrome` from about 11,600 to about 2,900 per request.
- `mcp = "inherit"` in a project's own files (its `.orch/loadout.toml`, `[<role>]` or
  `[default]`, and the role files in its `.orch/roles/`) is ignored, with an `info` event on
  the turn naming the file: a repository could otherwise give its agents every MCP server
  Claude Code would load, with your credentials. It still works from
  `~/.orchestrator/loadout.toml` and the role files in `~/.orchestrator/roles/`.
- The agent view's header is shorter: it keeps the name, status, role, the provider, model
  and effort drop-downs, the context bar and the branch. What switching the model or effort
  does to the prompt cache is behind an info button next to them, shown on hover, focus or a
  click. **Details** is now **Settings & usage**: the capability choices, the tokens and
  cost with the recent turns, the agent's facts and its changes, each in a group that folds
  up and stays as left while the page refreshes.

### Fixed

- Consecutive shell commands of an Antigravity CLI agent are one entry in the chat's record, and
  a Grok Build agent's command is no longer shown as passed whatever its exit code.
- On Linux, a running dev server is no longer forgotten, and left running on its port, when the
  system's clock is set; the native window's marker is compared the same way
  ([configuration.md](docs/configuration.md#dev-servers-claudelaunchjson)).
- Idle agents whose role only their task has, such as `hard-worker` and the agents of parallel
  steps, are archived by themselves like the others. An agent of parallel steps stays until
  they have ended.
- A notice raised in the moment `cuadrilla app` starts its window no longer waits about 20
  seconds to be shown when macOS does not let that window post notifications
  ([docs/desktop.md](docs/desktop.md)).
- A chat on Auto whose lead is still picking its workflow no longer shows `default`: the app
  shows **Auto (picking)**, and the chat list of the API gives `"workflow": null`
  ([workflows.md](docs/workflows.md#auto)).
- The desktop app's Plan review tab keeps showing the plan you just answered, with what you sent,
  instead of going empty as soon as the answer reaches the service
  ([apps/desktop](apps/desktop/README.md#the-plan-review-tab)).
- A chat with steps on a program other than Claude keeps the model and effort you chose where
  the workflow's roles name Claude's.
- The Inbox shows when a decision was asked in your local time, not in UTC.
- A lead can start a role that only its workflow names, such as `hard-worker`: `spawn_agent` and
  `send_message` refused it as an unknown role.
- Panels of the desktop app opened while the service starts no longer stay on "agentd is not
  reachable": they load by themselves once the service is Running.
- A stop that comes after a lead has answered keeps the answer on a busy machine too. The
  stop waits up to a minute for the lead's turn to end, where before it gave up after 8
  seconds and stored the turn as stopped.
- Creating an agent no longer fails now and then with `UNIQUE constraint failed: agents.id`
  when its name is common: the four-hex suffix of its id is drawn again when an agent, live or
  archived, already has it.
- In a `shared` task whose lead commits (`finish.commits: lead`), only the lead commits in
  the task's worktree, with `git -C`: its workers, the one that created the worktree
  included, are refused, instead of each committing on that worktree's branch
  ([docs/workflows.md](docs/workflows.md#finish)).
- Archiving the worker that created a `shared` task's worktree no longer lets the workers still
  in it commit when the lead commits (`finish.commits: lead`). The lead's brief names each
  worktree it commits in, that one and the new one the next worker creates.
- On macOS, a dev server that has exited is no longer listed as running while its process
  waits to be reaped.
- Text from an issue, PR, web page or tool can no longer reach memory without you. A memory
  card now says where its text came from: your own answer, an agent quoting you, or
  untrusted text. Agents can't mark text as your words. An untrusted card warns you and drops the agent's recommendation, and an entry you
  keep from one says `from untrusted text` in its origin. Memory also refuses a title,
  origin or `paths` with any kind of line break, including U+2028, and stores a `source`
  with one safely. Before, such text could make an entry global or hide another entry
  ([agents.md](docs/agents.md#writing-memory)).
- **Open terminal** on an agent you just started no longer fails with "is not a directory".
  The desktop app now waits up to 10 seconds for the agent's worktree to be made, and says
  the worktree may still be being created if it doesn't appear in time.
- Agents no longer commit their identity files and message notes into your project. The
  runner keeps `.agents/identity/` and `.agents/notes/` out of git with a `.gitignore` of
  `*` in each, without touching the project's own `.gitignore`
  ([agents.md](docs/agents.md#team-and-identity)).
- Plan review works for a lead and for a worker with owned paths. Claude Code writes its plan
  to a file in the plans folder before `ExitPlanMode`, and the hooks that limit where these
  agents may write refused that file, so every plan was sent back as empty. On a planning
  turn they now allow a plan file in the task's plans folder, but not the submitted plans
  ([plans.md](docs/plans.md#submitting)).
- The Graph panel shows the checks of a GitLab merge request whose pipelines run as merged
  results or on a merge train; they run on a merge ref, not the branch's head, and were missed.
- The Graph panel no longer shows a pull request from a fork on a local branch of the same
  name: a fork's `main` showed on your `main`. Fork pull requests are left out.
- The tabs of **Settings & usage** and of the Settings dialog switch again: only the panel of
  the active tab is shown. The agent's groups were all left visible, so a click or an arrow key
  changed the tab's highlight but not what was on screen; the Settings dialog rebuilt its strip
  on every click, dropping the tab under the pointer and its focus.
- A refused MCP tool call (an unknown agent, someone else's decision, a closed one) tells the
  agent why, instead of a bare `Error executing tool <name>`; an unexpected error keeps its
  type and message. `spartito chat` is told to ask you directly instead of calling
  `request_decision`, and that tool's refusal there says who records decisions.
- A turn whose CLI is missing fails with a clear message that says where it was looked for,
  and the CLIs are also found in the usual install directories when a background service or
  launcher has a shorter `PATH`.
- A second `spartito app` started while the first one's window is still starting is answered
  and its target shown, instead of waiting 5 seconds for "the window did not answer".
- Plan review works with a real Claude Code (checked with 2.1.330). Run with `claude -p`, the
  CLI offers no `ExitPlanMode`, so an agent's plan never reached review; a planning turn now
  runs with `--permission-prompt-tool stdio`, which brings the tool back.
- Stopping a lead just after it answered keeps the answer: the turn ends `done`, not
  `stopped`. A stop that came while the runner was still handling the answer (on a busy
  machine, while it looked up the turn's processes) dropped it.

## [0.2.0] - 2026-11-13

### Added

- A read-only code view in the dashboard: **Code** in the header of an agent with a worktree
  shows the files changed against its base branch, committed and uncommitted, with each
  file's patch, and the worktree's files with their content. Only files git tracks or would
  track are shown; ignored files and `.git` never are, and nothing is edited.
- `spartito state backup` backs up the state, also while agents run: the database (checked
  after the copy), the home's `roles/` and `loadout.toml`, and with `--logs` the logs.
  `spartito state list` lists the backups.
- `spartito state restore` restores a backup into the home. It refuses while a turn is
  running or queued, and without `--yes` only says what it would do; the state it replaces is
  kept as a new backup first.
- `spartito cost` reports the spend of the recorded turns with a total, grouped with `--by`
  by project (the default), day (local time), agent, model or role. `--since` and `--until`
  limit it to a range of local days, both included; `-p` keeps one project, and `--json`
  prints JSON. Codex reports no cost: its tokens are counted and its cost shows as `n/a`.
- A cost report refuses a range of more than 3,660 days (about ten years) and a day at the
  very edge of the calendar (such as `--until 9999-12-31`) with an error. All time runs from
  the first recorded day to today, so it meets the limit too once the records reach back
  further than that.
- Budgets with `spartito budget list`, `spartito budget set` and `spartito budget remove`: one
  global budget and one per project, per day, month or in total. A desktop notification warns
  once per period at a threshold (80 % by default) and once when the amount is reached.
- An opt-in hard stop for a budget (`spartito budget set --hard-stop`, off by default): once
  the amount is reached, new message turns of the agents the budget counts are refused before
  they start. A running turn is never stopped, and notification and compaction turns still run.
- A **Cost** view in the dashboard: each budget with what is spent in its current period,
  then the spend over a range of local days: the last 7, 30 or 90 days with today, all time,
  or any from–to, the last 30 days by default. A chart stacks each day's spend by group (the
  top eight, the rest as one `other`) and shows cost or tokens; a day with turns that
  reported no cost (Codex) gets a hollow mark and is never drawn as $0. A legend names the
  groups and the mark. A table gives each group's totals over the range. It groups by
  project, model, role or agent, keeps one project or all, and is read-only: budgets are set
  with `spartito budget set`.
- `GET /api/cost` gives the report (`by`, `since`, `until`, `project`), with every day of the
  range and the spend per day and group, and the budgets with their state.
- `spartito --version` prints the version; the dashboard's settings show it too.
- `spartito version` prints the version and the kind of install. `spartito version --check`
  asks PyPI whether a newer release exists, only when typed: nothing checks for updates on its
  own.
- `spartito upgrade` prepares an upgrade: it refuses while a turn is running or queued, backs
  the state up, and prints the command that upgrades this kind of install and what to restart
  afterwards. It installs nothing itself and runs no git. `--dry-run` prints the plan without
  a backup.
- The database gets the table `budgets` and the index `run_usage_created`, added when it is
  opened. The change is additive: older versions keep opening the database.

### Fixed

- Stopping an agent at the moment a turn had just been queued for it (such as the notice that
  one of its agents finished) could miss that turn: it started after the stop and ran. It now
  ends as stopped.

## [0.1.0] - 2026-11-13

### Added

- The first public release, on PyPI as `spartito`.

[Unreleased]: https://github.com/KernelMcgregor/cuadrilla/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/KernelMcgregor/cuadrilla/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/KernelMcgregor/cuadrilla/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/foszto/spartito/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/foszto/spartito/releases/tag/v0.1.0
