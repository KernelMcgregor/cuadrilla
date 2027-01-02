# Roadmap

Where cuadrilla is heading. This is a direction, not a schedule: there are no dates, and an
item can change or be dropped. Each item says what it would mean for you, what it builds on
today, and the questions that are still open. Ideas and comments are welcome in the
repository's issues ([CONTRIBUTING.md](CONTRIBUTING.md)).

| theme | near term | next | later |
|---|---|---|---|
| reach | [authentication](#dashboard-authentication-and-safe-exposure), [remote control](#remote-control) | [phone](#phone-friendly-dashboard-and-push-notifications) | |
| isolation | | [devcontainers](#devcontainers), [permissions](#permission-profiles-and-approvals) | |
| integrations | [connections](#connections-to-the-services-around-the-code) | [harnesses](#more-harness-integrations), [ACP](#acp-as-a-generic-provider), [GitHub](#github-automations), [trackers](#issue-tracker-links-for-the-board) | |
| workflow | [code view](#worktree-code-view) | [merging](#merge-assistance), [playbooks](#reusable-playbooks), [schedules](#scheduled-and-event-triggered-turns) | |
| operations | | [releases](#safe-upgrades-and-releases), [observability](#observability), [costs](#budgets-and-cost-reports), [backup](#state-backup-export-and-move), [refactoring](#the-rest-of-the-internal-refactoring) | |
| platforms | [Linux](#linux-tested-end-to-end) | | [Windows](#windows-support) |
| team | | | [team projects](#team-level-project-management) |

The direction is **your codebase's agent**: one that knows every repository in your folder, shows it
as diagrams, and does what you ask in a sentence, coding or not
([ADR 0035](docs/adr/0035-codebase-agent.md)). Its first version is built:
[quick actions](docs/usage.md#quick-actions), [Git in any
direction](docs/usage.md#moving-work-between-branches), and [diagrams with the project
map](docs/capabilities.md#diagrams-diagrams).

It is going **beyond the code**: whatever would change how your project is built, run or used is
something to ask for, whether that is a bug, an issue to file or a setting in a service
([ADR 0043](docs/adr/0043-beyond-the-code.md)). That is being built now, for 0.5.0
([build plan](docs/build-plan.md#m14-beyond-the-code)). Later comes work that starts without you asking,
on a [schedule or an event](#scheduled-and-event-triggered-turns).

The near term connects your project's services, makes the dashboard reachable safely, and makes the
agents' work visible. The next
phase isolates agents, connects them to more tools, and makes long-running use dependable. The
later phase is for what needs shared state or a new platform layer.

## Near term

### Reach

#### Dashboard authentication and safe exposure

**What it means.** The dashboard could be opened from somewhere other than this machine
without letting everyone who can reach it control your agents: a login or token, plus
guidance for TLS. Remote control depends on it.

**Today.** The dashboard has no login. It accepts only loopback `Host` headers (a guard
against DNS rebinding), and writes only from its own origin with a JSON body.
`cuadrilla web --host` with a non-loopback address accepts any `Host` and prints a warning
instead of protecting anything ([dashboard](docs/usage.md#dashboard)).

**Open questions.** A login of cuadrilla's own, a token, or a tunnel or VPN in front of an
unchanged dashboard? Built-in TLS, or guidance for a reverse proxy? One user, or several
(see [team projects](#team-level-project-management))?

#### Remote control

**What it means.** You could follow your agents, answer their decisions and send messages
from another device. The working assumption is the dashboard itself, reached safely from
elsewhere.

**Today.** The [dashboard](docs/usage.md#dashboard) does all of this in a local browser, and
[decisions](docs/agents.md) and
[notifications](docs/desktop.md#notifications-with-click-through) tell you when an agent
needs you.

**Open questions.** Does "remote" mean another device reaching this dashboard, a chat channel
(messages and decisions in a messenger), or controlling agents that run on another machine?
Which actions are allowed remotely: everything, or only reading and answering decisions?

### Workflow

#### Worktree code view

**What it means.** You could look at the code an agent wrote, and change it, without opening a
terminal: the files of its worktree and the diff against the base branch, next to its
conversation.

**Today.** Reading and commenting are done. The desktop app's
[Changes tab](apps/desktop/README.md#the-changes-tab) shows what a chat changed, by folder, agent or
commit. A comment on a line goes to the file's agent, and you can revert a file or commit the parts you
choose. In the dashboard, **Code** in the agent view of an agent with its own
[git worktree](docs/concepts.md#worktrees-and-branches) shows its changes and files, to read only
([usage.md](docs/usage.md#dashboard)). `cuadrilla status` shows only the commits and the
uncommitted files.

**What remains.** Editing a file there, and the code view on the command line. Serving file
contents widens what the dashboard exposes (it already refuses other hosts and other sites), which
ties this item to authentication.

**Open questions.** Whether an agent that shares another agent's worktree, and a lead in the
main checkout, should get the dashboard's code view too.

### Integrations

#### Connections to the services around the code

**What it means.** You connect a service your project uses, such as its sign-in or its hosting, and ask for
a change there as you do for one in the code. Each change shows what it is now and what it becomes, and
production always asks you.

**Today.** You can add an [MCP server](docs/mcp.md#what-works-today) on the command line, for Claude Code's
agents only. Servers that need a sign-in don't work yet, and no change asks you with a card of its own. What is
decided: [ADR 0043](docs/adr/0043-beyond-the-code.md).

**Open questions.** Whether a headless turn finds a sign-in that was made outside it, and how a change is held in
programs other than Claude Code.

### Platforms

#### Linux tested end to end

**What it means.** Linux would be as dependable as macOS, including its desktop features.

**Today.** Linux is supported, but the sleep inhibitor, the cleanup of a stopped turn's
processes, the launcher and `notify-send` notifications have not been tested on a real
machine ([limitations](docs/architecture.md#platform-support-and-limitations)).

**Open questions.** Which distributions and desktops to cover.

## Next

### Reach

#### Phone-friendly dashboard and push notifications

**What it means.** On a phone, you could answer a decision or see that an agent has
finished, from a notification, without a computer at hand. This continues remote control.

**Today.** The dashboard can be installed as an app
([installable page](docs/desktop.md#installable-page)), and an open page shows notifications
with a click that opens the agent or the decision. Its stylesheet has a layout for narrow
windows, but no phone has been a target so far. Notifications come only from an open page or
from a helper on this machine.

**Open questions.** Push to a phone with no page open needs a push service. Browsers allow
installing and notifications only on a secure origin, so this needs authentication and TLS
first.

### Isolation

#### Devcontainers

**What it means.** A project's agents could run inside that project's container, with its
toolchain and a boundary between them and the rest of the machine. cuadrilla's service could
run in a Docker container too.

**Today.** Every turn is a detached runner process on the host that runs the
provider's CLI in the agent's worktree. That CLI's permission settings or sandbox are the only
boundary ([architecture](docs/architecture.md#how-it-works-at-run-time)). The
[background service](docs/desktop.md#background-service) is a launchd agent or a systemd
user unit.

**Open questions.** One container per project or per agent, and how worktrees and the state
directory are mounted. How the provider CLIs log in inside a container. A dashboard in a
container must listen beyond loopback, so it needs authentication first. Which host
features stay, such as notifications and keeping the machine awake.

#### Permission profiles and approvals

**What it means.** Per role, you could set what agents may do (push, network access, deleting
files), and an agent that needs more would ask you, whatever program it runs on. Agents and logs would never carry
secret values. Devcontainers would be the isolation layer underneath.

**Today.** Done in part. A project's or a chat's [automation profile](docs/automation.md) sets what
agents may do without asking, and a [deny list](docs/providers.md#the-deny-list) holds at every level.
When Claude Code, OpenCode, Gemini CLI or Factory Droid needs more, the turn stops and
[the Inbox asks you](docs/providers.md#when-an-agent-needs-your-approval). The
[loadout](docs/configuration.md#loadout) sets the built-in tools per role and project. The
service and the launcher pass only a fixed set of environment variables to agents.

**Open questions.** How to ask for the programs that don't report what they refuse (Codex, Cursor,
Antigravity CLI, Grok Build). Whether a role needs limits of its own beside the profile. How secrets
are kept out of prompts, events and logs.

### Integrations

#### More harness integrations

**What it means.** Agents could run on more coding-agent CLIs than the eight supported today, chosen
per project or per agent, and the newer ones would have what some lack today, such as cost,
compaction and the MCP servers you add.

**Today.** Claude Code, Codex, OpenCode, Cursor, Gemini CLI, Antigravity CLI, Grok Build and Factory
Droid are [supported](docs/providers.md#supported-harnesses); DeepSeek and local models come
[through OpenCode](docs/providers.md#connecting-deepseek-grok-or-a-local-model). Providers implement a
small protocol (`providers/base.py`) and are registered in the package or with `ORCH_PROVIDERS`
([other providers](docs/providers.md#other-providers)). What each one can't do, such as report its
cost, is listed with it ([limitations](docs/architecture.md#platform-support-and-limitations)).

**Open questions.** Which harnesses come next, and which of the missing features can be filled in by
cuadrilla.

#### ACP as a generic provider

**What it means.** One generic provider that speaks ACP, the Agent Client Protocol (JSON-RPC
over stdio, with a long-lived session per agent), could serve several harnesses: opencode
(`opencode acp`) and Gemini CLI speak it natively, and Claude Code and Codex reach it
through adapters. That would mean less code per provider, no start-up cost per turn, live
events as the agent works, and an agent's permission requests answered from the dashboard.

**Today.** Each provider runs one CLI process per turn
([processes](docs/architecture.md#processes)), and opencode runs the same way
(see [more harness integrations](#more-harness-integrations)). A provider implements the
protocol in `providers/base.py` ([other providers](docs/providers.md#other-providers)).

**Open questions.** The runner would have to manage long-running processes: stopping them,
and recovering after a crash. The environment, the capabilities and the MCP configuration are
set per turn today ([what a turn gets](docs/mcp.md#what-the-agents-turn-gets)) and cannot
change inside a running process. How mature are the adapters? Would it replace the per-turn
providers, or sit beside them? Google Antigravity (`agy acp`) is a candidate only through
this provider, and only subject to its terms of use: whether third-party use is allowed on
consumer plans is the open point ([research](docs/providers-design.md#6-google-antigravity-and-gemini-cli-research-not-built)).
Before any work with `agy`, also through this provider, a written answer from Google is
needed for this exact case: a client that is not an editor, with agents running unattended.

#### GitHub automations

**What it means.** Per project and opt-in, cuadrilla could act on pull requests, reviews and CI by
itself: turn an event into an issue on the board or a message to a chat's lead.

**Today.** While a folder is open, the desktop app
[follows its pull requests](apps/desktop/README.md#keeping-up-with-the-host), their comments, reviews and
checks. You send a comment to the agent that owns the file with a click. Nothing starts an agent on
an event. Being built for 0.5.0: a failed check goes back to the chat that owns the pull request, also with
the app closed ([build plan](docs/build-plan.md#m14-beyond-the-code)).

**Open questions.** Acting with no folder open needs a process that polls, or a reachable server for
webhooks (see [schedules](#scheduled-and-event-triggered-turns) and
[authentication](#dashboard-authentication-and-safe-exposure)). Which events act on their own,
and which become a decision for you?

#### Issue-tracker links for the board

**What it means.** Issues could come from more trackers than today's.

**Today.** The desktop app's [board](apps/desktop/README.md#the-board) shows GitHub issues and Projects,
a Linear team's issues and the folder's own, and keeps their status in step both ways
([issue trackers](apps/desktop/README.md#issue-trackers)). The dashboard's
[task board](docs/board.md) has its own items, with no links to outside trackers.

**Open questions.** Which trackers come next, and whether the dashboard's board should show the same
issues.

### Workflow

#### Merge assistance

**What it means.** More help with bringing many branches together: integration branches, a preview of
conflicts across several branches at once, and a merge queue that waits for your approval.

**Today.** For one branch at a time this is done. You can
[land a chat's work](docs/usage.md#landing-work) with a pull request or without, stack a chat on
another, [merge, rebase or cherry-pick](docs/usage.md#moving-work-between-branches) any branch and
see first which files conflict, and [resolve the conflicts](docs/usage.md#resolving-conflicts) yourself
or let an agent do it. Agents merge only where your
[profile allows it](docs/automation.md#letting-it-merge). The dashboard's task board moves an item to
done when its branch is merged, but it does not detect a squash merge of more than one commit.

**Open questions.** What a queue does when one of its branches fails, and how it fits merge queues on
GitHub. How much to offer by dragging in History, beyond a cherry-pick.

#### Reusable playbooks

**What it means.** You or a lead could start a multi-agent recipe with parameters, such as the
versions of a test matrix. Projects could also have templates for briefs.

**Today.** The recipes themselves are built: [workflows](docs/workflows.md) have steps, gates, loops
with a cap, parallel steps and endings. Eleven ship with cuadrilla, and you write your own as a file or on
a canvas. They take no parameters, and there are no brief templates.

**Open questions.** Whether parameters belong in the workflow file, and how a chat asks for them.

#### Scheduled and event-triggered turns

**What it means.** A brief could run at a set time or on an event, such as a security review every few
days, an error in production or a new pull request.

**Today.** There is no daemon: a turn starts when someone sends a message, and its runner
waits only for the turns it depends on. A schedule therefore needs something running at
that time, such as the background service or the system's own timers (launchd, systemd).

**Open questions.** What a turn that nobody asked for may do in a [connected
service](#connections-to-the-services-around-the-code). Where schedules live, what happens to a run missed while the machine was
asleep, and how cost is kept in check.

### Operations

#### Safe upgrades and releases

**What it means.** Versioned releases with a changelog, packaged installs (a published
package, a signed macOS launcher), a backup of the state before the schema changes, and no
mismatch between the page and the server after an update.

**Today.** Done in part. `cuadrilla --version`, `cuadrilla version` and the dashboard's settings
show the version. `cuadrilla upgrade` prepares an upgrade: it refuses while turns
run, backs the state up, prints the command for the kind of install and lists what must be
restarted ([upgrading](docs/usage.md#upgrading)). cuadrilla ships as a Mac application on its
GitHub Releases, not on a package index, and `cuadrilla version --check` asks those
([#83](https://github.com/KernelMcgregor/cuadrilla/issues/83), [docs/releasing.md](docs/releasing.md)). Schema changes
are additive and applied when the database opens. After an update, a running dashboard keeps
its old code while the page is new, so it has to be restarted. The launcher's copy of Python is
signed ad hoc only.

**Open questions.** Versioning and a changelog. Whether the page should notice a server of
another version (`/api/ping` reports it).

#### Observability

**What it means.** Searchable run history and logs, timelines per agent and per board item, a
record of how each notification was shown, and export of results and decisions.

**Today.** The dashboard shows each agent's runs and events, `cuadrilla logs` and
`cuadrilla status` show them in the terminal, and every turn keeps its logs in
`logs/run-<id>/`. A board item's detail shows its history and runs. On macOS the window of
`cuadrilla app` logs its notification state to `logs/app.log`. The desktop app
searches a folder's chats, archived ones included, and saves a period's chats with their spend as CSV. Logs can't be
searched, and results and decisions can't be exported.

**Open questions.** What is searched, how long it is kept, and how exports stay free of
private data.

#### Budgets and cost reports

**What it means.** Limits per project, agent or day that warn or stop, and cost over time and
per board item.

**Today.** Done in part. `cuadrilla cost` and the dashboard's **Cost** view report the recorded
spend per project, local day, agent, model or role, deleted agents' spend included. Budgets,
global and per project, per day, month or all time, warn once at a threshold and once at the
amount; an opt-in hard stop refuses new message turns once the amount is reached and never
stops a running one ([budgets](docs/configuration.md#budgets)). Codex reports no cost, so its
turns count no money. There are no budgets per agent and no cost per board item.

**Open questions.** Budgets per agent, cost per board item, and how to budget a provider that
reports no cost (by tokens?).

#### State backup, export and move

**What it means.** Back up the state, export it, and move it to another machine. This is a
step towards shared team state.

**Today.** `cuadrilla state backup` copies the database with SQLite's online backup API, safe
while agents run, with the home's roles and `loadout.toml` and optionally the logs;
`cuadrilla state list` lists the backups; `cuadrilla state restore` restores one in place,
refusing while turns run and keeping the replaced state as a new backup
([state.md](docs/state.md)). Moving a home is a documented procedure that keeps every absolute
path ([moving a home](docs/state.md#moving-a-home)).

**Open questions.** Rewriting the stored paths (the home, the projects, the worktrees) for a
move to other paths; exporting one project and importing it into another home; carrying
uncommitted worktree files and provider sessions along; scheduled backups and pruning old ones.

#### The rest of the internal refactoring

**What it means.** Nothing visible. The code would be easier to change safely.

**Today.** The layer rule has a pinned list of exceptions that may only shrink
([layers](docs/architecture.md#layers)). The remaining work removes them.

## Later

### Platforms

#### Windows support

**What it means.** cuadrilla could run on Windows.

**Today.** Windows is not supported: process handling relies on POSIX process groups and
sessions, and the service, the launcher and the notifications are built for macOS and Linux
([platform support](docs/architecture.md#platform-support-and-limitations)).

**Open questions.** Native Windows, or Linux under WSL.

### Team

#### Team-level project management

**What it means.** Several people could share projects, the task board and decisions, see who
started which agent, and answer decisions meant for them.

**Today.** cuadrilla is single-user. All state is one local SQLite database, decisions go to
the one owner, and the dashboard has no users. The [task board](docs/board.md) and
[decisions](docs/agents.md) are the parts a team would share first. Authentication and
state export come before it.

**Open questions.** A server, or synchronising local databases? Who may start agents, and who
answers which decision? How cost is assigned to people.
