# ADR 0015: The reviewed design of the window and its behaviour

**Status:** accepted, 2026-12-22

## Context

[ADR 0013](0013-folder-window-chat-task.md) set the model: a window is a folder and a chat is a
task. The owner then reviewed a mockup of every screen (#351) on 2026-12-22, together with a plan
of how each screen behaves when things are not the happy path
([cuadrilla build plan](https://claude.ai/artifact/Mr8znCnx15dBLnWDZCFx78), tabs "UI and UX" and
"Behaviour and edge cases"). The review settled questions ADR 0013 left open and changed three of
its points. This ADR records the decisions and the options weighed; `docs/spec.md` holds the
binding short form.

## Decisions

### Chat states

A chat is in one of four states: **Working** (agents run), **Waiting on you** (a question, plan,
gate or escalation needs you), **In review** (the agents finished, or a pull request opened) and
**Done** (you finished with it). The service owns the state and changes it on events, never on a
timer in the app. You mark a chat done; a chat untouched for 14 days in In review moves to Done
and says so (the number of days is a setting). A message in an In review or Done chat makes it
Working again. Snooze hides a chat until a date; archive takes it off the list and keeps it in
History.

- *Options weighed:* the agent states the service has today (running, waiting, idle) shown as
  they are, which say what an agent does but not whether the task needs you; and a done state set
  only by hand, which leaves the list full of finished chats.

The worktrees of an archived chat, and of one done for 30 days, are removed once they are clean
and their work is merged or pushed (#434). Their branches stay, and the chat's next turn checks
them out again. Commits and changes that are only on this machine are never removed; files that git
ignores go with the worktree.

- *Options weighed:* keeping every worktree until the chat is deleted, which fills the disk; and
  removing one whenever its branch is kept, which would leave unpushed work easy to forget.

### Tabs that apply

Chat, Changes and Terminal are always there. Team shows when the chat has more than one agent,
Preview when a dev server runs for it, Plan when its workflow has a planning step, and Pull
request in a Git repository with a remote once a pull request exists or can be opened. The `+`
adds any tab by hand, and a tab you add stays. One agent's conversation is a filter of the Chat
tab, not a page of its own, so the tab bar stays on every screen of a chat.

- *Options weighed:* every tab always (ADR 0013), which shows empty tabs in most chats; and tabs
  only by hand, which hides what a chat has.

### Folders without Git

Any folder opens. Git adds branches, worktrees and pull requests, but is not required: this
changes ADR 0013, where Open Folder refused a folder that is not a repository. In a folder
without Git each chat works on a copy in cuadrilla's own space (copy-on-write where the disk
supports it, skipping what ignore rules or a size limit exclude), with a snapshot before each
change. Changes diffs against the snapshot; you review, undo per file, apply the result to the
folder, or initialize Git. A Git repository with no remote has everything but pull requests.

- *Options weighed:* refusing such folders (ADR 0013), which turns away data work and new
  projects; and initializing Git in them without asking, which changes the user's folder.

### Issue sources and the board

Every tracker plugs into one interface: list, read, create, comment, change status, link to a
chat. The sources are GitHub issues (with the Status field, or another single-select field, of a
linked GitHub Project), Linear, and cuadrilla's own issues as one Markdown file each in
`.agents/issues/`, which travel with the repository. Any of them, several, or none but the local
one can be on. The board's columns are yours; every status of every source maps onto one of
them, and a new status shows as Unmapped until you place it. Agents move cards on the chat's
events and write the status back to the source when allowed. When two people move a card, the
source wins.

*Settled when built (#402):* a local issue is `T-<n>`, its number and a title in the file's name,
its fields in YAML front matter. Agents may change local issues from the start and GitHub's only
once you allow it, because others see those. The switches and the Project field are kept in your
home, not in the repository, which agents can edit. A status waits while its source can't be
reached; a new issue or a comment fails instead, so that it is never posted twice.

*Settled when built (#403):* Linear is one team per project, its issues named by identifier
(`ENG-12`), its API key encrypted with the OS keychain in your home. Agents may change its
statuses only once you allow it, as on GitHub. The column of each status is kept per scope
(`github`, `linear:<team>`); the first time a source is read, its statuses go in the columns of
the same name and the rest are Unmapped, as is every status that appears later. An issue linked
in both is listed as the Linear issue, with the GitHub one beside it.

- *Options weighed:* GitHub only, which leaves Linear teams and folders without a host out; and
  columns fixed to one source's statuses, which cannot hold two sources at once.

### Pull request comments sync

Review threads and comments, from people and from bots such as CodeRabbit, sync into the app.
Send to agent gives the comment, with its file and lines, to the chat's lead or to the agent that
owns the file: it fixes, pushes, replies on the thread and resolves it if you allowed that. A
reply you write in the app is posted on GitHub as you. A comment from someone outside the
repository's collaborators needs your OK before it goes to an agent.

### Updates from GitHub and Linear

The app polls while it is open: open pull requests about once a minute with conditional requests,
issues about every two minutes. Changes made in cuadrilla, by you or an agent, show at once and go
to the host right after, without waiting for a poll. Near a rate limit the app slows polling,
then pauses it, and the status bar says sync is delayed. It never polls while closed.

- *Options weighed:* webhooks, which need a public address a Mac does not have and wait for a
  relay, if ever.

### Ports per chat

Each chat gets its own port range, and `PORT` is set in its agents' and terminals' environment,
so two chats can run the same dev server. Listening ports are detected from the chat's processes,
whoever started them; a card offers to open the server in a browser or a Preview tab.

### The Terminal is yours

The Terminal tab holds your shells in the chat's worktree, with the environment the agents get.
Agents never type in it; the take-over of an agent's own terminal (M4) stays where it is.

### Memory learned from corrections

Memory is per project, in the repository's `.knowledge/`, with memories for all your projects in
your home. A message that corrects an agent is kept as a possible correction; when the same
correction comes twice, a memory is suggested with your words as evidence, and nothing is saved
without your OK. You choose this project or all projects. A memory that contradicts the code or
another memory is flagged, and agents get neither until you pick.

### Merging without you

Allowed only as a permission a project turns on: off by default, and never into a protected
branch. Workflows (M9) use it for their merge ending.

### Where things live in the window

The left bar holds Chats, Source control, Issues, Memory, Workflows and Usage, with Settings at
the bottom. This changes ADR 0013 in two places: spend leaves the status bar for the **Usage**
view (spend by day, program, chat and workflow, limits and budgets), and Settings becomes a
**window over the app**, opened from the bottom-left button or ⌘, with project settings shown
apart from your own.

### Look

A graphite accent by default and any colour in Settings; light, dark or follow the system.
Meaning colours (working, waiting, in review, failed, diffs) stay fixed whatever the accent.

## Consequences

- ADR 0013 still holds, with three changes: Open Folder accepts any folder, spend moves from the
  status bar to the Usage view, and Settings is a window rather than a view of the left bar.
- M8 is rewaved into waves 16 to 20 with new service issues for each decision above, and M9
  (workflows) is added beside it (`docs/build-plan.md`, the Work order #69).
- Workflows with steps, gates and presets get their own ADR and spec item in #409 (9.1); this ADR
  only fixes the merge permission they rely on.
