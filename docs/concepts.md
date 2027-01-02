# Core concepts

- [Orchestrator](#orchestrator)
- [Project lead](#project-lead)
- [Your codebase's agent](#your-codebases-agent)
- [Folders without Git](#folders-without-git)
- [Folders with several repositories](#folders-with-several-repositories)
- [Agents and roles](#agents-and-roles)
- [Worktrees and branches](#worktrees-and-branches)
- [Turns](#turns)
- [Results and notifications](#results-and-notifications)
- [Decisions and the task board](#decisions-and-the-task-board)
- [Glossary](#glossary)

```
you ── orchestrator (Maestro)
        └─ project ── project lead (in the project's main checkout)
                        ├─ worker    (own git worktree, branch orch/<agent-id>)
                        ├─ reviewer  (reads the worker's worktree after it finishes)
                        └─ ...
```

## Orchestrator

The top-level agent, displayed as *Maestro*, agent id `orchestrator`. It belongs to no
project and works through the `orch` MCP tools: it registers projects, briefs project leads
and answers status questions. In the dashboard it is a headless agent like any other;
`cuadrilla chat` is a separate interactive Claude Code session with the same tools and the same
state.

## Project lead

One long-lived agent per project (role `lead`), created by the first message to it
(`cuadrilla ask`, the dashboard's lead conversation, or the orchestrator's `ask_project_lead`). It
works in the project's main checkout, knows the codebase, splits work into tasks and starts
its own agents. A lead is confined to its own project.

A chat of the desktop app is a task with a lead of its own ([ADR 0013](adr/0013-folder-window-chat-task.md)),
apart from the project lead. It starts without a worktree: the lead answers a question from the
main checkout. When you ask for a change, the first worker it starts creates the task's worktree
([workflows.md](workflows.md#worktrees)).

## Your codebase's agent

A chat is any request about the project, not only a coding task
([ADR 0035](adr/0035-codebase-agent.md)). You ask in the same message bar, and the chat's lead does the
least that the request needs:

| You ask for | What happens |
|---|---|
| an answer: "where are prices rounded?" | the lead reads the code, Git and what it knows of the project, and answers |
| a [quick action](usage.md#quick-actions): "open a PR from develop into main" | cuadrilla runs it on your checkouts, after a card you confirm or as your profile allows |
| a change to files: "round prices up" | the lead starts workers, in the chat's own worktree |

Only the last makes a worktree and runs a [workflow](workflows.md), unless you started the chat with one.

**What it knows** is the whole folder, however many repositories it holds: their code and Git history, the
project's [memory](usage.md#memory), and the map.

**The map** is one diagram of every repository's parts and how they connect, kept in the folder's
`.knowledge/map/`. A chat's lead draws it when you press **Draw the map**, and again once a chat has
landed; cuadrilla checks that each part's file exists. It remembers the commits it was drawn at, so it
says when the code has moved on. You read it in the **Map** view, and every chat's lead reads it before it
answers or plans. The links are what a lead understood from the code, so they can be wrong. Drawing needs
the [Diagrams](capabilities.md#diagrams-diagrams) capability, which is off by default; a map that is there
is read without it. More: [the project map](capabilities.md#the-project-map).

## Folders without Git

A folder that is in no Git repository works too ([ADR 0015](adr/0015-reviewed-design.md)); there
are no branches, worktrees or pull requests there. Git must still be installed: the snapshots
below are kept with it, out of sight.

- **A copy per chat.** The first turn of a chat copies the folder to
  `~/.orchestrator/worktrees/<project>/<agent-id>/`, sharing the files' blocks where the disk can
  (APFS, Btrfs, XFS), and the chat's agents work there, never in the folder. Left out are what the
  folder's `.gitignore` files ignore, `node_modules`, virtual environments and caches (a
  `.gitignore` can bring one back with `!node_modules/`), files over 100 MB, the largest files of
  a folder over 2 GB, links that lead out of the folder, and the `.git` of repositories inside it. The chat says what was left out;
  `.env` files come [as they do in a worktree](configuration.md#env-files-in-worktrees), apart from the copy;
  agents can read it in the folder. A folder with more than 100,000 files is refused.
- **Snapshots.** One is taken as a turn begins, after each edit or command, and as the turn ends,
  whenever something changed. The chat's changes are counted from the folder as it was copied, and
  any changed file can be put back as it was then, or as any snapshot has it. An undo is itself
  kept as a snapshot. A turn spends at most a minute on them in a very large folder; after that
  the next one is taken as it ends.
- **Apply.** Only what the chat changed is written to the folder. When you changed one of those
  files meanwhile, nothing is written until you confirm. What was applied no longer counts as a
  change of the chat. Files over 100 MB that agents made are named and left for you to copy.
  As with a worktree, what ignore rules exclude is no change: such a file that an agent made is
  not applied, and goes with the copy when the chat is deleted.
- **Sub-agents** share the chat's copy; in a workflow with separate worktrees each gets a copy of
  the chat's copy, and the lead brings what it keeps into its own.
- **Initialize Git** makes the folder a repository. Its history starts with the folder as each
  chat found it and ends with the folder as it is, and each copy becomes a worktree on a branch of
  its own, with its changes uncommitted, so a merge keeps both your changes and the chat's. `.env`
  files are not committed: they, and what copies leave out by name, are ignored through the
  repository's own `.git/info/exclude`, which you can edit. A folder that holds Git repositories, at any depth, is refused.

The project lead (`cuadrilla ask`), and an agent you start yourself without a worktree, work in the
folder itself, as they do in a repository's main checkout: there nothing is copied or kept.

## Folders with several repositories

A folder that is in no repository but holds some one level down (`my-app/frontend`,
`my-app/backend`) is a project of those repositories
([ADR 0019](adr/0019-folder-with-several-repos.md)). They are found whenever the project is read,
so one you clone into it later is there too. A folder the system doesn't let cuadrilla read (on
macOS, one not allowed under Files and Folders in System Settings › Privacy & Security) is said to
be unreadable, not to have no Git.

One chat can change any of them ([ADR 0024](adr/0024-chats-across-repositories.md)). Its first turn
makes a workspace with the folder's shape: a worktree of each repository, all on a branch of the same
name ([after the chat's title](#names-of-branches)), and a copy of the folder's other files, as in a folder without Git. Each
branch starts from what is checked out in that repository. The lead commits in each repository the
task changed; those it left alone are not part of the chat. Each is merged by itself, and the chat is
cleaned up once all of them are. A chat from before cuadrilla did this keeps its plain copy.

## Agents and roles

Every agent has a role, a Markdown prompt with a few settings:

| role | works in | purpose |
|---|---|---|
| `orchestrator` | its own workspace | top-level coordination (lead role) |
| `lead` | main checkout | owns one project, runs its agents (lead role) |
| `planner` | main checkout, read-only | turns a goal into a plan and task breakdown |
| `worker` | own worktree | implements one task and commits it |
| `reviewer` | main checkout or a shared worktree, read-only | reviews changes, reports findings |
| `tester` | own or shared worktree | writes and runs tests for a change |
| `explorer` | main checkout, read-only | finds things in the codebase and answers questions (Haiku) |
| `test-runner` | main checkout or a shared worktree, read-only | runs tests and reports the outcome (Haiku) |
| `curator` | own or shared worktree | keeps the knowledge base in `.knowledge/` (Sonnet) |

Roles with `lead: true` get the `orch` MCP tools and can start agents. `cuadrilla roles` lists the
roles available; custom roles are Markdown files, described in
[configuration.md](configuration.md#roles).

An agent's system prompt is its role prompt plus two sections that cuadrilla adds, even when
the role file is your own: `Attribution` and `Context`. The `Context` section gives the agent's
id, project, working directory and branch. By default the `Attribution` section tells
the agent to add no attribution lines to commits and pull requests: you are the only author.
With `cuadrilla config attribution on`
([configuration.md](configuration.md#attribution-attribution)) it tells the agent how to end
each pull request description it writes: with
`🤖 Generated with [cuadrilla](https://github.com/KernelMcgregor/cuadrilla) + [Claude Code](https://claude.com/claude-code)`,
`+ [Codex](https://github.com/openai/codex)` for a Codex agent, or `+ [OpenCode](https://opencode.ai)`
for an OpenCode agent. It also tells the agent to add
` via cuadrilla` after the name in a commit's `Co-Authored-By` trailer and to keep the email, for
example `Co-Authored-By: <model> via cuadrilla <noreply@anthropic.com>` from Claude Code. A Codex
or OpenCode agent changes only a trailer it adds, and no agent invents a trailer or its email.
cuadrilla has no GitHub App bot yet, so agents add no bot trailer; once it has one,
`cuadrilla config bot-coauthor on` (off by default) adds a trailer that credits it to every
commit message ([configuration.md](configuration.md#bot-co-author-bot_coauthor)). These rules override the
attribution guidance of the agent's CLI, except where an organization's managed settings
prescribe the attribution lines: then the agent uses exactly those lines, without the cuadrilla
line, ` via cuadrilla` or the bot's trailer. That exception holds with the setting off too. The
interactive `cuadrilla chat` session gets the Claude Code rules too.

### Commit messages

An agent that commits is told to write a subject of at most 72 characters in the imperative, a blank
line, and a body that says why, with the co-author lines at the end
([ADR 0030](adr/0030-commit-subject-and-body.md)). Its role prompt or its Workflow section says so,
whatever program it runs on. On Claude Code a hook also reads the subject from the agent's
`git commit` command: when it is longer, the commit goes ahead and the agent is told to reword it.

## Worktrees and branches

An agent whose role works in a worktree gets a folder of its own in
`~/.orchestrator/worktrees/<project>/`, on a new branch `orch/<folder>`, started from the project's [work branch](automation.md#where-chats-start-and-land)
(or from another ref or agent's branch with `--base`). Agent ids are the given name (or role) plus four hex
characters, e.g. `fix-login-3f2a`. An agent can also work in another agent's worktree
(`--share`, for review, test or fix), or in the main checkout (`--no-worktree`).

### Names of branches

- **A chat's branch** is named after its [title](configuration.md#chat-titles): up to five words
  of it, without small ones such as "from" and "the". *Show odds from every source* is
  `orch/show-odds-every-source`.
- **An agent of the chat with a branch of its own** adds its name:
  `orch/show-odds-every-source--home-strip`. The mark is `--` and not `/`, because Git can't hold
  a branch inside the name of another one.
- **An agent outside a chat**, such as one you start with `cuadrilla spawn`, has its id:
  `orch/fix-login-3f2a`.
- A name gets `-2`, `-3` only when it is taken: by another agent, by a branch in the repository or
  on its remote as last fetched, or by a folder left behind.
- The worktree's folder has the same name without `orch/`, and so does the branch in the app,
  which shows the full name when you hover it.

A branch keeps its name when you rename the chat, and branches from before there were such names
keep theirs. In a folder that holds several repositories a chat's branches are made before its title
has been summed up, from your first line; they are renamed once, when the title comes, if nothing
was changed on them by then. Their folder keeps the first name.

The worktrees of a chat that is archived, or done for 30 days, are removed once their work is
merged or pushed; the branches stay, and a message to the chat checks them out again
([configuration.md](configuration.md#chats-done-by-themselves-done_after_days)).

Agents do not merge; merging into the base branch is left to you.

## Turns

A message to an agent starts a turn: one headless CLI invocation (`claude -p`, `codex exec`)
that continues the agent's session (`claude --resume`, `codex exec resume`), so the agent
keeps its conversation. An agent runs one turn at a time; further messages queue in order and
can be edited or withdrawn until they start. Each turn has a run id (`run 12` in command
output, `#12` in `cuadrilla status`), which commands such as `cuadrilla withdraw` take. Details:
[agents.md](agents.md#turns-and-the-queue).

## Results and notifications

Leads and the orchestrator do not wait for their agents: they hand out work and end their
turn. When an agent and all of its sub-agents are idle, its parent receives an automatic
`[orch notification]` turn with the agents' answers. A lead's answer therefore reaches the
orchestrator only once the lead and all its agents are done.

Agents started through the MCP tools answer in their role's compact JSON schema (worker,
planner, reviewer, tester) or in prose (leads); agents started from the command line or the
dashboard answer in prose. Tasks can depend on each other (`--after`) and embed another
agent's final answer (`{{result:<agent-id>}}`). Details:
[agents.md](agents.md#dependencies-and-results) and
[agents.md](agents.md#notifications).

## Decisions and the task board

What needs your decision is recorded as a decision instead of being buried in a
conversation; the agent carries on with what does not depend on it. Each project also has a
persistent task board of ideas and tasks that you and the agents keep up to date. See
[agents.md](agents.md#decisions), [agents.md](agents.md#task-board) and
[board.md](board.md).

## Glossary

The desktop app's own words, as its tooltips explain them. The list is the app's
(`apps/desktop/src/renderer/design/glossary.ts`), and a test keeps the two the same.

| word | what it means |
|---|---|
| **Lead** | The agent you talk to. It plans the task, gives parts of it to workers and checks the result. |
| **Worker** | An agent the lead starts to do one part of the task. |
| **Worktree** | A separate copy of the repository's files, in a folder of its own. Agents edit there, so your own files stay as they are until you land the work. |
| **Branch** | A line of commits with a name, in Git. A chat's work stays on a branch of its own until it is merged. |
| **Review** | The agents are finished and it is your turn: look at the changes, test them, then land the work or ask for more. |
| **Apply to folder** | Writes the chat's changes from the agents' copy into your own folder. |
| **Profile** | How much agents do without asking you: when they stop for your OK, and what must pass before they are done. |
| **Learned from you** | A rule kept from your corrections, so that you don't have to say it again. |
| **Decision** | A choice already made, so that agents keep to it instead of choosing again. |
| **Convention** | How things are done here, such as names, style and tools, so that new work matches the rest. |
| **Gotcha** | Something that easily goes wrong, and how to avoid it. |
| **Code map** | Where something is in the code, so that agents find it without a search. |
| **Fact** | Something true and worth knowing that is none of the other kinds of memory. |

How a chat uses them, from its first message to landed work:
[usage.md](usage.md#the-desktop-app).
