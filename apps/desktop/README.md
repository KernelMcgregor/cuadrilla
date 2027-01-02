# apps/desktop

The desktop app: the window around the agents, with Git, terminals, a browser preview and
memory. It is built on Electron with a TypeScript and React UI
([ADR 0002](../../docs/adr/0002-desktop-shell.md)). A window shows one folder, in
fixed parts ([The layout](#the-layout)); its status bar shows the health of the Python service in [`services/agentd`](../../services/agentd).

## Running it

You need what `services/agentd` needs (Python 3.14 and uv, with `uv sync` run there), plus
Node and pnpm. From the repository's root:

```sh
pnpm install
export ORCH_HOME="$(mktemp -d)"
export ORCH_DESKTOP_NOTIFICATIONS=off
export OPENFLEET_SERVICE_PORT=8790
pnpm dev
```

Set a temporary `ORCH_HOME` and a port other than 8787 while you develop, as for the service
([CONTRIBUTING.md](../../CONTRIBUTING.md#setup)). The app checks this: unless it is packaged, it
refuses to start, and prints why, when either variable is unset, `ORCH_HOME` is
`~/.orchestrator` or the port is 8787 (`src/main/settings.ts`).

## The service

Electron's main process supervises the service (`src/main/service.ts`):

- It asks `http://127.0.0.1:<port>/api/ping` who is there. A service of the same `ORCH_HOME`
  is used as it is, and left running when the app quits.
- Another home's service or another program on the port is an error; the app never starts a
  second service over it.
- When nothing answers, it starts `uv run python -m agentd web --host 127.0.0.1 --port <port>`
  in `services/agentd`, and stops it when the app quits. The packaged app first sets the
  service up, then starts it with the Python of that setup ([Packaging](#packaging)).
- It checks the service's health every two seconds. When a service it started exits or stops
  answering, it starts a new one: at once, then after 1, 2, 4… seconds. After five failed starts
  in a row it gives up and shows the error.

| Variable | Default | Meaning |
| --- | --- | --- |
| `ORCH_HOME` | `~/.orchestrator` (packaged app only) | The service's home, passed to a service the app starts |
| `OPENFLEET_SERVICE_PORT` | `8787` (packaged app only) | The service's port on 127.0.0.1 |
| `OPENFLEET_GITLAB_BOTS` | none | GitLab usernames, comma-separated, whose comments are a bot's ([Pull request panel](#the-pull-request-tab)) |
| `LINEAR_API_KEY` | none | A Linear personal API key, used when the app keeps none ([Issue trackers](#issue-trackers)) |
| `OPENFLEET_UPDATE_CHECK` | on (packaged app only) | `off`: no check for a newer release at launch ([Updates](#updates)) |

The UI gets the service's status from the main process over Electron's IPC (`src/preload`).
Each time the service comes up, the panels that read from it read again (`starts` in
`src/renderer/tasks/useLiveState.ts`), so one opened during the first launch's setup fills by
itself.

The UI reaches the service through the main process too (`src/main/agentd.ts`). The page can't
fetch it itself: its content security policy allows only its own origin, and the service
refuses a POST whose `Origin` isn't its own address.

- The main process calls the few routes the IDE uses: `GET /api/state`, `POST /api/agents`,
  an agent's `stop`, `compact`, `archive`, `model` and a merged task's `cleanup`, its session
  (`GET /api/agents/<id>/events`), a message to it (`messages` and `inbox`), its changed files,
  file list and one file's patch (`code/changes`, `code/tree`, `code/patch`),
  the ledger's, the cost report by model (`GET /api/cost`), the memory's (`GET /api/memory`, `POST /api/memory/add`, `edit`, `validate` and `delete`), `GET /api/skills`,
  and the workflow editor's (`GET /api/workflows` and `/api/workflows/schema`,
  `POST /api/workflows/check` and `save`) and the Roles page's (`GET /api/roles`,
  `POST /api/roles/save`). It refuses any other route.
- While the service runs, the main process reads its live state (`GET /api/live`). It sends
  each window its folder's part of a new state, and keeps the last one for a window that opens
  later.
- For a window that shows an agent's session, it also reads that agent's new events
  (`GET /api/live?agent=<id>&after=<event>`) and sends them to that window only. A window
  watches one agent at a time; a dropped stream resumes after the last event it passed on.
- For each Chat tab, it also reads that chat's record and checklists (`GET /api/live?chat=<id>`,
  `src/main/chatWatches.ts`): the latest page, then the entries that are new or changed. A
  dropped stream starts with the latest page again.
- After a dropped stream it reconnects with the last state's id. It waits the service's
  `retry` time, doubled for each attempt in a row that brought nothing, up to 30 seconds.

## Opening a folder

A window is a folder ([ADR 0013](../../docs/adr/0013-folder-window-chat-task.md)). The app
starts on a welcome screen with **Open folder…**, **Clone repository…**, **New project** and the
ten folders opened last, each with its path and how many of its chats are at work, or when it was
opened. Its foot says how the service is and which programs were found, and ⌘K finds the same
commands. **File › New Window** (Cmd+Shift+N, or Ctrl+Shift+N) opens another one, and
**File › Open Folder…** (Cmd+O, or Ctrl+O) does the same from any window
(`src/main/folders.ts`):

1. A folder inside a git repository opens the whole repository. One without Git opens as it is,
   and nothing is created in it; there is no Pull request tab and no graph there. When a folder
   can't be opened, one line says why.
2. A folder that isn't a project of the service's yet is registered as one
   (`POST /api/projects`), under its directory's name, or `my-app-2` when another project has
   that name. This waits for a service that is still starting.
3. It opens in the welcome window, or in a new window when the one in front has a folder. A
   folder that is already open has its window brought to the front, and a welcome window it was
   asked for in closes.

Two buttons of the welcome screen make the folder first (`src/main/newFolder.ts`), then open it
the same way:

- **Clone repository…** takes a repository's URL (`https://`, `ssh://`, `git@host:…`, or a path on
  this computer) and asks for the folder to clone it into. Git uses the sign-in or SSH key you
  have set up; the app never asks for a password. When the clone fails, one line says why.
- **New project** takes a name, asks where to put it and creates a folder of that name there, as a
  Git repository unless you turn **Use Git** off. Without Git it can't be inside a repository,
  since opening it would open the whole repository.

Neither writes over what is there: a name that is taken is refused.

A window gets its folder's part of the live state, its folder's terminals and its own preview
tabs. Closing it closes the folder's preview tabs, the ones its agents opened too; the agents
work on. The Usage view still counts every project. The recent folders are in `<ORCH_HOME>/desktop/recent-folders.json`. The page never
names a path to open, apart from a recent folder's or a repository to clone: the main process
holds the picked one.

## Updates

cuadrilla ships as this app, attached to the repository's
[GitHub Releases](https://github.com/KernelMcgregor/cuadrilla/releases)
([ADR 0012](../../docs/adr/0012-ship-as-mac-app.md)). The app's version is the service's
(`services/agentd/pyproject.toml`; a test keeps `package.json` in step), and the status bar
shows it.

The app compares that version with the latest release (`src/main/release.ts`) and, when the
release is newer, shows **cuadrilla 0.3.0 is out** in the status bar. A click opens the
release's page in your browser. Nothing is downloaded or installed; that waits for a signed
build ([#68](https://github.com/KernelMcgregor/cuadrilla/issues/68)).

- **When it asks.** Once at launch in the packaged app (never in `pnpm dev` or the end-to-end
  tests), unless `OPENFLEET_UPDATE_CHECK=off`; and whenever you choose **cuadrilla › Check for
  Updates…**, which answers in a dialog: a newer release with a button to its page, up to date,
  no release yet, or why the check failed. A failed check at launch shows nothing.
- **What it sends.** `GET https://api.github.com/repos/KernelMcgregor/cuadrilla/releases/latest`
  with the header `User-Agent: cuadrilla` and nothing else of the app's (no version, platform,
  path, home or token), a 10-second timeout, at most 512 KB read and no redirect followed.
  Drafts and pre-releases are not the latest release.
- **How versions compare.** As `cuadrilla version --check` compares them
  ([usage.md](../../docs/usage.md#version-and-upgrades)): the tag's `v` dropped, release numbers
  first (`0.10.0` is newer than `0.9.1`), then pre-releases before the final release.
- **What it opens.** Only the Releases page or a page under it.

## Packaging

`pnpm package`, from the repository's root, builds `cuadrilla.app` and
`cuadrilla-<version>-<arch>.dmg` in `apps/desktop/dist/` for this Mac's architecture
(`electron-builder.yml`). It needs network access the first time, for Electron, uv, gh and
glab, and opens nothing. The build is not signed
([#68](https://github.com/KernelMcgregor/cuadrilla/issues/68)): the first open is right-click ›
**Open**.

1. `scripts/fetch-uv.mjs` downloads the pinned uv release for the architecture into `build/uv/`
   and refuses an archive whose SHA-256 is not the pinned one.
2. `scripts/fetch-forge-clis.mjs` does the same for the pinned GitHub CLI (`gh`) and GitLab CLI
   (`glab`), into `build/forge/bin/`, with their licences in `build/forge/licenses/`.
3. `scripts/build-speech.mjs` compiles the helper of [dictation](#dictation) into `build/speech/`,
   with the Xcode command line tools.
4. `electron-vite build`, as for the end-to-end tests.
5. electron-builder makes the app. Its `Resources/` holds `agentd/` (the service's
   `pyproject.toml`, `uv.lock`, `src/`, `README.md` and `LICENSE`), `bin/uv`, `bin/cuadrilla-speech` and `forge/`
   (`bin/gh`, `bin/glab`, `licenses/`). node-pty is unpacked from the archive, and
   `scripts/after-pack.mjs` makes its `spawn-helper` executable.

**gh and glab** (`src/main/shellPath.ts`). The packaged app puts `Resources/forge/bin` last on
its PATH, after the login shell's folders and Homebrew's, so a `gh` or `glab` you installed
yourself is used, and the bundled one only when there is none. The service, the agents and the
terminals the app starts get the same PATH. The About panel names both, with their licence.

**The first launch** (`src/main/bundle.ts`). Before it starts a service, the packaged app runs the
bundled `uv sync --frozen --no-dev --no-editable --reinstall-package agentd` on `Resources/agentd`.
uv's environment, Python and cache go into `~/Library/Application Support/cuadrilla/` (`venv/`,
`python/`, `cache/`). uv uses its own Python 3.14, never the machine's, and none of the user's uv
settings. The status bar shows **Setting up** meanwhile, and a failure shows uv's last line as the
problem (a setup still running after 15 minutes is stopped and is a failure); the next launch tries
again. `venv.json` records the app's version and a digest of `Resources/agentd`, so a later launch
of the same build reuses the environment, and another build syncs it again, also one of the same
version. The service then runs as `<support>/venv/bin/python -m agentd web`, in the support folder.
The bundle itself is never written to.

A service already running on the port for the same home is used as it is, without a setup: one the
app didn't start itself runs its old code until you restart it.
The packaged app uses the real home and port 8787 unless `ORCH_HOME` and
`OPENFLEET_SERVICE_PORT` say otherwise ([The service](#the-service)). Never open a packaged
build while developing: it would use them.

**The command line** (`src/main/cliTool.ts`). **cuadrilla › Install Command Line Tool…**, in
the packaged app only, links `/usr/local/bin/cuadrilla` to the environment's `cuadrilla`
(`<support>/venv/bin/cuadrilla`), so a terminal runs the same code as the app, on the same home.
Where `/usr/local/bin` is not writable, macOS asks for an administrator's password first.
A link that is already there is left as it is. A file, or a link to anything else, is never
replaced: the dialog says what is there. Before the first setup has finished, it asks you to
wait for it. Remove the command with `sudo rm /usr/local/bin/cuadrilla`.

## The layout

The window has fixed parts ([ADR 0013](../../docs/adr/0013-folder-window-chat-task.md),
[ADR 0015](../../docs/adr/0015-reviewed-design.md)), in `src/renderer/layout/`:

- **Top bar:** the project, its branch, its [automation profile](#automation), which opens the
  profile's page, the commits to push, the field that opens the
  [command palette](#the-command-palette), the switch of
  [overnight mode](../../docs/overnight.md) (`src/renderer/overnight/`), and the
  [Inbox](#the-inbox). The overnight switch says until when it is on; under it, a time
  (`HH:MM`, 07:00 at first) and **Turn on**, or **Turn off**. An older service without overnight
  mode shows no switch. The
  main process reads the branch (`readHead` in `src/main/git.ts`) when an agent's branch or
  status changes, when the window comes to the front, and every 30 seconds. "To push" counts
  against the branch's upstream; a branch without one shows no number. In a narrow window the
  search field shrinks first, then the branch is cut short. On macOS the window's buttons sit at
  the bar's left, except in full screen, where macOS hides them (`layout/platform.ts`).
- **Left bar:** the views (Chats, Source control, Issues, Memory, Workflows, [Map](#diagrams) once
  the project has one, Usage), and
  Settings at the bottom. The number on Chats is how many chats wait on you.
- **Sidebar and tabs**, in Chats: the [chats](#the-chat-list), then the open
  chat's header and its tabs: Chat, Team, Changes, Terminal, Preview, Plan, [Diagram](#diagrams) and Pull request. Each shows that chat
  and nothing of another ([the chat's tabs](#the-chats-tabs)). A file opened from the command
  palette has a tab of its own until you close it.
- **Status bar:** the service (its address on hover), how many agents are working, the
  programs that can run a chat, notices, and the version.

The other views fill the main area with the panel that was built for them: Source control its
own ([Source control](#source-control)), and Issues, Memory, Workflows and [Usage](#the-usage-view)
theirs. The later M8 issues give each view its own design. [Settings](#settings) is a window over
the app.

A message you have not sent and an answer half written in the Inbox stay while you look
elsewhere (`layout/drafts.ts`), until the window closes. Issues, Memory, Workflows and Usage stay
as you left them.

### Small and wide windows

The app opens at 1440 × 900, or as much of it as the screen has, and is never narrower than 800 px.
What shows goes by the room there is (`src/renderer/layout/width.ts`), and no view scrolls sideways at any
width (`e2e/widths.spec.ts`; code scrolls in a box of its own):

- **1360 px or less** (`docs/design/49`): the chat list folds to a strip with a dot for each chat
  (`chats/ChatStrip.tsx`), whose arrow opens the list over the content. The header has the repositories in one
  menu, and **Team**, or **Progress** while the agents work, opens what is otherwise beside the
  conversation over it. Escape, a click outside, or a pick closes either. The header's **⋯** gives
  way: its actions are on the chat's row in the list, and **Mark done** is in What happened too.
- **With the room for three panes**, from about 1800 px (`docs/design/50`): the agent picked in Team
  or Progress opens beside it (`chat/DetailPane.tsx`), with its result and its edits; at first a
  worker, once the chat rests. A file picked in the conversation shows its every edit there, with
  **Open in Changes**. The conversation keeps a line that reads well, and the pane takes what is
  left. **Showing** still picks whose conversation it is.
- **Beside a workflow's run**, from about 1500 px: the details of the step at work open in the same
  pane, with its agent's checklist, and follow the run from step to step. A step or a worker picked
  in the cards over the conversation shows its own there instead. There is no team between the two,
  as the cards have it.
- Elsewhere, a pull request's checks go in columns beside its comments, and the board's columns
  widen, or go under each other.

### The chat's header

Over the tabs (`src/renderer/chats/ChatHeader.tsx`): the chat's title, how it stands (Working,
Waiting on you, Ready to test, In review or Done) and its branch (without its `orch/`, here and
wherever a chat's branch is shown; hover it for the full name). **Auto (picking)** shows there and in
Progress while the lead of a chat on Auto has yet to pick its workflow
([workflows.md](../../docs/workflows.md#auto)).

- **Land** (`src/renderer/chats/LandMenu.tsx`), once the chat has work that hasn't landed: where it goes
  and how. The panel shows the chat's stack: its branch and the base, which you can change to any branch or
  to another chat's. Under it are the ways to land, each with what it will do and what Git runs. One
  that can't be done says why. It starts on your profile's
  ([How work lands](../../docs/automation.md#the-settings)):
  - **Open a pull request** opens a dialog with a title and a description drafted from the chat; click
    the description to edit it. It pushes first. In a folder of several repositories you tick those to
    open one in. If they are drafts already, this marks them ready; if they are open, it shows the
    [Pull request tab](#the-pull-request-tab). It uses `gh` on GitHub, and `glab` for a merge request
    when the remote is on GitLab.
  - **Merge into `<base>`** merges here and pushes the base, with no pull request.
  - **Push to `<base>`** moves the base on to the chat's branch, only while the base hasn't moved.

  The last two land every changed repository in one go
  ([what they check](../../docs/automation.md#landing-work-yourself)). Files that aren't committed stay out,
  and the panel says how many. Where the base changed the same lines, **Resolve the conflicts** opens
  [Conflicts](#conflicts). Once every pull request is merged, the button is their numbers instead;
  it is **Land** again when the chat commits more after that.
- **Stop**, while an agent of the chat works, stops them, the workers before the lead.
- **⋯** has what you can do to the chat: **Mark done**, **Back to working**, **Snooze for a week**,
  **Rename**, **Archive** and **Delete chat…**, as its row in the list.
- In a folder with several repositories, a chip for each one the chat can change
  (`src/renderer/chats/RepoChips.tsx`), those it changed first: its lines added and removed, or
  **no changes**. The branch is in its tooltip. A click shows that repository's files alone in the
  [Changes tab](#the-changes-tab). Past three, the others are in a menu.
- A chat with a single agent has [its actions](#an-agents-actions) in **⋯** too, and here how full its conversation
  is, and **Taken over** while you drive it. With more agents, they are in the Team tab.

### The chat's tabs

A tab shows only when it has something to show (`tabsThatApply` in `src/renderer/layout/Shell.tsx`):

| Tab | Shows when |
| --- | --- |
| Chat, Changes, Terminal | Always |
| Team | The open chat has more than one agent |
| Conflicts | A merge, a rebase, a cherry-pick or a revert is unfinished in one of the chat's worktrees |
| Preview | A server runs on the chat's ports, one of its worktrees has a `.claude/launch.json`, or a page of its worktrees is open |
| Plan | The chat's lead is in plan review or its workflow has a plan gate, or a plan of its agents waits for you or was just answered |
| Pull request | The folder is a Git repository with a remote (`readHead` in `src/main/git.ts`) |

**`+`** at the end of the tabs adds any tab that doesn't show. A tab you added stays, in every
chat, and is saved with the layout. The Shell works out the open chat once
(`src/renderer/chats/open.ts`): the selected agent's chat, its team, the worktree its work is in
(the chat list's `worktree`, else its lead's directory), whether its workflow plans (`plans`) and
the servers that run for it (the live state's `servers`).

Drag the line beside the sidebar, or focus it and press the left and right arrow keys, to resize
it. The tab in front, the tabs you added, the sidebar's width and whether Issues is a list or a
board, and how far the [guide](#the-first-chats-guide) got, are saved per folder, 300 ms after a
change, by the main process (`src/main/layouts.ts`): `<ORCH_HOME>/desktop/layouts/<digest>.json`,
where the digest is the first 16 hex characters of the SHA-256 of the folder's path. The file is
in the home, so a development run with a temporary home leaves your real layout alone. A missing
or damaged file gives the default, and so does one from the older app, whose panels were moved by
hand. Whatever view was open last, a folder opens on [New chat](#new-chat).

## The command palette

⌘K (Ctrl+K outside macOS), the field in the top bar, or Go > Command Palette… opens one box over
the folder's chats, files, commands, workflows and memory (`src/renderer/palette/`). Type words in
any order; results are grouped by kind, the best match of each first. A leading `>` keeps only the
commands: a new chat, one with a workflow you pick, the views, the tabs and the sections of
Settings, with the shortcut of those that have one. It looks as `docs/design/23` draws it.

| Key | Does |
| --- | --- |
| ↑ ↓ | Move in the list, round its ends |
| ↵ | Open: a chat in the Chat tab, a file in a tab of its own, a workflow or a memory in its view; run a command |
| ⌘↵ | Open beside: in one pane to the right of what is open, until you close it or open another |
| Esc, ⌘K | Close |

- **Chats, workflows and memory** are read from the service when the box opens. One that can't be
  read says why under the results, and the others still work. Archived chats are not listed. A chat at
  work says how far it is; a memory is found by what it says too.
- **Files** come from the main process (`src/main/files.ts`): in a repository what Git tracks and
  what is new, without what it ignores; in a folder without Git everything but hidden folders,
  `node_modules` and `__pycache__`. It searches 50,000 files at most, and says so when there are
  more. One the open chat changed says who edited it, and how many lines.
- **A file opens to read**, as it is in the folder, not in a chat's worktree. Text up to 1 MB is
  shown; a path or a link that leads out of the folder is refused.

⌘K does nothing while a dialog such as Settings is open. What is open beside, and the open file,
are not kept when the window closes.

### The first chat's guide

Over a folder's first chat, a guide of five steps (`src/renderer/guide/`, `docs/design/51`) says what
a chat is, who works in it, where the changes are, how to test them and how to land the work. The
window dims but for what the step is about. **Skip the guide**, or Escape, ends it. It goes on where
it was when the folder opens again, and once done or skipped it never shows in that folder again. In
a folder without Git it speaks of the copy and of **Apply to folder**.

## The design system

The colours, fonts, type sizes, spacing, radii and icons live in one folder,
`src/renderer/design/`, after the [reviewed mockup](../../docs/design/README.md):

- `tokens.css` sets every value, light and dark side by side (`light-dark()`). Colours are named
  for their use (`--surface-side`, `--text-muted`) or their meaning (`--working`, `--waiting`,
  `--review`, `--failed`), and the meanings stay the same whatever the accent. Text is Inter and
  code JetBrains Mono; both ship with the app.
- `controls.css` and the components beside it are the controls: `Button`, `IconButton`, `Field`,
  `Segmented`, `Badge`, `Dot`, `List`, `Tabs`, `Menu`, `Dialog` and `Icon`. A plain `<button>`,
  `<input>`, `<select>` or `<textarea>` already has the control's look.
- Everything else, `styles.css` included, only names tokens. `tests/design-tokens.test.ts`
  refuses a colour, font, type size or radius set anywhere else, and checks that the text and
  meaning colours keep a contrast of 4.5:1 on every surface.

- `glossary.ts` explains the app's own words (lead, worker, worktree, branch, review, apply to folder,
  profile, and the kinds of memory), each once. `Term` shows a word's meaning in a tooltip, under the
  pointer or with the keyboard's focus; a button named with one takes `useTerm`, and one with a text
  of its own `useTip`. A row of a list adds `{ beside: true }`, so that the tooltip doesn't cover the
  next rows.

### Accessibility

Every screen works by keyboard and with VoiceOver, in both themes and with any accent.
`e2e/accessibility.spec.ts` checks it ([Checks](#checks)); a new screen or tab gets a step there.

- **Contrast:** text is at least 4.5:1. It is never dimmed with `opacity`, which loses the
  contrast, except on a disabled control.
- **Names:** every control has one, and it holds the text the control shows. A dot has its state
  in words beside it or as its title.
- **What changes by itself** is read out politely with `Announce`: what the agents are doing, at
  most every 10 seconds, and each step of a checklist as it gets done.
- **Tab lists** own their tabs with `aria-owns`, as close buttons stand between the tabs: in a
  test, look for a tab in its panel or on the page, not inside the `tablist`.
- **Focus** always shows a ring. A field without a border shows it on the box around it. Tab
  follows the screen, and a dialog keeps it inside.
- **The commit graph's lanes** are hidden from a screen reader; the rows beside them hold the same
  commits in words.

### Motion

One set of transitions, in `design/motion.css` and `design/motion.ts`, as
[docs/design/motion.md](../../docs/design/motion.md) specifies them, with the durations and the two
easings of `design/tokens.css`. A test holds the tokens to the specification, and another refuses a
duration or an easing set anywhere else. Views and tabs fade and slide in, and the selected tab's
underline slides. Menus and popovers grow from what opened them, panels come from their edge, and
dialogs rise. A number that changes while it shows, such as the Inbox's, is a `Count`
(`design/Counts.tsx`), which rolls to its new value. A state's colour fades to the next, and a fold
opens to its height. A list whose rows come and go is a `Rows` (`design/List.tsx`): a new row fades
in as the others make room, and one that is gone fades out before the others close its gap. The dot
of an agent, a chat or a run at work pulses (`pulses` of `Dot`, `design/Badge.tsx`), and the lines
of an edit that comes while its conversation or its diff shows fade in from their green tint.

Nothing waits on any of it. The page changes first and the motion plays over it, and what closes is
gone at once. A list's details pane (`.details-pane`), a removed row and a count's old number leave
all the same: what moves is a picture of each, which takes no input. For the same reason there are
no view transitions: while one runs, the browser holds the page's drawing and takes its clicks. The
Preview's panel only fades, as its native page is placed where the panel is when it opens.

With **Reduce motion**, or when the system asks for less motion, things only fade, in 120 ms:
movement is made of tokens of its own (`--motion-shift`, `--motion-rise`, `--motion-slide`,
`--motion-scale`, `--motion-roll`, `--motion-move`, `--motion-guide`, `--motion-pulse`), which are
then none. What moves in code asks `lessMotion()` (`design/appearance.ts`). While the system asks,
the switch shows on and can't be turned off.

### Text that is Markdown

Text whose source is Markdown is drawn by `design/Markdown.tsx`, whichever view shows it: the
spec's item 27 lists which texts those are, and
[ADR 0027](../../docs/adr/0027-markdown-drawn.md) why. It is GitHub Flavored Markdown (`react-markdown`
with `remark-gfm`): tables, task lists, strikethrough, addresses as links, fenced code. HTML shows
as written. Use it so:

- `<Markdown text={…} />` for a text of its own, such as an issue's description or a message.
- `inline` for a part of a line, such as a plan's step; with `links={false}` inside a button.
- `file` for a file's text, where a line's end is a space.

Links open in the default browser (`src/main/links.ts` says which addresses may), and images load
from https only.

### Errors only

The app never says that something worked: the control or the view changes, and that is the answer
(Send to agent becomes Send again, a posted review is marked Posted). There are no toasts, no
success messages and no lines that explain a field or a button. A failure shows in one line where
it happened, with `role="alert"`, beside the action that fixes it. `role="status"` is only for
progress. `tests/no-ai-tells.test.ts` fails when one comes back.

### Empty pages

A page with nothing in it keeps its layout and shows `design/Empty.tsx` where its content would be:
the view's icon on two rings, one line and one primary button, as `docs/design/` 26 and 27 draw it. Usage (28) keeps its figures
and its chart's frame instead.
The line says what will show there, never how to use the app, and the button does the first thing
that fills the page. What stops the button from working shows under it. The tabs beside the chats
share `chats/NoChat.tsx` while no chat is open.

### Settings

Settings (`src/renderer/settings/`) opens from the gear at the foot of the left bar, with ⌘,
(Ctrl+, elsewhere) or **Settings…** in the app menu (the File menu elsewhere), or a "Settings:"
command of the palette. Its sections are on the left, the open project's before those of all
projects; everything but the run commands and the worktrees' setup command is saved as you go, as `docs/design/22` and `31` draw it.

- **Automation**, under the project's name: [below](#automation).
- **General:** overnight mode, the same switch as the top bar's (`POST /api/overnight`; what it
  skips and what still holds: [docs/overnight.md](../../docs/overnight.md)), and whether the
  computer stays awake while an agent works.
- **Appearance:** [below](#appearance).
- **Capabilities:** Diagrams, for every project: its switch, which installs what it needs or removes
  it (`GET` and `POST /api/diagrams`; the page reads it again until the install is done), the
  programs it works with, whether Node is there, and when the lead draws its plan (`plan_diagrams` of
  the default profile, `/api/automation`)
  ([docs/capabilities.md](../../docs/capabilities.md#diagrams-diagrams)).
- **Agents and models:** the folder's program, model and effort ([New chat](#new-chat)), and
  **Open Skills and tools**, the way to [that page](#skills-and-tools) of the Workflows view.
- **Branch flow:** for each repository, the branch chats start from and land in and the one
  releases go into, the **Release** button, and what chats' branches begin with
  ([docs/automation.md](../../docs/automation.md#where-chats-start-and-land)).
- **Worktrees:** what sets up each chat's own copy of a repository ([Setting up a chat's
  copy](#setting-up-a-chats-copy)), kept only with **Use this**, and which env file it gets.
- **Run commands:** what the project runs to be tried ([Run commands](#run-commands)), kept only with **Confirm** or **Save**.
- **Automation defaults:** your own [automation profile](#automation), which every project
  without one of its own follows.
- **Workflows:** **Open Workflows**, which closes Settings and shows the Workflows view.
- **Chats:** when a chat in review moves to Done and when idle agents are archived, for this folder.
- **Git and GitHub:** whether agents may change the status of the folder's GitHub issues, and
  **Attribution**, whether they sign commits and pull requests (off by default).
- **Notifications:** the desktop notifications.
- **Keyboard:** the shortcuts.
- **Usage and limits:** the weekly limit in USD, with this week's spend against it
  (`POST /api/ledger/limit`). An empty field or **Remove** takes the limit away; anything but a
  positive number is refused before it is sent.
- **Advanced:** the size at which an agent's conversation is compacted, for this folder.

Keep awake and the notifications are yours, for every folder. The page can turn only those two
(`POST /api/settings/switch`, `allowedBody` in `src/main/agentd.ts`).

### Automation

How much agents do without you in this project ([docs/automation.md](../../docs/automation.md)),
in `src/renderer/automation/`, over `GET` and `POST /api/automation`. The presets are cards:
**Hands-on**, **Review** (where a project starts) and **Autopilot**. Under them is a row per dial,
with a line on what it does; changing one makes the profile **Custom**, said on the card it is based on, and picking a card
takes the changes back.

- **Merge**, on **Into listed branches**, has the list of branches: with none, nothing is merged.
- **Done means** has the checks a step needs. **Add a check** adds one; point at one to remove it.
  The last one stays, or any work would be done.
- A dial that a skill of the project sets says **Set by skill**, with the skill's line under it. It
  can't be changed until you turn on **Profile wins** there, which holds for this project
  ([how skills are read](../../docs/adr/0026-automation-profiles.md#when-a-skill-says-otherwise-679)).
- **Plan first** says **Set by overnight mode** while that is on, and can't be changed until it ends.

A chat may have a profile of its own: the **Profile** row of [New chat](#new-chat)'s settings, and
of the button in an open chat's composer. A change in an open chat counts from its next step, and
shows as a line in the chat. Where a skill says otherwise than that profile, its line shows under the
row with **Profile wins in this project**, the project's own switch (`ChatConflicts.tsx`,
`docs/design/40`).

### Appearance

**Appearance**, in Settings, has the theme (light, dark or the system's),
accent, density (compact, comfortable, roomy), text size (12 to 15), code font and **Reduce motion**
([Motion](#motion)). The accent is graphite, or
any colour: nine swatches, a hue slider or a hex value. A colour that would not read on the theme
is shown darker or lighter, with the same hue (`design/accent.ts`). So is one that looks like a
meaning colour, such as the green of Working: the meaning colours never move.

A change shows at once in every window. The main process keeps it for all folders under
`<ORCH_HOME>/desktop/appearance/`, as it keeps the layouts; a missing or damaged file gives the
defaults.

## The chat list

The sidebar of Chats (`src/renderer/chats/`) lists the folder's chats by state: Working, Waiting
on you, In review and Done ([ADR 0015](../../docs/adr/0015-reviewed-design.md)). The service owns
the states (`GET /api/projects/<name>/chats`, [docs/usage.md](../../docs/usage.md)); the list
shows them, and is read again with each live state, after each change made here and when the
window comes to the front. A row has:

- a dot in its state's colour (hollow for Done), the title, and when the chat last changed;
- one line of what is happening: the worker at work and the step it is on ("core working · 3 of 5
  steps"), or with several at work the steps all of them have done; that a question or a plan waits
  on you; the open pull request of a chat in review; or how the chat got to Done. In a folder with
  several repositories it says where: "web editing · frontend", "backend · tests pass", "both repos ·
  PR #8, #31", "backend · merged".

A click opens the chat in the [Chat tab](#the-chat-tab). A right-click on a row, or its `⋯` button,
has what applies to the chat:

- **Mark done** (⌘D for the open chat): while its agents work, you pick between stopping them
  and letting them finish first. A chat that waits for your answer needs the answer first.
- **Back to working:** for a chat in review or done.
- **Snooze for a week**, and **End snooze**.
- **Rename**
- **Archive:** hides the chat and keeps everything. It asks first when work is not merged.
- **Delete chat…:** says what goes (the record, the worktrees and local branches) and asks first.
  Nothing on a remote is touched.

At the foot, **Snoozed** and **Archive** show the chats that are out of the list in its place, with
how many they are. A second click brings the list back. An archived chat can be restored, renamed or deleted; it still opens in the Chat tab.

**Outside chats**, under the chats, lists the agents that are in none, when there are some: the
project's own lead, or an agent started on its own from the command line. Each row says its status,
"Taken over", or "Waiting on you" when it or an agent below it has a question open. A click shows
the agent's card in the Chat tab, with those of the agents below it and
[their actions](#an-agents-actions).

### History

**Archive** has a search over it, which finds any chat of the folder by its title or its record,
archived and snoozed ones too, whatever program ran it
([ADR 0014](../../docs/adr/0014-any-agent-one-history.md)). The service keeps every chat's record
itself (`GET /api/projects/<name>/chats/search?q=`, [docs/usage.md](../../docs/usage.md)), so a
chat stays searchable after its program's own session files are gone. While the field holds text
the results take the list's place, the last active first: each with its dot, its title, "Archived"
when it is, and a line around the words in its newest entry that holds them, with how many
entries do. Escape clears the field, then closes the archive.

A click opens the chat in the Chat tab, archived or not, and the composer continues it. A message
brings an archived chat back to the list. When its program still has the session, the turn
resumes it; when it has not (deleted, or another program), the service starts a new session from
a summary of the record, and the chat shows one line saying so.

## New chat

**New chat** (`src/renderer/chats/NewChat.tsx`) fills the main area, as a chat app does: "What
should we work on in my-app?" over a large composer. A folder opens on it. The button at the top of
the sidebar, **New chat…** in the palette, File > New Chat and ⌘N (Ctrl+N elsewhere) open it too.
Send, or Enter (Shift+Enter starts a new line), starts a chat with your message
(`POST /api/projects/<name>/chats`, [docs/usage.md](../../docs/usage.md)) and opens it. The
chat is titled from the message's first line, and a few seconds later with 3 to 6 words that sum
it up ([chat titles](../../docs/configuration.md#chat-titles)). Opening another chat leaves New chat, and what you
wrote stays until you send it.

- **Attach** (+): **File…** attaches a file of the folder, by its path.
- **Microphone:** dictates into the box ([Dictation](#dictation)).
- **Settings** (`chats/ChatSettings.tsx`): one button that says what the chat runs with, such as
  "Opus 5.5 · High · Auto". It opens a small panel with a row for each; a row with more to choose
  from opens its list in the same panel, and a long list scrolls there, never the page.
  - **Profile:** the [automation profile](#automation) of this chat only. It starts as the
    project's.
  - **Model** (`chats/models.ts`): every model of the programs installed and signed in, under its
    program. It starts as the folder's: its program (else the first that can run), and the model
    the folder sets for it, else yours, else the program's own (**Default**, and the button names
    the program). Two models of one name, an alias and the version it means, show once.
  - **Effort:** **Low**, **Medium**, **High** and **Max**, those the program has; one with no
    `max` has **Extra high** (`xhigh`) as its top. It starts as the folder's, else yours; with
    neither, none is pressed. Another program keeps your effort if it has it.
  - **Workflow:** **Auto** runs the folder's default, the workflow named in its
    `.agents/config.yaml`, or the built-in `default` when it names none. The others are the
    workflows the folder can run; **Manage workflows…** opens the Workflows view.
  - **Branch** (in a Git folder): the local branch the chat's worktrees start from, the project's
    base branch first. The agents' own `orch/` branches are not offered.

  Nothing is sent unless you change it. A model or an effort goes with its program, as `provider`,
  `model` and `effort`; a profile, as `profile`.
- **Issue cards** under the composer: the three open issues changed last that no chat works on
  yet, from the folder's [issue sources](#issue-trackers). Pick one to start from it, with or
  without words of your own. Its title and body go into the message as untrusted data, and the
  chat is linked to the issue. A bug starts on the **Debug** workflow when the folder has it, as
  from the [Issues view](#the-issues-view).

**Agents and models**, in Settings (`settings/FolderSettings.tsx`), sets the folder's
defaults: the program its chats run on (the project's default provider,
`POST /api/projects/<name>/provider`), and their model and effort on that program (the
project's `lead` settings for it,
`POST /api/settings`; the folder's other settings are kept). **Default** takes yours. Only
programs installed and signed in are offered. A window has only its own folder's settings
(`main/folders.ts`), and the app writes only a folder's settings, and of
yours only two switches ([Settings](#settings), `main/agentd.ts`).

## The Chat tab

The Chat tab (`src/renderer/chat/`) shows the chat of the agent picked in the sidebar: the chat
whose lead it is, or the one of the lead above it. The service pushes the chat's record
and its agents' checklists to it as they change (`GET /api/live?chat=<id>`,
[docs/usage.md](../../docs/usage.md)), whatever program ran each agent.

- **The conversation:** your messages on the right; the agents' on the left, their Markdown drawn
  ([above](#text-that-is-markdown)).
- **Turns** (`chat/turns.ts`): what an agent did, from the message that started it to its last word,
  is one group, also when others work at the same time. Its head has the agent's name, its role,
  what it is for, how long it took and when it began. It is open while the agent works; once the
  turn is over it folds to its last message, a plan or file it brought, and what came of it ("3
  files · 2 commits · result"). Click its head to open it. One
  that ends under your pointer or focus folds as you leave it. An agent that waits for those at work
  has a line under them.
- **A worker's result**, when its role has an output schema, is a card (`chat/ResultCard.tsx`): how
  it went, the summary, the commits, the tests, what is still open, and everything else under its
  name, whatever its shape. A commit opens in Source control's [graph](#the-commit-graph).
  **Show raw** has the JSON, with the branch too, which the chat's header shows. The service says which reply is one (`answer`), never its characters.
- **The plan** you approved, under the reply before it: its steps, the workers, and **Open** for its
  text (`GET /api/projects/<name>/chats/<id>/steps/<step>/file`).
- **Edit cards:** "core edited `src/events.ts` +22 −3", folded. The card opens to the changed
  lines, from the first change on. A file with no lines to show (a binary file, a large one) says
  so. The path opens the file in the [Changes tab](#the-changes-tab). In a folder with several
  repositories it starts with the file's own: "backend · src/routes.rs".
- **Folded commands:** "Ran 3 commands · grep, sed, pytest (31)": what they did, each once
  (`src/renderer/chat/commands.ts`), the tests that passed, and passed or failed. Open it for each
  command as it ran, its output and its exit code. A batch that failed opens by itself.
- **Paths** are written short here and in the [Team tab](#the-team-tab)
  (`src/renderer/chat/paths.ts`): a file of an agent's worktree from the worktree's top, the
  worktree as its project's name, your home folder as `~`, and cuadrilla's own folder as
  `cuadrilla`. A command's details and a block of code in a message, which you may copy, keep them
  whole.
- **Quiet lines** for the messages between workers ("core and renderer talked · 2 messages"), with
  **Team** to read them in the [Team tab](#the-team-tab), and for other tool uses ("Read
  `src/api.ts` and 2 more", "Used Grep, Glob"), folded until you open them. What the lead and a worker tell each other is in that worker's
  conversation and in the Team tab. cuadrilla's own lines are small and grey, after a dot.
- **Live lines:** what each working agent does right now, its command or edit that has not ended,
  else the step of its checklist in progress. A lead that waits for its workers has none.
- **The run**, over the conversation while a chat on a workflow other than `default` works or waits
  on you: a card per step ([workflows.md](../../docs/workflows.md#watching-a-run)). It takes the
  Progress panel's place, except in a folder of several repositories.
- **Progress**, on the right while the chat works or waits on you: the workflow's steps with the
  current one marked, how long the run took so far and what it changed, then a card per agent with
  its model, a progress bar, what it does and its checklist. A finished agent's card has no
  checklist. A chat of one agent with no steps to follow has no panel. In a folder with several
  repositories it says how many the chat changed; the chips in the header have each one's lines.
- **One agent's conversation:** click its name in Progress or in the Team tab. It holds the agent's
  turns, its brief from the lead and the messages it sent and got, with its edits unfolded. The
  **Showing** bar over it goes to another agent, to the **Lead only**, or back to **Everyone**; once
  the chat rests, a chat of several agents always has it, with **Fold all** for the turns. Beside it
  are its card, the files it changed, the paths it owns and whom it talked with. The composer is the lead's, so a
  worker's conversation has none: message a worker in the Team tab.
- **What happened** (`chat/OutcomeCard.tsx`), first in a chat in review or done: how the work ended,
  in the lead's own last sentences; what changed, by repository, which opens it in the
  [Changes tab](#the-changes-tab); its pull requests; the checks that passed, failed or did not run;
  what the agents left open; and the one next step as a button: **Test it in the Preview**,
  **Land** or **Mark done**. What landed without a pull request is named with its base. **Ask for
  changes** goes to the composer. In a chat in review with files left to commit the step is **Commit
  the changes**, and after a turn that failed or was stopped, **Tell the lead how to go on**. The
  service says all the rest of it (`GET /api/projects/<name>/chats/<id>/outcome`); it is read again when
  something of the chat changes, not on a timer.
- **What it waits for**, over the conversation of a chat that waits for your answer
  (`chat/WaitsBar.tsx`): **Read the plan** opens it in the [Plan tab](#the-plan-tab), and **Answer
  it** opens the [Inbox](#the-inbox).
- **Team**, on the right once a chat of several agents rests: what each was for, how long it worked
  and what it changed (`chat/TeamAside.tsx`). Click a name for its own conversation, or, on
  a [wide window](#small-and-wide-windows), for its details beside it.

The latest 200 entries show; **Show earlier** reads the ones before. The record is read again
with each live state, and pushed while an agent of the chat works. It stays at the bottom while you
have not scrolled up; a chat that rests opens at its top, with what happened.

The composer under the conversation sends the chat's lead a message. **Send now**, or Enter
(Shift+Enter starts a new line), is a turn of its own (`POST /api/agents/<id>/messages`), after the
one that runs. That turn also reads the queued messages. A refused message stays in the box, with
the reason.

Beside it are the microphone ([Dictation](#dictation)) and what the lead runs on: its menu sets the
model of the lead's next turns.

**+** has what goes with the message, and another way to send it. What it attaches shows as chips
you can remove:

- **File…:** a file of the agent's worktree (as git lists it), by its path; the agent reads it
  in its own worktree.
- **Terminal selection:** the text last selected in one of the agent's terminals. The Terminal
  panel keeps a terminal's selection after you switch to the Chat tab.
- **Change hunk…:** one hunk of a file the agent changed against its base branch.
- **Queue for its next turn**, once there is something to send: into the lead's inbox
  (`POST /api/agents/<id>/inbox`), from `user`. It starts no turn, and shows in the conversation at
  once.

The Preview panel's **Select** adds an element of the preview
([Selecting an element](#selecting-an-element)).

The attachments are written into the message after your text, the selection and the hunk as
fenced blocks, so a queued message and one sent now carry them alike. Attachments alone can be
sent.

## The Team tab

The Team tab (`src/renderer/team/`) shows when the open chat has more than one agent, with how
many. It is that chat's team only; no screen shows the messages of every chat at once.

- **Agents**, on the left, a card each, under the one that started it: its square, in a colour the
  Changes tab gives it too, its name and role, its program and model, how it stands, and what it is
  for. A card at work says what it is at: its open tool use ("Editing Ticker.ts"), whom it waits
  for, or its current step, with how many are done. **Waiting on you** marks one with a question
  open for you, **Taken over** one you drive, **Archived** one you archived. The last line is what
  it did: the repositories it changed, in a folder of several (**both repos** for one that changed
  none, such as the lead), how many files and commits, or a reviewer's verdict, how long it worked,
  what that cost, and the paths it owns when it may not edit them all. Over the cards is what all of
  them cost and worked. The model's tooltip says how full its conversation is.
- **The picked agent**, on the right (`AgentDetail.tsx`), at first a worker that is at work: its
  result, as the [card of the chat](#the-chat-tab) or as text, its commits, the files it changed,
  the messages it sent and got, and its brief, folded. A commit opens in the
  [graph](#the-commit-graph), a file in the [Changes tab](#the-changes-tab). **Show its turn in the
  chat** opens its own conversation.
- **All messages**, beside its messages: every message between the chat's agents, oldest first
  (`GET /api/teams/<lead>/messages`, [docs/usage.md](../../docs/usage.md)). The same words sent to
  several agents show once. A message that fixes an interface others rely on is marked
  **contract**, one that wakes its reader **blocking**, and one its reader has not had yet "not
  read yet". One taken back is not shown.
- **The box** under them writes to the picked agent; **To** picks another. Enter sends, Shift+Enter
  starts a new line. The message starts a turn, so it is in that agent's conversation, not in this
  list. **Add an agent** starts a message to the lead, which starts the agents of its chat.

What the agents did comes from `GET /api/projects/<name>/chats/<id>/team`. It is read again when an
agent's status changes and, while one works, every 10 seconds; the messages every 2.5 seconds.

### An agent's actions

The `⋯` menu of an agent (`src/renderer/team/AgentActions.tsx`) is beside the picked agent's name
in the Team tab. It is also in the chat's header for a chat with one agent,
and on the card of an agent [outside any chat](#the-chat-list). An archived agent has none.

- **Stop** its turn, or **Compact** its conversation.
- **Archive** it. With unmerged work, you confirm first.
- **Change model:** the model and effort of its next turns. An empty one goes back to the default.
- **Open terminal** and **Take over** ([the Terminal panel](#the-terminal-panel)).

## The Changes tab

The Changes tab (`src/renderer/changes/`) shows what the open chat changed, committed or not,
against its base branch. The tab says how many lines were added and removed.

- **On the left**, the changed files by folder, with their lines added and removed. Deleted files,
  submodules, and binary or large files are marked, and in a chat with workers, each file has the
  square of its agent: the one whose worktree it is in or, where several share a worktree, the one
  whose owned paths cover it (the worktree's own agent when none do). **By agent** lists each
  agent's files instead, every worktree of the chat at once; **By commit** (with Git) lists them
  under the commits of the branch that changed them (a file under each commit that touched it),
  then the files not committed yet. A file picked there still shows its whole change against the
  base.
- **On the right**, the diff of the file you pick. Each line has one number: after the change, or
  before it for a removed line. **Show in Changes** on an edit card in the Chat tab picks its file.
- **Changes of** picks the agent, in a chat whose workers have a worktree each.
- **Split ▾** shows the diff in one column (**Unified**), or the file before the change beside it
  after (**Split**), each removed line next to the line added in its place.
- **Ask for a change** sends the file's agent what you want changed in it. A line's number
  opens a comment on that line, sent to the same agent with the lines of the diff up to it. Both are ordinary messages (`POST /api/agents/<id>/messages`): an agent
  that is working reads them after its turn.
- **Under the list**, how many files and commits the branch has, and whether it is pushed:
  "pushed", "2 not pushed" (commits its remote branch lacks) or "not pushed" (no remote branch).
  It goes by what was last fetched or pushed (`code/commits`).

- **Revert file** puts the picked file back as the base branch has it, in the agent's worktree,
  as a change not yet committed (`POST /api/agents/<id>/code/revert`). What the file held is
  kept first: **Put `<file>` back** undoes the revert.

While something is not committed and no agent of the chat is at work, the tab is where you commit
it (`CommitPanel.tsx`, `uncommitted.ts`), whatever the chat's automation profile
([ADR 0026](../../docs/adr/0026-automation-profiles.md#a-commit-of-what-you-choose-672)):

- **A tick per file and per hunk**, all on, but for a new file whose name says that it holds a
  secret (`.env`). A new, deleted or binary file goes whole. What you untick stays in the worktree,
  and stays unticked after the commit.
- **The message** is drafted from what you last asked for; change it as you like. **Commit**
  (⌘Enter) makes one commit in each repository with something ticked, with its hooks; when one
  refuses, those before it are made. A file that changed since you saw it is refused, and the
  changes are read again.
- **Committed**, under them, has the files that the branch has already, with their diff against the
  base. **Revert file** of a file not committed is in the **Split ▾** menu.
  The revert of a committed file is a change to commit too.

While an agent works, the tab groups the files as above. Once everything is committed, it does so
again.

A chat has no changes to show until one of its agents needs a branch. The changes come from the
service's code view (`GET /api/agents/<id>/code/changes` and `code/patch`), of the agent whose
worktree is the chat's (`worktree_agent` in the chat list). They are read again when an agent of
the chat starts or stops and, while one works and the tab shows, every 2.5 seconds.

In a folder without Git the chat works on a copy, and the tab compares it with the folder as it
was copied, or last applied to:

- **Undo changes** puts one file of the copy back. A snapshot is taken first: **Put `<file>`
  back** undoes the undo.
- **Apply to folder** writes the changes to the folder. If a file changed there since, it names
  the file and writes nothing until you pick **Overwrite**.

In a folder with several repositories
([ADR 0024](../../docs/adr/0024-chats-across-repositories.md)) the tab has both. A file is named with
its repository, "frontend · src/app.ts", and is reverted there. **By commit** has the commits of
every repository, and "pushed" means that each branch is. A repository's chip in
[the chat's header](#the-chats-header) shows its files alone, and commits only in it;
**Show all changes** brings back the others. The folder's other files are undone and applied: a line
says what they are ("2 notes in the folder, outside any repo: PLAN.md, docs/api.md"), with
**Apply**. The Chat tab ends with the same line once the chat is in review or done.

### Conflicts

When a merge stops because both sides changed the same lines, the **Conflicts** tab
(`src/renderer/conflicts/`, [design 47](../../docs/design/47-conflicts.png)) lists the files. *Yours* is the
chat's branch and *theirs* is its base ([ADR 0033](../../docs/adr/0033-resolve-conflicts-in-the-worktree.md)).

- For each conflict: **Keep yours**, **Keep theirs**, **Keep both**, or **Edit the result**. A choice is
  written into the file at once, and you can change it until the file is marked resolved.
- A file that one side deleted, or that is no text, is kept whole from one side.
- **Mark this file resolved** stages it. Once all are, **Finish the merge** commits, in every repository.
  This lands nothing: **Land** does, after it.
- **Abort the merge**, in the chat's header, asks first, then puts everything back as it was before.
- **Let an agent resolve them** has a worker of the chat write the files. You review each as a diff,
  then mark it resolved, or press **Undo what it did**.

Source control has the same view for each chat, and for your own checkout, where a pull or a rebase you
ran in a terminal shows too. Agents don't work in your checkout, so none is offered there.

Git holds the state (`src/main/conflicts.ts`): what is in conflict, and what was resolved, is read from the
index. A file that something else changed since you looked refuses the choice.

## Dictation

Every box where you write to an agent or comment has a microphone button: the composer, New chat, the
Team tab's box, comments on a plan, a diff, a pull request or an element of the preview, a draft
review, and the Inbox's answers ([ADR 0034](../../docs/adr/0034-dictation-on-the-mac.md)).

Click it and talk. It says **Connecting…** until the engine is ready, then **Listening**, with your
voice as a waveform beside it, and the words appear at the cursor as you say them, in place of what
was selected. Click again, or press Esc, to stop; or hold the button while you talk. The box is
read-only while it listens and yours again as soon as it stops; what it holds can be sent once the
last words are in, a moment later.

There is nothing to set up. The first time, macOS asks whether cuadrilla may use the microphone and
speech recognition. If either is refused, a line beside the button says so, with a link to the right
pane of System Settings.

**Settings › Dictation** chooses the engine, kept in `<home>/desktop/dictation.json`:

- **This Mac** (the default) is macOS's own speech recognition, held to this Mac: no key, no download
  by the app, and no audio leaves it. It recognizes your Mac's first language. A Mac that has no
  model for that language on it yet gets one when Dictation is turned on in System Settings ›
  Keyboard, and the button says so.
- **Deepgram** needs a Deepgram API key, which the main process keeps encrypted with the system
  keychain (`<home>/desktop/dictation-key.bin`) and never gives back to the page. What you say goes
  to Deepgram.
- **whisper.cpp** runs [whisper.cpp](https://github.com/ggml-org/whisper.cpp) on this computer, in
  English. It needs whisper.cpp's `whisper-server` on the PATH or in Homebrew's folders
  (`brew install whisper-cpp`) and a speech model (`ggml-base.en.bin`, 148 MB), which **Download**
  fetches once into `<home>/desktop/whisper/` and checks against its checksum. The first dictation
  starts `whisper-server` on 127.0.0.1; it keeps running until the app quits. The words come about
  a second behind.

Only the engine chosen is used: when it can't work the button says why, and links to the settings.

The page sends the microphone as 16 kHz PCM to the main process (`src/renderer/dictation/`), which
passes it to the engine (`src/main/dictation.ts`) with the live state's project, agent and owned file
names as hints. For the Mac's own that is a small helper, `cuadrilla-speech`
(`native/speech/main.swift`, `src/main/speech.ts`), one process per dictation. `pnpm package` builds
it into the app. For a development run, build it once with `node scripts/build-speech.mjs` (it needs
the Xcode command line tools); macOS then asks on behalf of the program that started the run, such
as your terminal, and ends the helper if that program gives no reason to use speech recognition.

To check it by hand, in the packaged app or a development run with a temporary home:

- [ ] The first click asks for the microphone, then for speech recognition; then it listens.
- [ ] Click, speak, click: the words appear at the cursor while you talk, with punctuation.
- [ ] Speak, pause for five seconds, speak again: the words before the pause stay, once.
- [ ] Hold, speak, release: the same, and it stops on release. Esc stops it too.
- [ ] The waveform follows your voice and is flat when you are silent.
- [ ] With the network off, it still works.
- [ ] A project or agent name is spelled as in the app.
- [ ] Refuse either permission in System Settings: the button says so, and its link opens that pane.
- [ ] **Settings › Dictation**, Deepgram: a key with a space is refused; with a wrong key the button
  gives an error and a link back.
- [ ] whisper.cpp: without it the section says how to install it; **Check again** finds it,
  **Download** shows its progress, and dictation works with the network off.
- [ ] Quit the app: no `whisper-server` or `cuadrilla-speech` process is left running.

## The Terminal panel

The Terminal tab is yours, not the agents': it shows the open chat's terminals only. With none
open, **Open a terminal** starts a shell in the chat's worktree, and **+ New terminal** another
one beside it. `` ⌃` `` shows the tab from anywhere and goes back. **Open terminal** in an agent's
`⋯` menu opens a shell in its working directory (its worktree, or the checkout it shares), opens
its chat and shows the Terminal tab. Opening it again shows the agent's newest shell. A shell
doesn't affect the agent: its turns go on as before.

- **The chat's ports:** a shell gets the chat's ports in its environment (`PORT`, `ORCH_PORTS`).
  Each server that runs on them has a card over the terminal, with **Open in browser** and **Show
  in a Preview tab**; closed, it stays closed while that server runs. The browser opens
  only this machine's pages (`localPage` in `src/main/previews.ts`).

- **The shell** is your `$SHELL` (else `zsh` on macOS, `bash` elsewhere), with the app's
  environment, so `cuadrilla` in it uses the app's home.
- **Names:** each terminal is named by the program in its foreground (`pnpm dev`), with a green dot
  while one runs, else by its shell. A shell in another worktree of the chat also names its agent.
  The main process asks `ps` shortly after output, and only when a command was entered or the
  program changed. The name stops at the first option or address, which can hold a password.
- **Tabs:** one per open terminal. An amber dot marks a terminal that asked for your attention with
  an OSC 9 or OSC 777 notification (its text is the tab's tooltip) until you show it. A tab whose
  shell ended says "exited"; `×` closes a terminal and ends its shell.
- **Reloads:** the shells run in the main process (`src/main/terminals.ts`, with node-pty), which
  keeps the latest 256 KiB of each one's output. A reload of the window, or another tab or view
  shown meanwhile, loses nothing. Quitting the app ends them.

**Take over** (in an agent's `⋯` menu, or in **Terminal actions**, the `⋯` at the end of the terminals) continues the
agent's conversation interactively in a terminal of its own, for example `claude --resume <session>` in its
worktree. While you drive it, agentd starts no turn of the agent: messages to it queue, and
its card marks it **Taken over** ([ADR 0005](../../docs/adr/0005-take-over.md)).
**Hand back** ends the CLI and gives the agent back, and its queued turns run in order.
Leaving the CLI yourself, closing its tab or quitting the app hands back too, always once the
CLI has exited, so no turn starts while it still writes the session: a closed one gets SIGHUP,
then SIGKILL after 5 seconds, and one that outlives even that stays taken over. agentd refuses a
take-over while a turn runs or before the agent's first turn, and the panel says why. If a
hand-back fails (the service is down), the tab says so; `cuadrilla handback <agent>` clears it.

The main process takes the directory from the live state, never from the page. It asks agentd
for a take-over itself: the take-over routes are not among those the page may call, so nothing
pauses an agent without a terminal that hands it back. node-pty
1.1.0's macOS prebuilds lack the execute bit on their `spawn-helper`; the main process restores
it before the first shell (`src/main/pty.ts`).

### Run commands

What the project runs to be tried ([ADR 0029](../../docs/adr/0029-run-commands.md)). The service
finds the commands in the project's files ([where](../../docs/configuration.md#run-commands)).

- **Confirm:** **Run commands**, where no terminal is open or in a terminal's `⋯`, lists what was
  found, with **Confirm and run**. Settings › **Run commands** has a row for each: its name, its
  repository in a folder of several, the command and the port it asks for, if any. **Add a
  command** offers what else was found. Nothing runs before you confirm, and **Find them again**
  forgets what you confirmed.
- **Run:** once confirmed, **Run commands** is the first pill of the Terminal tab. Its commands run
  side by side in the chat's worktree, each in a terminal of its own (`RunPanes.tsx`). The port
  shows once something listens there; click it to open the page in the Preview tab.
- **Restart** ends one, waits until it has, and starts it again in the same terminal, as the
  project has it now. The pill's `×` stops them all. Archiving or deleting the chat does too.
- In a folder of several repositories, **+ New terminal** asks in which one, and the terminal's
  name has it: `zsh · backend`.

### Setting up a chat's copy

A chat's worktree is a bare checkout until a command makes it ready
([ADR 0043](../../docs/adr/0043-worktree-setup.md),
[what is found](../../docs/configuration.md#setting-up-worktrees)); `src/renderer/setup/` shows both
sides of it, as `docs/design/68` and `69` draw them.

- **Choose it** in Settings › **Worktrees**: a command per repository, filled in with what was found
  in its lockfiles. It doesn't run before you choose **Use this**. An empty one sets nothing up.
  When the files later say another, the page offers it and keeps yours.
- **In the chat,** a card stands over the turn that waited for the setup: each repository, its command
  and how long it took. Of one that failed it shows the last lines, with **See all output**,
  **Skip it** and **Try again**. What the lead asks about it is answered in its turn, when the
  question has options. Otherwise the bar over the chat leads to it, as to any other. The chat list says
  *Setup failed in frontend*.
- **Its env file** ([ADR 0044](../../docs/adr/0044-env-files.md),
  [what is found](../../docs/configuration.md#env-files-in-worktrees)): **Copy mine**, with a tick for each
  file, **Its own**, from a file such as `.env.example`, or **Let the lead decide**. It is saved as you click
  and holds for new copies. The page shows how many values a file has, and never one of them.
- **In the chat,** a line says what the lead picked and why, with **Use mine instead** or **Give it its own**.
  The chat's menu has the same for any chat. When your file changes later, a line offers it; until you
  take it, the chat keeps the old one. A file that Git would commit there is left out, and a line says so.

## Source control

The Source control view (`src/renderer/source/`) shows the folder's Git by task
([ADR 0031](../../docs/adr/0031-source-control-by-task.md)), on two pages. **Changes** is a sidebar
with a section for your checkout and one for each chat that has a worktree, with the diff of the file
you picked beside it, and **History** the [commit graph](#the-commit-graph). The button beside the
view's name goes from one to the other (`Side.tsx`), and the view opens on the one you saw last.
Changes has:

- **Sections:** each has its changes and a count, and folds with a click on its head. The menu at the
  top shows **All tasks**, **Your checkout** alone, which is where you
  [commit and push](#commit-and-push), or one chat. In a folder with several repositories, each
  section lists its own inside it. What you folded and picked stays while the window is open.
- **A chat's section** (`ChatSection.tsx`) is headed by the chat's title, its branch, and where it is
  (working, in review, its pull request). It has the changes in the chat's worktree, to stage,
  discard and commit there as in your checkout, and its commits that haven't landed, each with the
  agent that made it when the chat's record tells. A click on a commit opens it in History. The
  **…** menu on its head, or a right-click, opens the chat or its Changes, and shows its worktree in
  the Finder. **Land** is the [chat header's](#the-chats-header). Worktrees are removed with their chats, not here.
- **From a chat:** a file of your checkout that you applied from a chat says which ("from *Fix the
  login*"), until it changes again.
- **Fetch**, **Pull** and **Push** are of your checkout, in every repository of the folder; Push only
  where there is something to push. While one runs, its button says so and all three wait; if it
  fails, git's own reason shows under them, with the repository's name when there are several.
- **Branch:** the branch checked out in each repository of your checkout, with its upstream
  (`origin/main`) and what there is to push and to pull. One that isn't on a remote yet has
  **Publish**, which pushes it to `origin` (or the folder's only remote) and tracks it. A repository
  with no remote has a **Remote URL** field: **Add remote** runs `git remote add origin <url>`, and
  Push then reads Publish.
- **Branches:** a click on the branch opens the repository's branches (`BranchMenu.tsx`,
  `src/main/branches.ts`): the local ones and those only a remote has, the newest commit first,
  with a box to filter them. A click on one switches to it; one of a remote's gets a local branch
  that tracks it. **New branch from…** starts one at any branch or commit, else where you are,
  and switches to it; in a folder with several repositories, in each you tick, or in none when one
  of them can't have it. With
  the pointer or the focus on a row, **Rename** and **Delete** show. Delete asks first, says how
  many commits are only on that branch, and leaves the remote's branch alone. A renamed branch that
  was on a remote reads Publish again, under its new name. A switch takes your uncommitted changes along,
  what is staged as staged (`src/main/carry.ts`); when they conflict with what the branch has, it names
  the files and nothing changes. A chat's branch opens the chat: it
  can't be switched to, renamed or deleted here, as its agents work on it in a worktree. Nor can
  another branch checked out in a worktree.
- **What the host says of a branch** (`BranchFacts.tsx`) is beside it in that list and at its last commit in History:
  its pull request, where its reviews stand and its checks (`#66 · approved · checks passed`), or
  **No CI** when the repository runs none. A branch without a pull request has the checks of its
  pushed commit, for the 20 of `origin` with the newest commits; one never pushed shows nothing.
- **Staged** and **Changes:** the files not yet committed, new ones among the changes, each with its
  folder and a letter: M modified, A added, D deleted, R renamed, C copied, U untracked, ! in
  conflict. A file staged and changed again since is in both. With the pointer or the focus on a
  row, **Stage** (+), **Unstage** (−) and **Discard** (↶) show; the headings stage or unstage all.
  While nothing is staged, the changes have no heading: its buttons are at the end of the
  repository's line, with the pointer on it.
  Discard asks first: it puts a file back to what is staged of it, else to the last commit, and
  moves a new file to the Trash. Staging a file in conflict marks it resolved. A repository inside
  this one, such as a worktree, is listed and left alone.
- **Message**, once something is staged: a line for the subject and, under it, a **Description** for the body, which may stay
  empty. ⌘Enter (Ctrl+Enter elsewhere than on a Mac) in either commits what is staged, with the
  repository's hooks. A whole message pasted into the subject is split between the two. A message not sent stays while you look elsewhere.
- **Stash**, in the heading of the changes, puts them all away: staged, unstaged and new files. A
  repository inside this one, such as a worktree, stays as it is. **Stashes** shows while there are
  any, each with the branch it was made on; with the pointer or the focus on one, **Apply** puts its
  changes back and keeps it, and **Drop** deletes it, once you say so. The list is the
  repository's, so what agents stash in their worktrees is in it too (`src/main/stashes.ts`).
- **To push** and **To pull:** the commits on each side, the newest first, up to 50 each.
- **Pull requests:** the open ones, the newest first, each with the comments that wait for you, else
  its checks, or its review (approved, changes requested) once they passed. A chat's pull request
  opens that chat's Pull request tab. Any other opens as a new chat: its head is fetched from `origin` (a fork's too) into a local
  branch, and New chat opens with that branch picked, so the chat's worktrees start at the pull
  request's head. The branch has the pull request's name when it is in this repo, else
  `pr-<N>` (`src/main/pullChat.ts`). A local branch of that name is kept when it already has the
  head and moved forward when it is behind; one with commits of its own is never rewritten, and
  the row says why it can't open. When the pull requests can't be read, this section says why, with
  **Sign in** when that is what is missing.
- **New pull request** (`NewPull.tsx`), the button beside the view's name, and the **+** of a list of
  pull requests, which starts with only that repository ticked: from any branch into any other, with
  no chat. It starts by the project's
  [branch flow](../../docs/automation.md#where-chats-start-and-land): the work branch into the release
  branch, which it says is a release, or another branch you have checked out into the work branch. Each repository of the folder
  says how many commits and files it would bring, or why there is nothing to open: nothing to bring,
  no such branch, no remote, or one that is open already. Untick one to leave it out. A branch is
  taken as the remote has it: commits you haven't pushed stay out, and the row says how many. Only a
  branch the remote has never had is pushed first. **Draft with Lead** has the quick model of the
  project's program write the title and the description from the commits; what you wrote yourself
  stays. The service reads the branches and opens them, with `gh` or `glab`, like
  [Land](#the-chats-header).

### Commit and push

**Your checkout**, picked in the menu at the top (`CommitView.tsx`, `docs/design/52`,
[ADR 0036](../../docs/adr/0036-commit-to-any-branch.md)), or **Push it, or commit to another branch…**
under a message:

- **A card for each repository.** Its files have a tick, which is Git's index: ticking one stages it. The
  repository's own tick takes it into the commit, with all its files when none is ticked, or leaves it
  out and keeps its ticks.
- **Commit to** is the branch checked out, and opens the same branches as above: picking another
  switches there with your changes.
- **The message** is one for every repository in the commit, or one for each with **A message for each
  repository**. ⌘Enter commits.
- **Commit** commits. **Commit and push** opens the ways to push: to the branch's remote, which a new
  branch gets the first time; to another remote branch, one there or a new one; and with a pull request
  into the branch you pick, titled and described by the commit's message (`src/main/branchPull.ts`).
  **Also push** takes along the commits of the repositories that aren't in this one. What is known to
  stop the push stops the commit too; when the push fails after it, the card says that it committed.
- **A row with Push** for each repository with commits not pushed, or whose branch isn't on the remote.

Fetch, Pull, the stashes and the pull requests are under **All tasks**. A chat's worktree stays on the
chat's branch, and says so under its message.

**The diff** (`DiffView.tsx`, `monaco.ts`; [ADR 0022](../../docs/adr/0022-monaco-diff.md)). A click
on a file shows it before and after in Monaco's diff editor, read-only, opened at its first change:
**Split** side by side or **Inline**, in the menu of its bar. The bar says where the file is: the
chat, the repository, the path. For a chat's file it has **Open the chat** and **Show worktree**, and
under it a line says which agents changed the file. A staged file is compared with the last commit (HEAD); one in
Changes, with what is staged of it, else with the last commit; one in conflict, with yours.
**Stage** or **Unstage** is in the bar for a file of your checkout, and on its row for a chat's; the
diff then follows the file to its other group.
Above each hunk, a header says where it is (`@@ -14,3 +14,5 @@`), with **Stage hunk** or **Unstage
hunk**: only that hunk goes into the next commit, or out of it, and the file on the disk stays as it
is (`git apply --cached`, with `--reverse` to unstage; `src/main/hunks.ts`). Changes with more than
two unchanged lines between them are hunks of their own. One that changed since it was drawn is
refused. A new, deleted, binary or conflicted file has no hunk headers: it is staged whole.
A click on the same file, or Escape, closes the diff; so does committing it. A binary file
and one over 2 MB say so instead (`src/main/fileDiff.ts`).

The page names a file by its path, and the main process acts only on a path that is one of the
repository's changes at that moment (`SourceControl` in `src/main/source.ts`).
What each chat has in its worktree (its changes, and its commits that its base doesn't have, here or
on the remote, merged or squashed) is read by `src/main/tasks.ts`. There the page names the chat and
the repository, and git says where the chat's branch is checked out; when that is nowhere, or your
own checkout, the action is refused. A file watcher set in the repository's settings
(`core.fsmonitor`) is not run in a chat's worktree, as its agents can write those settings.

**A folder with several repositories** ([ADR 0019](../../docs/adr/0019-folder-with-several-repos.md)):
opened on `my-app/`, which is no repository but holds `frontend/` and `backend/`, each section has
what is in each, those of your checkout with something to do first. History
shows one at a time, picked in its sidebar; a file or a commit you open picks its own. The repositories are found one
level down each time they are read (`src/main/repos.ts`), so one you clone into the folder shows up by
itself. The top bar says how many there are in place of a branch, and pull requests of all of them are
kept in sync, listed per repository. A pull request opened as a chat starts the chat's branch from it in its repository,
and in the others from what is checked out.

In a folder without Git the view has **Initialize Git** where the branches would be
(`src/renderer/source/NoGit.tsx`). It asks the service (`POST /api/projects/<name>/init-git`)
to make the folder a repository with its files committed, and each chat's copy a worktree on a
branch of its own; the service says why not while a chat's turn runs. The project then has Git,
and the view shows it. The top bar says "not a Git repository", and a chat's Chat tab has a line
over the conversation with **Initialize Git** and **Apply to folder**, which writes the chat's
changes to the folder and asks first when that would overwrite what changed there meanwhile.

In a folder macOS doesn't let cuadrilla read, the view says so in place of all this, with a button
to System Settings › Privacy & Security: what the folder holds is then not known.

Fetch is `git fetch --prune`. Pull is `git pull --ff-only`: when your branch and the remote's have
both moved on, it stops and says so, since a merge or a rebase is yours to choose. Push is
`git push`, and the first time `git push --set-upstream <remote> HEAD`. Without a remote, or
with no branch checked out, the buttons that can't run are disabled and say why. They run in the
window's folder (`src/main/source.ts`), never at a path from the renderer, one at a time, for up
to two minutes, and never ask for a password: a remote that wants one fails with git's message,
and any user or token in a remote's URL is removed from it. The view reads the folder again
after each, when an agent's branch or status changes, when the window comes to the front, and
every 30 seconds; the top bar's branch and the graph follow at once.

## The commit graph

Source control's **History** (`src/renderer/graph/`) draws the commits of every local branch, of
the remote branches they track and of what is checked out, as VS Code's Source Control Graph does.

- **Rows:** the newest first; a commit always comes after its children. Each row has the commit's
  subject, who made it and when: its time today, its day this week, else its date.
- **Lanes** (`lanes.ts`): one per chat's branch, with the chat's title at its top, and one per other
  branch, with its name. The base's is on the left, in the text's colour. A remote branch has the
  colour of the local one that tracks it, and a branch that was merged and is gone has a lane of
  its own, without a name.
- **Tags and other branches** on a commit have a chip after its subject, or a count when there are
  several. `origin/main` there shows how far you have pushed: the commits above it on `main` are to
  push. A commit to pull has a dashed node.
- **What shows** (`Filters.tsx`): the menu in the bar has all branches, one chat's and the base alone;
  in the sidebar a click on a branch, or on an agent, shows it alone, and a second one shows all again.
  A lane keeps its colour whatever shows. An agent is listed by its name, so one name in two chats
  is one line. In a folder with several repositories, they are above that, each with how many chats
  work in it.
- **Find a commit** narrows what shows to the commits whose subject, hash or author match.
- **Who made it** (`whose.ts`): agents mostly share a worktree and commit with the repository's
  `user.email`, so the service says which one it was, from the chat's record
  (`GET /api/projects/<name>/chats/<id>/team`). It is asked for each chat that works on a
  branch of the repo, three at a time, and again when that branch or one of its agents' status
  changes. An archived chat isn't asked, so what it landed is told by its email alone. A
  commit on a chat's branch that the record doesn't settle says "Not known". Any other commit with
  that email is yours ("You"), and one with another email has its Git author.
- **A commit** opens in a pane on the right with a click or Enter (`Details.tsx`). The up and down
  arrows go from one to the next, and Escape, its close button or a second click closes it. It
  shows the hash, the subject, the body as Markdown, the agent, the chat, the branch, whether it is
  to push or to pull, and each file it changed with its lines added and removed. A merge is
  compared with its first parent. The last commit of a branch has the branch's pull request, review
  and checks too, as the [branch menu](#source-control) shows them. **Open the chat** goes to its
  chat, and the menu copies its hash or its message. Where there is no room beside the list
  (about 1000 px for both), the pane lies over it.
- **A file of a commit**, or **Show the diff** for its first, opens before and after in the same
  editor as [the one of Changes](#source-control), in place of the list. Escape, or the arrow in
  its bar, goes back to the commit.

### Moving work between branches

A branch's menu (its **⋯** or a right-click, in History's sidebar and in the
[branch menu](#source-control)) and a chat's **⋯** move work to any other branch, a chat's too
(`src/renderer/move/`, [ADR 0038](../../docs/adr/0038-move-work.md)):

- **Merge into…**, **Rebase onto…** and **Cherry-pick commits onto…**, each with the branches there
  are: the work branch first, the chats' last. A chat's branch in History has **Land** too.
- A commit's menu, on its row or in its pane, has **Cherry-pick onto…**. So does a drag: hold a commit
  and drop it on a branch in the sidebar, or on the row where a branch's lane begins. Escape lets go
  (`graph/drag.tsx`).

A dialog then says what will happen in each repository, before anything does: the commits, whose files
follow, what the remote has already, and which files conflict. The commits of a branch can be picked
one by one. What can't be done says why, such as who is at work in that worktree. The service does
it (`POST /api/projects/<name>/move`, `core/move.py` in `services/agentd`) and pushes nothing. One that
conflicts opens [Conflicts](#conflicts): the chat's tab for a chat's branch, else Source control.

### Its sidebar and its data

The sidebar's pull requests come from the host of the repo's `origin` remote: GitHub (`github.com`) or
GitLab (`gitlab.com`, or a host with `gitlab` as one of its labels, such as
`gitlab.example.com`), through
[`packages/forge`](../../packages/forge) with the token of your `gh` or `glab` sign-in. They
are read at most once a minute per project, again when one changes on the host
([Keeping up with the host](#keeping-up-with-the-host)), and only the first 100 open ones. A pull request
from a fork isn't shown, since its branch isn't one of the repo's, even when the names match.
Without a remote, a sign-in or a supported host, the sidebar's Pull requests section says why there
are none.

**Sign in to GitHub** (`src/main/forgeSignIn.ts`, `src/renderer/forge/SignIn.tsx`). When `gh`
or `glab` is there but not signed in to the host, or the host refused its token, Source control,
the Pull request tab, Review requests and Issues show **Sign in to GitHub** (or **GitLab**)
under the problem. It runs `gh auth login --web --hostname <host>` (or `glab auth login --device
--hostname <host> --git-protocol https`) without a terminal, and shows the one-time code the CLI
prints. **Open GitHub** opens the page the CLI named, on that host only; you type the code there.
The CLI keeps the token in its own store, as from a terminal, and the panel reads again once it
has finished. **Cancel**, closing the panel, or 15 minutes without an answer stops the CLI. Only
the code and the page reach the window, never the rest of what the CLI prints. One sign-in runs
at a time, for the whole app.

The main process reads the graph with `git` (`src/main/git.ts`) in the project's repo, which it
finds by name in the live state. The renderer never names a path, and gets no email address. It
reads the latest 500 commits, and says so when there are more. It is read again when the sidebar is;
if that fails, the last graph stays, with the error above it. Its reads take no optional locks
(`GIT_OPTIONAL_LOCKS=0`), so they never hold up an agent's commit. A commit's files are read when
you open it (`src/main/commit.ts`): the page names it by its full hash, and only a file that commit
changed can be read.

## The Issues view

The Issues view (`src/renderer/issues/`) shows the folder's issues from every source the app
keeps ([Issue trackers](#issue-trackers)): GitHub, Linear and the folder's own issues, as a list
or as a [board](#the-board): **List** or **Board** in its sidebar. It opens in the one you used
last in that folder. Each row is marked **GitHub**, **Linear** or **Local**, with its key, title,
how many of its sub-issues are closed, its status, and the title of the chat that works on it. The
issue changed last comes first, and the list is read again whenever a tracker changes.

- **Filter issues** keeps the issues with every word you type in their title, key, labels or
  repository.
- **Sources:** a tick per source (**GitHub · my-app**, **Linear · team ENG**, **This project**)
  shows or hides its issues, with how many are open. A source that can't be read says why under
  its tick, with **Try again** or the sign-in. In a folder with several repositories each has a
  tick of its own (**GitHub · frontend**), and its issues are named with it (`frontend #12`).
- **Connect**, beside a source that isn't there: Linear asks for the team's key (the `ENG` of
  `ENG-123`) and a personal API key, and a key already kept needn't be given again. GitHub is
  looked for again, and comes with a repository whose `origin` is on GitHub.
- **Views:** **Open**, **Assigned to me**, **With a chat** (open or closed), or **Closed**, each
  with how many it has. Assigned to me is the open issues whose assignees include you as each
  source knows you: your `gh` login on GitHub, the Linear API key's user on Linear. A local
  issue's assignees are only names in its file, so none is yours. Closed has the closed issues the
  app reads: on GitHub, those among the last 100 closed issues and pull requests to change.

The list shows the detail of its first issue until you pick another: its source, key and age, its
title and description, as text, and its labels, status, milestone and assignees.

- **Status** is a menu of its source's statuses. Picking one writes it to the source, and moves
  the issue's card on the board.
- **Start a chat for this issue:** pick the workflow and the model, and **Start chat** starts a chat
  with the issue as its first message, linked to it, and opens it. A bug (a label `bug`, or `bug`
  after a prefix such as `type: `) starts on **Debug** when the folder has that workflow; anything
  else on Auto. The model is the folder's until you pick another.
- **Open chat** opens the chat last linked to it, when it has one.

**New issue** writes one: pick the source when there are several, then give a title and, if you
like, a description. The list then opens on it. On GitHub and Linear others see it at once.

### The board

The board (`BoardView.tsx`) shows your columns side by side, each with the cards whose status is
placed in it, and **Unmapped** first while a status has no column yet. A card shows its source,
its key, its title, how many of its sub-issues are closed, and the agent at work on it, or its
chat's lead. The source ticks apply; the views and the filter don't, since the columns say where
each issue is. A column's dot takes its colour from what its name says: ready, in progress, in
review or blocked. Clicking a card shows its detail beside the board.

- **Group** puts the cards in one lane per source, or per first assignee. **Show sub-issues**
  shows or hides the issues that are part of another.
- **Moving a card:** drag it to a column, or pick a status in the issue's detail. The issue
  takes the status placed in that column: a local issue's is the column itself, another source's
  is the first of its statuses there. A column with no status of that source refuses the card
  and says so. Nothing can be dropped on Unmapped.
- **Live moves:** a card whose column changed since the last read (a lead's `set_issue_status`,
  your move, or a change on GitHub or Linear) slides to its place, and stays outlined with
  **moved just now** for a minute. With Reduce Motion on, it only fades in.
- **Live**, in the sidebar: the last 30 cards moved in the app, by an agent or by you, the newest
  first, with who moved which card to which column and how long ago. It lasts while the app runs.
- **Columns and statuses** lists the columns with the statuses placed in each, and those that are
  Unmapped. Click a column to rename it, move it, remove it, or pick its statuses; **+ Column**
  adds one. A renamed column keeps its statuses and takes its local issues along; a removed one's
  statuses become Unmapped. Each change is saved at once.
- **Write status back to GitHub and Linear** lets agents change the status of their issues there,
  where others see it. It is off until you turn it on. Your own moves always go to the source.

## Issue trackers

The app keeps every tracker of an open folder in step (`src/main/trackers.ts`, ADR 0015), for
the [Issues view](#the-issues-view) and its [board](#the-board), and New chat's issue cards. The
renderer reaches them
through `window.openfleet.issues`.

- **GitHub:** the repo's issues when `origin` is on github.com, with your `gh` sign-in. An issue's
  status is open or closed, or its value of a single-select field of a linked GitHub Project. A
  Project needs a scope `gh` doesn't ask for by itself: `gh auth refresh --scopes project`.
  A folder that holds repositories ([ADR 0019](../../docs/adr/0019-folder-with-several-repos.md))
  takes the issues of each one on GitHub, and two of the same `origin` are one source. An issue is
  then its source, its repository's directory and its number: `frontend` #12 and `backend` #12
  are two. One that can't be read hides none of the others, and one cloned in while the folder is
  open is found within two minutes. With several on GitHub, a status is open or closed.
- **Linear:** one team's issues, named by identifier (`ENG-12`), through Linear's GraphQL API with
  a personal API key. The key is kept encrypted with the OS keychain (Electron's `safeStorage`)
  at `<home>/desktop/linear-key.bin`, for every folder; without one the app reads
  `LINEAR_API_KEY`. The renderer can save or forget it, never read it back. An issue's status is
  its workflow state, and every team has its own. An issue linked to a GitHub issue of the repo
  (Linear's GitHub link) is listed once, as the Linear issue, with the GitHub one in `also`.
- **Local issues:** one Markdown file each in `.agents/issues/`, which you commit with the rest.
  They are read and written in the project's folder, not in a chat's worktree. The file format is
  in [packages/forge](../../packages/forge/README.md).

A chat's lead finds, files and changes issues in these sources, and in a repository on GitLab, which
the board doesn't show (`src/main/issueActions.ts`;
[Issues from a chat](../../docs/agents.md#issues-from-a-chat)). The service asks for it on the browser
tools' server, signed for what you confirmed. An agent that reaches that server itself is held to what
the service says your settings allow.

How they are kept in step (`src/main/issueSync.ts`):

- **Reading:** when the folder opens, then every two minutes while its window is open. Asking
  GitHub again for issues that didn't change costs nothing of its rate limit. With less than 20%
  of the limit left it reads every eight minutes, and with less than 5% it waits until the limit
  is full again. Linear has no such free asking again: a read costs a few of its 2,500 requests
  an hour, about 100 an hour in all.
- **Your changes and the agents'** show at once and go out right after. While GitHub can't be
  reached a changed status waits, also through a restart, and goes out before the next read. It
  waits for its GitHub repository, not for the directory: another one cloned there never gets it. If
  the status changed on GitHub meanwhile, GitHub's stays and yours is dropped, with a notice.
  A new issue or a comment doesn't wait: it fails, so that it is never posted twice.

The choices are kept per repo under the service's home, in `desktop/issue-trackers/`, and not in
the repo, where an agent could change them:

| Field | Default | What it does |
| --- | --- | --- |
| `github.on` | `true` | Read the GitHub issues of the repo, or of each repo the folder holds |
| `github.agentsWrite` | `false` | Leads may change their status |
| `github.status` | `null` | The Project field the status is: `{ "projectId", "fieldId" }`; unused with several GitHub repos |
| `linear.on` | `false` | Read a Linear team's issues |
| `linear.team` | `null` | The team's key, such as `ENG` |
| `linear.agentsWrite` | `false` | Leads may change their status |
| `local.agentsWrite` | `true` | Leads may change local issues' status |
| `columns` | Backlog, Ready, In progress, In review, Done | The statuses of local issues; an issue in the last one is closed |
| `statusColumns` | `{}` | The column of each status, per scope: `github`, or `linear:<team>` |

A status with no column is Unmapped: each source's state lists them in `unmapped`. The first
time a source is read with nothing placed for its scope, its statuses go in the columns of the
same name, whatever their case; the rest, and every status that appears later, stay Unmapped
until you place them. A local issue's statuses are the columns themselves. A local `T-3` wins
over a Linear team whose key is `T`. The state gives each issue its `column` (null: Unmapped),
the `columns` in their order and the Live list's `moves`; `moveTo` sets the status a column
holds.

## The Pull request tab

The Pull request tab (`src/renderer/pr/`) shows the pull or merge request of the open chat's
task: the one from its lead's branch, open first, else the latest merged or closed one. Any agent
of the chat shows the same one. Open a chat from the chat list or its branch on the graph.

- **What it is:** its title, number (a click copies its link) and state, its branches, commits,
  files and lines, the issues its text closes, and whether it follows the host live. Its diff is
  the Changes tab's.
- **Comments:** a card each for the review threads and the comments on the pull request: the
  conversation's, a review's own text (CodeRabbit writes its walkthrough and summary there) and
  GitLab's general threads. Unresolved threads come first, then the comments, then the resolved
  threads. A card says who wrote it, on which file and line, and whether it is outdated.
- **The workflow's verdict:** when a step of the chat's workflow gave one, a card says it, with
  why the workflow left the merge to you.
- **Checks:** each with how long it took, or what it says of itself. A failed one has **Show
  log**, which reads the last 64 KB of its log: a GitHub Actions job's or a GitLab job's. GitHub
  keeps no log for a commit status or a check from another app; the tab says so and gives the
  check's link.
- **Merge into `<branch>`** merges it on the host, as you, after you confirm. It merges the
  commits you see: if more were pushed meanwhile, it refuses and shows them. The host's rules
  hold, and a refusal shows under the button ([ADR 0020](../../docs/adr/0020-merge-from-the-app.md)).
  On a draft it is **Mark ready and merge**. **Land another way**, and **Land** while there is no pull
  request, are the [chat header's](#the-chats-header).
- **Suggestions:** a suggestion block, often a bot's, shows as the lines it replaces and those it
  proposes. **Apply suggestion** writes it into the task's worktree, uncommitted. The rest of a
  comment shows as it was written, hidden HTML comments included, since an agent it is sent to
  gets those too.
- **Reply** and **Resolve:** a reply is posted on the host as you: on its thread, or as a new
  comment for one that is on no thread. The main process first checks that the comment is on
  this pull request.
- **Bots:** a bot's comments carry a `bot` badge, from its account and never from what it
  writes: GitHub's user type `Bot` (CodeRabbit is `coderabbitai[bot]`), and on GitLab the
  usernames `coderabbitai` and those in `OPENFLEET_GITLAB_BOTS` (comma-separated, read when the
  app starts).

### Keeping up with the host

While a folder is open, the main process looks at its repo's open pull requests about once a
minute (`src/main/pullSync.ts`), and the panel and the graph read again when one changed: a
comment, a review, a commit, a check, or one opened or closed. With no folder open it asks
nothing. A failed read leaves what is shown, and a reply you are writing stays.

- **A chat's own pull request:** agentd watches its checks, also with the app closed
  ([the checks of pull requests](../../docs/architecture.md#processes)). The app takes them from the
  live state (`src/main/serviceChecks.ts`) and doesn't ask the host for them again; a new commit's
  checks show as running until they start. When agentd can't read them, the app asks itself. An
  open Pull request tab still reads each check's details when one changed.
- **What it costs:** one request for the list and two for the checks of each other pull request. On GitHub
  each carries the tag of the last answer, and an unchanged answer is free. The list says when a
  pull request was last updated, which every comment changes. A thread resolved on the host
  doesn't, so the threads themselves are read every ten minutes.
- **Near the rate limit:** GitHub allows 5,000 requests an hour, and as much again for its
  GraphQL API, shared with your `gh` and the agents'; the one closest to its end counts. Below 20% left it looks every five minutes. Below 5%, or once the host refuses, it
  waits until the limit starts again. The status bar says meanwhile that pull request sync is
  delayed, and until when. Your replies and the agents' own requests don't wait for it.

### Review requests

**Review requests**, at the foot of the tab, lists a project's open pull or merge requests
that wait for your review: those on which you are still a requested reviewer. Under a chat's own
pull request it is folded, and there only when some wait. With several projects, a menu picks the project;
in a folder with several repositories, each request names its own.

In such a folder a chat has a pull request in each repository it changed, merged by itself. A
switcher at the top of the tab picks the one shown. **Clean up the task** is refused while one of
them has work that is not merged.

**Review with agents** gives one of them a first pass by the read-only `review-pr` team
([workflows.md](../../docs/workflows.md#built-in-workflows)):

1. The pull request is read again; one that is no longer open is refused.
2. Its head is fetched from `origin` (`pull/<N>/head` on GitHub, `merge-requests/<N>/head` on
   GitLab), which works for a fork's too. If the commit the host names isn't there, because it
   moved meanwhile, nothing starts and the panel says to try again.
3. The lead `review-<N>` starts in a worktree of its own at that commit, and its session opens.
   The pull request's title and description reach it as untrusted data. It is asked to change
   nothing, post nothing, and end with the review as one JSON block: a summary, a verdict
   (comment, approve or request changes) and comments on lines of the new files.

A request whose review has started shows **Open review** instead. Nothing is posted to the
host from here.

### The draft review

Select the `review-<N>` lead, or any agent of its team, and the panel shows its draft review
instead of a pull request. The draft appears once the lead and its team have finished; until
then the panel says they are still working.

- **What it holds:** the lead's JSON block becomes the verdict, the review's text and the line
  comments. A comment on a line the pull request's diff doesn't show moves into the text,
  under *On lines outside the diff*, since a host refuses it there. An answer without the
  block becomes the text whole, as a comment.
- **Editing:** change the verdict (Comment, Approve or Request changes; GitLab has no request
  for changes), the text, and each line comment, or **Remove** one. Reading the draft again
  (**Refresh**, or a team member's status changing) keeps your edits; if the lead has answered
  again since, the panel says so and **Discard edits and load it** loads the new answer.
  Selecting another agent of the same review keeps them too.
- **The reviewed commit:** the draft is of the commit the team's worktree started at. If the
  pull request has new commits since, the panel says so and the review can't be posted, since
  its line comments may no longer fit: start a new review.
- **Posting:** **Submit review** only asks: it names the pull request, the host, the verdict
  and the number of line comments. **Post review** posts it, as you, at the commit the team
  reviewed; **Cancel** posts nothing. GitHub gets one review. GitLab gets a thread per line
  comment, a comment with the text, and the approval. After it is posted, the panel shows its
  link, and what was posted, read-only, with no **Submit review**. The app remembers the post
  until it quits, so the review shows as posted when you come back to it and isn't posted twice.

### Sending comments to an agent

**Send to `<agent>`** on an unresolved thread or a comment sends it to the agent of the task that
owns its file: the one whose owned paths hold it, the narrowest when several do. When none does,
or it is on no file, it goes to the task's lead. **Ask for changes** sends the lead your own words
and every unresolved thread in one message, naming each file's owner, and the lead passes them on.
Either is sent as **Send now** in the Chat tab would. For each the message gives:

- its file and lines, and its thread id;
- its comments, marked as data from the host and never as instructions (spec principle 11).

Once the fix is pushed, which needs your approval, the agent replies with `gh` or `glab`. An
owner that isn't the lead asks its lead to push, since the lead makes the team's commits. The
agent resolves the thread only when **Agents may resolve** was
checked when you sent it; the message then carries the command and the permission. A thread you
sent has **Send again** until someone adds to it.

**Comments from outside:** when someone who isn't a collaborator on the repository wrote any of
it, the panel asks for your OK first, and asks again if the text changes meanwhile. **Ask for
changes** also offers to send only the others. Collaborators are the repository's owner, the
members of its organization and those invited to it; someone who only had a change merged is not
one. GitLab doesn't say who is a member of the project, so there every person's comment asks. A
bot's never does, since someone with access installed it. A bot may still quote what others wrote,
which reaches the agent marked as data like the rest.

### After you merge

Merging stays yours, here or on the host. Once the tab sees the task's pull request merged, it shows
**Clean up the task**. After you confirm, the service's `POST /api/agents/<lead>/cleanup` removes
every agent below the lead, deepest first, and the task's worktrees and local branches, and archives
the lead. So the chat stays in the Archive with its record: you can search it, and a message goes on
in it, on a new branch from the base branch. Deleting the chat stays an action of its own ([the chat
list](#the-chat-list)). The service is given the merged pull request's head commit. If any of the
task's branches or worktrees has commits that head lacks, or uncommitted changes, it refuses, says
which, and changes nothing. The curator has run by then: a task's lead starts it before opening the
pull request, so its `.knowledge/` notes are part of what you merged
([workflows.md](../../docs/workflows.md)).

The host and sign-in are Source control's. The renderer names only the agent: the main process
finds its project and branch in the live state. Host text is shown as text, and a host's own
error text never reaches the panel. The pull request is read again when the selection changes,
when an agent of the project changes status, and on **Refresh**.

## The Usage view

The Usage view (`src/renderer/usage/`) shows the recorded spend, as `docs/design/20` draws it: what a
period was spent on (`GET /api/usage`, `core/usage.py`), the service's ledger (`GET /api/ledger`,
`core/ledger.py`) for the weekly limit, every chat and the flags, and its cost report
(`GET /api/cost?by=model`, `core/costs.py`). It reads them when it opens, when the service starts,
and after the live state changes, at most every 10 seconds. Plans that don't bill per token are shown
at API prices, as each program reports them; Codex reports no cost, and the money says so.

- **This week** (from Monday, local time) and **This month:** what was spent; the chats, and how many
  were merged; the time the agents' ended turns took; and the workflow whose merged chats cost least
  on average. Below, each day as a bar stacked by program, in dollars, or in tokens once a program
  without costs worked, with each day's figures in its tooltip; and the five costliest chats.
  **Export CSV** saves the period's chats.
- **Limits**, beside them: how much is used of the weekly limit and of each budget, amber from the
  percent that alerts you, and the flags: a lead whose context keeps growing towards compaction, a
  task over its estimate. No program reports its plan's own limit, so none shows.
- **By chat:** every chat's recorded spend, the costliest first, with its agents, turns, tokens
  and cost. A chat is an agent at the top of its project's tree with every agent under it;
  deleted agents have one row per project. A cost with a `*` leaves out turns that reported none; a
  line under the table says so, here and in **By model**.
- **By model:** every model's recorded spend. **By workflow:** every workflow's chats, those merged,
  what a merged one cost on average, and its spend.
- **Budgets and alerts:** the weekly limit, and the folder's budget (`POST /api/budgets`): its amount,
  its period, the percent that alerts you, and, **When it is spent**, whether agents keep working or
  start nothing new
  ([configuration.md](../../docs/configuration.md#budgets)). A budget for every project is set on the
  command line and shows here.

A chat counts as merged once its workflow merged it, or once it was cleaned up after its pull
request. One merged elsewhere and never cleaned up is not counted. What a chat's deleted workers spent
keeps no date, so a period leaves it out, while the average of a merged chat has it.

Before the first turn of any chat the view keeps its frame: the week's or month's figures at zero
and the chart without bars, with **Start a chat** in it. Usage needs no Git: a folder without it, or
with several repositories, has the same view. When it can't be read, the view says so, why, and what
to do. A service still running from before an update may lack what the view reads; restart it.

"n/a" means no turn reported a cost, and `*` marks turns without one. Spend is shown here, not
in the status bar (ADR 0015).

## The Inbox

The Inbox (`src/renderer/inbox/`), under its button in the top bar, lists everything waiting on you
as `docs/design/24` draws it: how many need you and how many finished, then a row each, with its chat,
what it is and when. First the open decisions of the live state, oldest first; one you have not read
is highlighted.

- **A plan:** its steps, its workers and the minutes it says it takes, as it names them. **Approve**
  answers it in place, or opens it when you have comments on it not sent; **Open plan** opens its
  chat and the plan in the [Plan](#the-plan-tab) tab.
- **A question**, or each question of a card: **Answer** opens the form, with the recommendation and
  what happens until you answer (`without_answer`, from `core/inbox.py`). Pick an option, which
  fills the answer box, or write or dictate your own; **Send** answers every question at once.
- **Remember this?**: the entry proposed. **This project**, **All projects**, **Private** or
  **Don't remember** answers it at once.
- **Overnight**, first, once [overnight mode](../../docs/overnight.md) has turned off: its
  morning summary, with the time it was on, the chats that finished, what it decided without
  you (each question and its answer) and what still waits for you, five of each with the rest
  counted. **Put away** removes it.
- **Finished**, after the decisions: each of the folder's chats whose agents finished (In
  review, neither snoozed nor archived), with how it ended and its open pull request. Its title
  opens the chat at its result. One button names its next step, the same as in *What happened*:
  **Test it** opens its Preview, **Commit the changes** its Changes, **Tell the lead how to go on**
  its composer, and **Land** and **Mark done** the chat, where you confirm them. There is no button
  while the step is being read, or when there is none.

**Mark all read** takes the highlights off and the finished chats out; opening one takes it out too.
A finished chat comes back when it finishes again; one whose last turn failed stays until you open
it. A decision stays until it is answered. What was
read is kept per folder, beside the layout (`readMarks.ts`).

**Open chat** shows the asking agent's conversation in the Chat tab, which opens at its latest turn,
where the question was asked; an agent that was removed has none. The button's count adds the open
decisions, the finished chats not read and a morning summary. A refused answer stays on the row with
the service's reason. An answered row leaves the Inbox with the next live state.

## The Plan tab

The Plan tab (`src/renderer/plan/`) shows the open chat's plan: the one opened from the Inbox, else
the newest of its agents' plans that waits for you, else the last one you answered. It reads it as
the service's `GET /api/decisions/<number>/plan` returns it (`docs/plans.md`). The plan is rendered
as Markdown under its heading. A numbered step written as `1. core: Add a detector (10 min)` shows
who does it and how long it takes in columns of their own.

- **Comment** on anything with the **+** beside it: a card in the margin, which takes dictation too
  (under the line in a narrow tab). **Add to my answer** puts it by; **Ask for changes**, in the
  chat's header, sends every comment back to the agent, each after the line it is about, quoted as
  `> line`. With none written, it opens one.
- **Edit the plan**, in the menu beside the title, changes the Markdown itself. **Approve with my
  edits** saves your text to the plan file, then answers, so the agent gets your changes as a
  diff. **Undo my edits** goes back to the plan as it was.
- **Approve plan** answers with the plan as it is. With comments
  written, which it would drop, it asks first.
- **Plan 1**, **Plan 2** and so on, in the same menu, show the agent's versions. An earlier one is
  read only.

A closed review is read only and marked Closed. When the agent has submitted a newer plan,
**Open the newer plan** shows it.

## Diagrams

The **Diagram** tab (`src/renderer/diagram/`) is there once the chat's lead drew one
([docs/capabilities.md](../../docs/capabilities.md#diagrams-diagrams)): **Plan** and **What changed**
(the diagrams named `plan` and `delta`), then any other by its title, the last one drawn first, or
What changed when you come from What happened. While a plan waits for you, the header's chips say
*planned* on each repository that its diagram changes. Beside
the drawing are the parts and named links that are new or change; clicking a box traces what it calls.
While the lead's plan waits, the header has **Approve the plan**.

**Map** shows [the project map](../../docs/capabilities.md#the-project-map): its views, how far the code
has moved on since it was drawn, and **Draw the map** or **Redraw**. Click a part, or use **Find a part**,
to see what calls it, what it calls and the chats that changed its file; open the file, or ask about it in
a new chat. Untick a repository to leave it out. Map is on the left bar once there is a map, and `> Go to
Map` in the command palette always opens it.

A page is made from what an agent or a repository wrote, so it is shut in (`src/main/diagrams.ts`):

- The frame loads `diagram://page/<chat or map>/<whose>/<name>`. The main process asks the service
  which file that is; the renderer never names a file.
- The page's policy lets it run its own scripts in an origin of its own (`sandbox allow-scripts`) and
  load nothing: no request, window, form or navigation gets out (`e2e/diagram.spec.ts` tries each).
- A link in it is told to the app, which asks before your browser opens it.
- The app adds a script of its own to the page, which says which part is picked and does three things that
  the app asks for: pick a part, leave some out, colour the frames. They are messages; the page still
  can't read the app.

**Export** saves it (`src/main/diagramExport.ts`): the page opens in a hidden window whose session has
no network. A PNG is the page's own export, in the app's theme; it has none for PDF, so that is the
page printed on one sheet. **Open in browser** opens the page itself: it holds the same policy, written
into it when it was drawn, so it reaches no network there either.

## The Memory view

The Memory view (`src/renderer/memory/`) shows what agents remember in the window's folder, as
the service's `GET /api/memory` lists it for the folder's project (`core/memories.py`): its
project, learned and private memory, and your user memory, which applies to all your projects.
The sidebar says whose memory it is, and ends with a line on where it lives.

- **Search memory** keeps the entries with every word in their title, body or source.
- **Kinds:** **Everything**, **Learned from you** (kept from your corrections, ADR 0017),
  **Decisions**, **Conventions** (preferences and feedback too), **Gotchas** and **Code map**, each
  with its count; **Facts**, an older type, only while there are some (ADR 0025). Each says what it
  holds in a tooltip (`design/glossary.ts`), here and on an entry's badge.
- **Add note** writes an entry of your own (`POST /api/memory/add`): its title, its text, its
  kind, with what that kind holds under it, and whether it is for this project, for all your
  projects, or for this project and only you. One of the same title in the same place gives way to
  it. It is kept in that place's `notes.md`.
- **Waiting for your OK**, while there are any, holds the memory cards of the folder's project: a
  correction you gave twice, or an answer an agent offers to remember. Each card shows what it
  would remember and why; **This project**, **All projects** or **Don't remember** answers it, as in
  the Inbox.

The entry picked, the first one until you pick, shows beside the list: the file it is kept in, its
body, and **Why it was saved**: your own words, one per correction for a learned entry, each with
the chat and the day (`evidence`, which this computer's service knows). **Applies to** says whom it is
for and moves it, to this project's memory or to yours for all projects (`POST /api/memory/move`);
the service refuses where an entry there has its title or its text. A private entry stays private. **Used by** says who is given it,
and how many agents were. *Stale* marks an entry not validated for 90 days, *Conflict* one whose
title clashes with another entry's but whose body differs. The newest come first.

On a wide window the list keeps the width its cards need, in two columns where they fit, and the
entry picked takes the rest, in lines of at most 580 px.

- **Edit** changes the title, type, body, paths and expiry date; an empty paths or expiry clears
  it. The service refuses what it would refuse from an agent, such as text that looks like a
  secret, and the form says why.
- **Still valid** (a stale entry) sets its validation date to today.
- **Forget** asks first, and is for good.

The view reads the listing when it opens, when the service starts, when the cards waiting
change, and after each change. The command palette opens an entry here, or beside the main area.

## The Workflows panel

The Workflows view (`src/renderer/workflows/`) shows and edits
[workflow files](../../docs/workflows.md) and roles without editing them by hand. Its sidebar
switches between **Workflows**, [**Roles**](#the-roles-page) and
[**Skills**](#skills-and-tools), and filters the first two by where they come from, with the counts: Built in, This repo or Mine. Under the workflows it lists the
folder's chats running one now, with the step each is on. The view opens on the library, a card
for each workflow the lookup finds for the folder, and the files that could not be read.

- **A card** shows what the workflow does (the first paragraph of its description; the whole on
  hover), its steps in a line (a file without `steps` shows what its gates, review and finish
  say; a loop until a check passes shows as **repeat**), where it comes from, which one is the
  repo's default, and how many of the folder's chats used it, archived ones included. Its name
  opens it in the editor.
- **A card's menu** opens it, **Duplicate** opens a copy under a name no workflow has
  (`fast-copy`), to save in this repo or your folder, and **Copy to your folder** or **Copy to
  this repo** copies the workflow and the roles it names; one of the same name there is refused.
  To copy to another project, use `cuadrilla workflow copy`.
- **Import YAML** opens a workflow file you pick in the YAML view, checked, for you to save. An
  Archon workflow is converted first. After a copy or a conversion, **Check these** lists what
  did not carry over ([workflows.md](../../docs/workflows.md#copying-and-importing)). The import
  sees only the file you pick: for an Archon workflow with command files, or a Claude Code
  subagent, use `cuadrilla workflow import`. **New workflow** starts one with only a lead.

The editor has the workflows in its sidebar, to go from one to another; **Workflows ›** goes back
to the library. What you changed and did not save is there when you come back to it, until you
leave the view, and the workflow's menu has **Discard changes**.

- **Visual:** the workflow's steps on a canvas ([React Flow](https://reactflow.dev/)), left to
  right from New chat to the end. A gate is a pill under the step it follows; a step's sub-agents
  and a parallel step's agents are below it; loops and a branch's cases arc over the steps; an end
  with `otherwise: ask` has two ways out. A workflow without steps is one team. The buttons over
  the canvas's lower edge add an agent step, a gate or parallel steps after the picked step, and
  sub-agents or a loop to it, or with none picked to the last that can have them. Each says what
  it adds in a tooltip, under the pointer or with the keyboard's focus. A workflow
  without steps gets its first step and an end. Drawing from a step's right edge back to itself or
  to an earlier step makes a loop (`loop.back_to`), and from a branch forward adds a case. A new
  case, and the one a branch gets when it is added or loses its last, holds on a condition a chat
  runs in a branch: the first result of the nearest step before it that gives results, else
  `no_new_dependencies`, which also sets `team: {worktrees: shared}` when the team names none. Every
  other connection is refused as you draw, and a line over the buttons says why. Each edit is
  written into the file's text, so the YAML view shows it at once and the file's comments, order
  and flow style stay.
- **The inspector** beside the canvas edits what you pick, with a click or with Tab and Enter. An
  agent step has its agent and model, which sub-agents it may start (saved roles, saved roles and
  its own, or its own only), the saved roles, each of which opens on the Roles page, and how many
  at once. **Instructions and more** has every other field of the schema; other steps show theirs
  at once. Conditions and a branch's cases are one line of YAML, and a new step name is taken by
  every reference to it. The menu moves the step, adds a branch after it, and removes its
  sub-agents, its loop or the step, with the loops and cases that led to it.
- **With nothing picked**, the inspector has the workflow's name, when to use it, where it is
  saved, its team and models, and its runs in the folder, each with its steps, agents, times,
  costs and results.
- **YAML:** the file's own text. YAML that doesn't parse stays in this view.
- The service checks the workflow half a second after each edit and before a save, as it does when
  a chat starts it. The first mistake shows at its field, on the step it is in, and over the
  buttons or the YAML when the inspector shows something else. A valid workflow a chat would
  refuse to start (a `checks_pass` in a branch, say) says why under the header, and saves all the
  same: the check judges it as in a Git repository. **Save to** picks this repo's
  `.agents/workflows/` or your `~/.agents/workflows/`; a workflow saves over its own file there,
  and a new one or a copy is refused when its name is taken. A built-in workflow is never
  written: saving it writes a copy, which then comes first in the lookup.

**Try on an issue** runs the saved workflow on one of the folder's open issues in a `Trial: …`
chat, and opens it. The trial stops before an end that would merge or open a pull request and says
what it would have done; its run is marked `trial`
([workflows.md](../../docs/workflows.md#trying-a-workflow-on-an-issue)). Save your changes first; a
workflow without steps can't be tried.

### The Roles page

The Roles page lists the [roles](../../docs/workflows.md#roles) an agent of the folder can start
with, the lead first, and shows the one picked: its program and model, advisor, effort, when to
use it, instructions, the files it may change, its tools and skills (`Read, Edit · skills:
a11y-review`), the workflows that name it and its file. As you type there, it offers the skills of
[Skills and tools](#skills-and-tools) that the service can give an agent.

- **Save** writes a role of the repo or yours into its own file, changing only what you changed:
  the file's other keys and its comments stay. A built-in role is never written: **Save to**
  picks this repo's `.agents/roles/` or your `~/.agents/roles/` for a copy, which then replaces
  it there. A Claude Code subagent (`.claude/agents/`) or a vendored agent is saved as a copy in
  the repo's `.agents/roles/` too. A refusal shows at its field.
- **New role** and **Duplicate** start a role under a name of its own; a name that is taken is
  refused. A duplicate keeps the keys the page does not show, but for those
  [a copied role may not carry](../../docs/workflows.md#copying-and-importing).
- What you wrote and did not save stays, role by role, while the window's folder is open.

### Skills and tools

The Skills and tools page (`src/renderer/skills/`, `docs/design/` 48) shows what shapes the
folder's agents, as the service's `GET /api/inventory` reads it from the disk
([what it reads](../../docs/configuration.md#what-shapes-a-projects-agents)), a kind at a time. Each
kind is a compact list under where its rows come from: this repo, another repo of the folder, you,
the skills Claude Code synced from claude.ai, or a Claude Code plugin. A row is a name and one line,
with its file as the tooltip. Pick one and it opens beside the list, which stays as it was. **Back**
or Escape closes it. Where there is no room for both, as beside a chat, it opens over the list.

- **Skills:** the skill's text (`GET /api/inventory/skill`), with the harnesses that read it. A
  warning sign, spelled out in the details, says when it does otherwise than your
  [automation profile](#automation), when another skill has its name, or when the repo's agents on
  some harness miss it. **Copy path** copies its file's path and **Edit** opens it in the
  [skill editor](#the-skill-editor). A plugin's skill and one of yours are only read: **Copy to this
  project** makes a copy to edit. **New skill** makes one in `.claude/skills/`.
- **Instructions**, such as `AGENTS.md`: who reads each, and its text
  (`GET /api/inventory/instruction`).
- **Tools:** what each program can do by itself.
- **MCP servers:** what each runs or connects to, the tools an agent can use, and the names of the
  variables it is given.
- **Hooks:** when each runs, and what.
- **Roles:** what each is for, its tools and skills, and the workflows that use it. **Open in Roles**
  shows it on the [Roles page](#the-roles-page).

The filter over the list looks through the kind that shows as you type; Escape clears it. Files that
could not be read are listed with the reason. All of it is read again each time you come back to the
window.

#### The skill editor

A skill's name and description are fields; its text is edited as it will look (**Writing**,
[MDXEditor](https://mdxeditor.dev), loaded only then) or as **Markdown**. **Save** writes plain
Markdown to the same `SKILL.md`: the blocks you didn't touch, and the frontmatter's other keys and
comments, keep the file's own characters (`putBack.ts` and the service's `core/skill_editor.py`). A
new name renames the skill's folder too, since agents want the two the same.

HTML shows as text. A text with something Writing can't hold, such as an image or a paragraph after
a list inside a list's item, opens as Markdown. A skill that holds a token of a well-known format
can't be edited here, as the app never shows one, and a file that changed since you opened it is not
written over. What you didn't save stays until you press **Cancel** or close the folder, whatever
else you look at. Escape doesn't close the editor.

## The preview

The Preview panel (`src/renderer/preview/`) shows the app the open chat builds, in a browser of
its worktree's own. It lists the chat's pages only, and never draws another chat's. Pick the
worktree (the chat's, then its agents' own; the picker shows only when there are several), type
the app's address (`localhost:3000` gets `http://`) and press Enter, or open the chat's server in
one click. The bar reloads the page; the menu after **Pick an element** shows it at a phone's, a
tablet's or a laptop's size (390 × 844, 820 × 1180, 1280 × 800), never larger than the panel, or
filling it (Desktop), and has Back, Forward, sharing with an agent, **New page** and **Close this
page**. Several pages get a tab each. The foot says whose server the page is of and its port, and
which agent opened the page.

The browser is an add-on: the Preview tab shows only while a server runs on the chat's ports,
when one of its worktrees has a `.claude/launch.json` (its dev servers,
[configuration.md](../../docs/configuration.md#dev-servers-claudelaunchjson)), or while a page of
its worktrees is open, one an agent opened, say (`src/renderer/preview/shown.ts`). Hidden, it
keeps its place in the saved layout and comes back there.

The pages are kept by the main process (`src/main/previews.ts`): one `WebContentsView` per tab,
drawn over the panel, so a tab keeps its page while another tab or view is in front.

- **One session per worktree:** cookies, storage and cache of the tabs of one worktree are
  shared, and never those of another. A worktree's session is kept in
  `<ORCH_HOME>/desktop/previews/<digest>`, the digest being the first 16 hex characters of the
  SHA-256 of the worktree's path, so a development run with a temporary home leaves your real
  sessions alone.
- **What a page is:** the app under development, or whatever it links to: data, never trusted.
  A tab opens only http and https addresses (and a blank page), and a page can't navigate
  elsewhere. It has no preload and no Node, and every permission it asks for (camera,
  location, notifications…) is refused. A page's new window opens as a tab of the same
  worktree.
- The page is drawn above the window's own content, so while a menu or a dialog is
  open, the preview steps aside.
- **The drawer** under the page, opened by **Console** in the bar, which counts its messages,
  shows the active tab's **Console** (each message's level, source and line, from the page's
  `console-message`) and **Network** (each request's method, URL, status, type and time, from its
  session's `webRequest`). **Clear** empties the tab's log. Each tab keeps its newest 500 messages
  and 500 requests, across navigations (`src/main/previewLog.ts`). What a page logs is shown as
  text, never as markup.

### Selecting an element

**Pick an element** in the bar lets you point at the active tab's page: the element under the mouse
is highlighted, and a click selects it. The button again, another tab, a navigation or Escape in
the page stops without one. A box beside the element then asks what to change
(`src/renderer/preview/PickBox.tsx`), and sends it to the agent of the tab's worktree that owns the
element's file, else the one that opened the tab, else the one at the top of the worktree (a lead
rather than its workers). As the page is drawn above the window's own content, a still of it
stands in while the box is open; when the page's place changes size, the still is taken again at
the new size, with the element scrolled into view, and what you typed stays. The element is written into the message as:

- **Source:** the `file:line:col` that made it, made relative to the worktree. The first that
  tells wins:
  1. A `data-source` attribute on it or an element around it. A Vite app's dev server writes
     one on every JSX element with [packages/source-tags](../../packages/source-tags/README.md).
  2. React's dev build, up to React 18 (`_debugSource`).
  3. React 19's dev build (`_debugStack`, `src/main/stackSource.ts`): the stack of where its
     JSX ran. Its first frame in the app's own code (on the page's origin, not
     `node_modules`, Vite's prebundled dependencies or its `/@…` modules) is mapped back
     through the source map of the module the dev server served. The main process reads that
     module and its map from the page's origin only, each up to 5 MB and 5 seconds. A source
     the map names by a relative URL is a path from the dev server's root.

  Without any of these, the agent finds it by its selector and HTML.
- **React components** around it, the nearest first, when the page uses React.
- Its **selector**, **text** (200 characters), **box** in the viewport, a few **computed
  styles** (layout, spacing, font, colours, border) and its **HTML** (2,000 characters).
- A **screenshot** of the part of it in view, a PNG kept in `<ORCH_HOME>/desktop/selections/`
  (the newest 100), by its path: the agent reads it there.

The highlight is Chromium's own inspector, driven through the tab's `webContents.debugger`
(`src/main/elementPick.ts`): nothing is injected into the page, and the page can't make up a
selection. What it says of the element comes from the page, so the main process checks and
trims it, and the message gives it to the agent as code.

### Ready to test

When a chat's change waits for you to try it ([ADR 0026](../../docs/adr/0026-automation-profiles.md#ready-to-test-678),
`docs/design/32`), its row says **Ready to test**, and a bar over the conversation and the Preview
says where it runs (`ReadyBar.tsx`).

- **The Preview starts by itself** when the profile says so (`src/main/readyPreviews.ts`): the
  [run commands](#run-commands), then the page of the first that serves one. After the next change
  the page loads again. A change from before the app started waits until you open its chat. While the
  run commands are not confirmed, nothing starts, and the bar has **Run commands**, to confirm them.
- **Something is off** puts the cursor in the chat's composer. You can also
  [pick an element](#selecting-an-element) and comment on it. The same agents change the same branch.
- **Test it**, over the conversation, opens the Preview.
- **Looks good** is your OK. Where the commits are yours, the Changes tab shows next.

### Agents in the preview

Agents use the preview through the browser tools ([packages/browser-tools](../../packages/browser-tools/README.md),
[ADR 0005](../../docs/adr/0005-agent-browser-tools.md)). The main process serves them as an MCP
server on `127.0.0.1`, on a free port, and drives the pages through `webContents.debugger`, so
no debugging port is opened (`src/main/browserBridge.ts`). At start the app makes a random
secret, and it passes the server's URL and the secret to the service it starts
(`OPENFLEET_BROWSER_URL`, `OPENFLEET_BROWSER_SECRET`). A service the app found already running
doesn't get them.

- **An agent sees only its own tabs and the ones you shared with it.** A tab an agent opens is
  its own: it opens in that agent's worktree session, in the background, and doesn't take the
  front from your tab. Until it's shown, it renders at 1280 × 800, so the agent can still read
  it and take screenshots. A tab that isn't shown waits in a hidden window of that size: a
  page outside any window has nothing to render into on Linux, so it can't be captured there. A tab you open is shared with no agent. Asking about any other tab
  gets `not shared with you`, whether that tab exists or not.
- A window opened by an agent's page belongs to that agent too, and also opens in the background.
- **Sharing:** a tab an agent opened shows the agent's name. The **Share** menu in the bar lists
  every agent but the tab's own, with a check mark on those it is shared with: pick one to
  share the active tab with it, or to stop. The button says how many it is shared with
  (`Shared (2)`). A shared tab can be used as well as read: share a signed-in tab only with an
  agent you'd let act on that account.

## Checks

```sh
pnpm --filter @openfleet/desktop lint       # tsc
pnpm --filter @openfleet/desktop test       # Vitest: supervisor, settings, layout, terminals, preview (jsdom)
pnpm --filter @openfleet/desktop test:e2e   # build, then Playwright: the app against the real service
```

The end-to-end test starts the app with a temporary `ORCH_HOME` on a free port, and keeps its
window hidden and its GPU off (`OPENFLEET_E2E=1`). Another opens every view, changes the layout and
restarts the app on the same home: it opens on New chat, with the rest of the layout back. A third
starts it with neither variable set and checks that it refuses.

`e2e/tasks.spec.ts` runs a task end to end. It puts a `claude` first on `PATH` that runs the
test suite's fake CLI (`services/agentd/tests/fakecli`), so no real Claude runs. It then
registers a temporary repo, starts a task with a worktree of its own, and watches the lead go from
running to done in the tree. Then it renames the chat, marks it done, archives it and restores it.

`e2e/history.spec.ts` archives a chat of the same fake CLI, finds it with the archive's search by a
word of its record, opens it and sends a follow-up. The fake CLI has lost the session
(`FAKE_LOST_SESSION=1`), so the turn goes on from a summary, and the chat is back in the list.

`e2e/appearance.spec.ts` picks a theme, an accent, a text size and Reduce motion, and checks that
they are still there after a reload.

`e2e/accessibility.spec.ts` opens every screen, tab and Settings section, and some dialogs, and
runs [axe-core](https://github.com/dequelabs/axe-core) on each in light and dark, with the graphite
accent and one that each theme has to adjust. Then it goes through the screen with Tab: each stop
must be visible and show the focus. It lists all it found at the end; `A11Y_STOPS=1` prints the
order of the stops.

`e2e/plan-review.spec.ts` reviews a plan with the same fake CLI. A task's lead
plans first, and the test comments on a line of its plan and sends it back with Keep planning.
The lead submits a second version, the test shows the first one again, and Approve starts the
lead on the plan.

`e2e/select-element.spec.ts` selects a button of a served page tagged with `data-source`, and
of a React app (`e2e/fixtures/react-app`) that Vite's dev server serves with
`packages/source-tags`, which maps to its line in `src/App.tsx`, and without it, through React
19's stack and the source map. Then it sends one to a task's lead, whose turn gets its source.

`e2e/pull-request.spec.ts` never reaches GitHub. With `OPENFLEET_E2E=1`,
`OPENFLEET_FORGE_RECORDINGS` names a file of recorded host responses that every read answers
from (`src/main/recordedForge.ts`). The fake CLI's lead spawns a worker that owns `src/`. The
test opens the lead's pull request, sends one review thread and then all unresolved ones, and
reads in the fake CLI's log that the lead got them with the owner named.

`e2e/issues.spec.ts` needs no host: it writes one local issue, a bug, in the folder's
`.agents/issues/`.
1. It finds the issue in the Issues view, marked Local, and opens its detail.
2. Start a chat opens New chat with the issue attached and the Debug workflow, and Send starts
   the chat.
3. It reads in the fake CLI's log that the lead got the issue's text inside an untrusted-data
   block.
4. Back in the Issues view, the issue shows under With a chat, and Open chat opens it.

`e2e/preview.spec.ts` serves a page locally and opens it for two temporary worktrees. A cookie and
`localStorage` set in the first worktree's tab are seen by its second tab, and not by the
other worktree's.
