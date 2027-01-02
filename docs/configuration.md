# Configuration

- [Model and effort](#model-and-effort)
- [Settings](#settings)
- [Automation profile](#automation-profile)
- [Budgets](#budgets)
- [Loadout](#loadout)
- [Roles](#roles)
- [Skill registry](#skill-registry)
- [What shapes a project's agents](#what-shapes-a-projects-agents)
- [Providers and permissions](#providers-and-permissions)
- [Environment variables](#environment-variables)
- [Files](#files)

Settings are stored in the database (`~/.orchestrator/orch.db`). `cuadrilla config show` prints
the global settings with their defaults, `cuadrilla config show -p <project>` a project's
overrides. Every setting can also be changed in the dashboard's **Models and effort** window.

## Model and effort

### Tiers

Model and effort are configured per tier and per provider (`claude`, `codex`, `opencode`,
`cursor`, `gemini`, `agy`, `grok`, `droid`),
because model names and effort levels differ between providers:

| tier | agents |
|---|---|
| `orchestrator` | the top-level orchestrator (Maestro), and `cuadrilla chat` |
| `lead` | project leads (every role with `lead: true` inside a project) |
| `worker` | every other role: worker, planner, reviewer, tester, custom roles |

```sh
cuadrilla config set orchestrator --model opus --effort high
cuadrilla config set lead --model sonnet --effort medium
cuadrilla config set worker --model haiku --effort low
cuadrilla config set worker --provider codex --model gpt-6-luna
cuadrilla config set worker --provider opencode --model openrouter/openai/gpt-4.1-mini --effort high
cuadrilla config set worker --model sonnet -p my-app     # only in my-app
cuadrilla config set worker --model ""                   # clear the global worker model
```

Effort levels: Claude `low`, `medium`, `high`, `xhigh`, `max`; Codex `low`, `medium`, `high`,
`xhigh`; OpenCode `low`, `medium`, `high`, `max`; Cursor `low`, `medium`, `high`, `xhigh`, `max`;
Gemini CLI none; Antigravity CLI `low`, `medium`, `high`, `xhigh`, `max`; Grok Build `none`,
`minimal`, `low`, `medium`, `high`, `xhigh`, `max` (a model takes only the levels its own menu
offers); Factory Droid `off`, `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `dynamic`
(each model takes its own).

An OpenCode model is `provider/model`, as `opencode models` lists it. The effort becomes the
model's variant: model `openrouter/openai/gpt-4.1-mini` with effort `high` runs as
`openrouter/openai/gpt-4.1-mini#high`. A model that names a variant of its own keeps it; an
effort without a model is ignored, with a line in the agent's log; and a model without that
variant fails the turn with opencode's error.

### Precedence

For each turn, the first value found applies:

1. the agent's own value (`cuadrilla spawn --model/--effort`, the dashboard's new-agent form,
   `cuadrilla model`, the agent header in the dashboard);
2. in a task, the role its workflow wrote ([workflows.md](workflows.md#at-run-time)), for
   agents on Claude;
3. the project's [per-role setting](#per-role-models-role_models) for the agent's role and
   provider;
4. the global per-role setting;
5. the role's `model` and `effort` frontmatter fields ([Roles](#roles)), only for agents of
   the role's `provider` (any agent when the role names none): a model name means nothing to
   another provider's CLI;
6. the project's setting for the agent's tier and provider;
7. the global setting;
8. nothing: the CLI's own default.

So a role that names a model runs on it whatever its tier says: the packaged `explorer` runs
on Haiku while the worker tier is set to Sonnet. Each field is looked up on its own: a
per-role setting that names only a model leaves the effort to the role file or the tier.

### Per-role models: `role_models`

To change a role's model, effort or advisor, set it per role, globally or for one project,
instead of copying the role file:

```sh
cuadrilla config set --role explorer --model sonnet
cuadrilla config set --role reviewer --model sonnet --effort high --advisor opus
cuadrilla config set --role tester --provider codex --model gpt-6-luna -p my-app
cuadrilla config set --role reviewer --advisor ""          # clear one value
```

`--provider` is `claude` unless named, as for the tiers. The values are stored per role and
provider:
`{"explorer": {"claude": {"model": "haiku", "effort": "low", "advisor": "opus"}}}`. They are
checked like the tier values, and only Claude takes an `advisor`. The role may be any role
name, also one that exists in one project only. `cuadrilla config show` lists them, and the
dashboard's Settings window has a **Per role** tab. A task's workflow still sets its own
roles' values ([Precedence](#precedence)).

### The advisor

The `advisor` names a model for Claude Code's advisor tool: the agent runs on its own model
and consults the advisor (normally a stronger model) when it needs a second opinion. cuadrilla
passes it to Claude as `--advisor <model>`; Codex, OpenCode, Cursor, Gemini CLI, Antigravity CLI, Grok Build and Factory Droid have no advisor and ignore it.
It comes from a task's workflow role, the [per-role settings](#per-role-models-role_models)
or the role file's `advisor` field (for agents of the role's provider), in that order; the
tiers name none. Claude Code itself leaves out an advisor that is less capable than the
agent's model.

Values are resolved when a turn starts, so a changed setting applies to existing agents from
their next turn. `cuadrilla chat` uses the global Claude setting of the `orchestrator` tier;
`--model` and `--effort` override it.

### One agent

```sh
cuadrilla model fix-login-3f2a                         # effective, own and inherited values
cuadrilla model fix-login-3f2a --model opus --effort high
cuadrilla model fix-login-3f2a --model ""              # clear: the tier setting applies again
cuadrilla model orchestrator --effort high
```

A running turn keeps its model. In an existing session, a model change starts a new prompt
cache, so the next turn reads the whole conversation at full price; an effort change keeps the
cache with Codex and may start a new one with Claude or OpenCode. Codex switches models in a
resumed session too (`codex exec resume -m`).

A model name is any single word of at most 200 characters without control characters and not
starting with `-`.

## Settings

| key | command | scope | default |
|---|---|---|---|
| tier values (model and effort) | `cuadrilla config set <tier>` | global, project | none: the CLI's default |
| `role_models` (model, effort and advisor per role) | `cuadrilla config set --role <role>` | global, project | none: the role file's |
| `compact_at_tokens` | `cuadrilla config compact-at <tokens>` | global, project | `256000` |
| `archive_after_hours` | `cuadrilla config archive-after <hours>` | global, project | `24` |
| `done_after_days` | `cuadrilla config done-after <days>` | global, project | `14` |
| `keep_awake` | `cuadrilla config keep-awake on\|off` | global | `on` |
| `desktop_notifications` | `cuadrilla config desktop-notifications on\|off` | global | `on` |
| `attribution` | `cuadrilla config attribution on\|off` | global | `off` |
| `bot_coauthor` | `cuadrilla config bot-coauthor on\|off` | global | `off` |
| `fable_usage_credits` | `cuadrilla config fable-usage-credits on\|off` | global | `off` |
| `capabilities` | `cuadrilla capabilities on\|off\|inherit <name> [-p <project>]` | global, project | none: each capability's default (off) |
| `role_capabilities` | `cuadrilla capabilities on\|off\|inherit <name> --role <role> [-p <project>]` | global, project | none |
| `weekly_limit_usd` | the desktop app's Usage view (`POST /api/ledger/limit`) | global | none |

A project value overrides the global one. An empty value (`""`) clears a setting, so that the
global value or the default applies; `0` or `off` turns compaction,
archiving and the chats' idle rule off.

### Automatic compaction: `compact_at_tokens`

```sh
cuadrilla config compact-at 256k            # also 256000, 1M; 0 or off: never
cuadrilla config compact-at 400k -p my-app
cuadrilla config compact-at "" -p my-app    # inherit the global value again
```

When an agent's turn ends successfully with its context above the threshold, a compaction is
queued ahead of any message already waiting, so it runs before the agent's next turn and
never in the middle of one. The new value takes effect at the end of the next turn. Above the
threshold, the context is shown in a warning colour (without automatic compaction: from 80% of
the window). How compaction works, and when automatic compaction pauses:
[agents.md](agents.md#context-and-compaction).

### Automatic archiving: `archive_after_hours`

```sh
cuadrilla config archive-after 48           # 0 or off: never
cuadrilla config archive-after off -p my-app
```

Archives idle agents whose work is safe after that many idle hours. Leads and the
orchestrator are never archived automatically. Details: [agents.md](agents.md#archiving).

### Chats done by themselves: `done_after_days`

```sh
cuadrilla config done-after 30              # 0 or off: never
cuadrilla config done-after off -p my-app
```

A chat whose agents have finished stays in review until you mark it done. After this many days
without a message, a turn or a commit in it, it moves to done by itself, and a line in the chat
says so. A snoozed chat's days count from the end of the snooze. A message brings a done chat
back to working. The check runs when the chats or agents are listed, at most every five minutes.

A chat that has been done for 30 days, and an archived one, gives its disk space back: its
worktrees are removed when they have no uncommitted changes and every commit is in the project's
base branch or on a branch of a remote, as last fetched or pushed. The branches stay, and work
that is only on this machine is never removed. Files that git ignores (`.env`, build output) go
with the worktree, but for the agents' own notes. A message to the chat checks its worktrees out
again. This check runs from the same listings, at most once an hour.

### Keep-awake: `keep_awake`

While any agent's turn is running (queued and idle agents do not count), the machine does not
sleep on idle: on macOS `caffeinate -i -w <runner pid>`, on Linux `systemd-inhibit
--what=idle`. The inhibitor ends with the runner process, also after a crash. It prevents idle
sleep only: the display may still sleep, and it does not prevent sleep from closing a laptop
lid without an external display, a forced sleep, or a Linux desktop environment that
suspends on its own timer.

### Desktop notifications: `desktop_notifications`

A notification is shown when a decision starts waiting for you, and when an agent whose
latest message came from you has finished: its turn ended and neither it nor any of its
descendants has a running or queued turn. So Maestro notifies you once its agents are done; an
agent started by a lead does not notify you.

Each notification is recorded as a notice in the database (kept for one day). Who shows it,
the first of these that is there:

- on macOS, cuadrilla's open window: it posts the notice when *cuadrilla* is allowed (a click
  opens the agent or decision), else shows it inside the window (a banner, the Dock's badge);
- with no window that may post, the launcher's app, once *cuadrilla* is allowed: started
  hidden, it posts the notice;
- an open dashboard page (a tab, the installed app, or the browser window of `cuadrilla app`) that
  is allowed to show notifications: the **Enable notifications** button in its header, or
  **Models and effort** › **Notifications** › **Allow in this browser**. It shows them as
  Web Notifications, and a click opens the agent or the decision. It counts while it has
  polled within the last 15 seconds; on Linux it comes first, then `notify-send`. The native
  window of `cuadrilla app` is not such a page: it has no **Enable notifications** button, and
  cuadrilla shows the notifications itself there (on Linux with `notify-send`);
- with a launcher that may post or a window, but none of these able to take it now: the
  notice waits, and the window shows it when it next opens;
- otherwise, on macOS, `osascript` shows a plain notification, whose text ends with where to
  look (`— open cuadrilla to answer`, `— open cuadrilla to see it`), as its click cannot open
  cuadrilla.

`cuadrilla notices` lists how the recent ones were shown, by which process, and why.
Off, nothing is recorded and nothing is shown. Details, including hidden tabs, the launcher and
Linux: [desktop.md](desktop.md#notifications-with-click-through).

### Attribution: `attribution`

```sh
cuadrilla config attribution on             # off: the default again
```

Whether agents sign their work: attribution lines in commits and pull requests. Off by default,
so you are the only author. It is also in the desktop app, **Settings › Git and GitHub**, and in
the dashboard's Settings window.

Off, the `Attribution` section of every agent's system prompt, and of the orchestrator's session,
says to add no such lines, and the attribution of the agent's own CLI is turned off for the turn
where it has a setting for it:

| CLI | what is turned off |
|---|---|
| Claude Code | `attribution`: `commit` and `pr` empty, `sessionUrl` false |
| Cursor | `attribution`: `attributeCommitsToAgent` and `attributePRsToAgent` false (some versions are reported to ignore it) |
| Factory Droid | `includeCoAuthoredByDroid` false |
| Codex | nothing: its attribution is a setting of your OpenAI account or workspace, to turn off there |
| OpenCode, Gemini CLI, Antigravity CLI, Grok Build | nothing: no such setting is documented |

For the last two rows the system prompt alone asks for it. On, agents add the lines described in
[concepts.md](concepts.md#agents-and-roles), and each CLI's own setting is left as you have it.
Attribution lines set by an organization's managed settings take precedence either way.

The setting is read when a turn starts. An agent whose CLI gets its system prompt only in the
first turn of a session, such as Codex, keeps the section it started with.

### Bot co-author: `bot_coauthor`

```sh
cuadrilla config bot-coauthor on            # off: the default again
```

Off by default, and it counts only while [`attribution`](#attribution-attribution) is on.
cuadrilla has no GitHub App of its own yet, so there is no bot to credit:
for now no trailer is added even when the setting is on, and `cuadrilla config show` says so.

Once cuadrilla has a GitHub App (`BOT_NAME`, `BOT_USER_ID` in `config.py`), the setting on
makes the `Attribution` section of every agent's system prompt, and of the orchestrator's
session, tell the agent to add a line such as this one to each commit message it writes,
besides the `Co-Authored-By` trailer of its CLI (and also when it adds none of its own):

```text
Co-Authored-By: my-app[bot] <1+my-app[bot]@users.noreply.github.com>
```

GitHub lists someone under a repository's Contributors when a commit's co-author trailer
carries the email of a GitHub account. A trailer such as
`Co-Authored-By: <model> via cuadrilla <noreply@anthropic.com>` credits only the account of that
email; the address of the project's GitHub App bot lists cuadrilla too. Off, or without a bot,
the section is what it was before this setting: the pull request line and ` via cuadrilla`
stay, and there is no bot trailer. Where an organization's managed settings
prescribe the attribution lines, they take precedence either way: the agent uses exactly those
lines and adds no bot trailer. What the section says: [concepts.md](concepts.md#agents-and-roles).

The setting is read when a turn starts, so a change applies to turns started afterwards. A
headless Claude agent gets the section with every turn, so its next turn follows the new value.
A Codex agent gets its role prompt and the section only in the first turn of its session and
keeps that version: an existing Codex agent goes on as it started, and new agents follow the
new value. A running `cuadrilla chat` session keeps the section it started with; start the
session again for the new value.

### Fable usage credits: `fable_usage_credits`

```sh
cuadrilla config fable-usage-credits on     # off: the default again
```

Your consent to spend usage credits on Fable, off unless you turn it on (also in the
dashboard's Settings window). A lead on Claude whose workflow runs a role on Fable, such as the
built-in `frontier`, runs that workflow only with it, and on an account that offers Fable;
otherwise the lead runs `default` and its note says why
([workflows.md](workflows.md#fable)). The setting is read when a lead is created, so a
change applies to leads created afterwards.

### Capabilities: `capabilities` and `role_capabilities`

Which capabilities agents get, such as `chrome` (Claude in Chrome): `capabilities` is a
`{"chrome": true}` object, `role_capabilities` one such object per role
(`{"reviewer": {"chrome": false}}`); `false` turns one off, a name that is missing inherits.
An MCP server added in cuadrilla is named `mcp:<name>` there (`{"mcp:docs-db": true}`,
[mcp.md](mcp.md)).
The levels apply per capability, from the default over the global and the project's setting
to the role's (the project's entry for a role before the global one) and the agent's own, and a
role's `false` is final. `cuadrilla capabilities` lists them;
`cuadrilla config show` does not. All of it: [capabilities.md](capabilities.md).

### Chat titles

A new chat's title is the first line of your message, cut at 60 characters, until a model has summed
the message up in 3 to 6 words, in the language you wrote it in. That takes a few seconds, and the
chat doesn't wait for it. A title you give the chat is never replaced. The
chat's [branch](concepts.md#names-of-branches) is named after the title.

The chat's own program writes it, on a cheap model:

| program | model |
|---|---|
| Claude Code | `haiku` |
| Codex | `gpt-6-luna` |
| OpenCode | the newest small model of the model provider your chat uses: GPT Luna, else Gemini Flash-Lite, Gemini Flash or Claude Haiku. A chat without a [model of its own](#model-and-effort) takes the first provider `opencode models` lists that has one |
| Cursor | `composer-2.5` |
| Gemini CLI | `flash-lite`, its own name for the current Flash-Lite model |
| Antigravity CLI | `gemini-helium-low` |
| Grok Build | `composer-2.5`, else `grok-4.3`, if `grok models` lists it |
| Factory Droid | `claude-haiku-5-5` |

It is asked once, with the first 4000 characters of your message, in an empty folder, where it can
change nothing. The [loadout](#loadout) of the chat's lead says which of your settings it reads. The
chat's costs and [budgets](#budgets) do not count this request. On all but Claude Code and Codex, the
models and the way to ask were read from each program's published version and documentation, and have
not been tried with a signed-in one yet.

The first line stays when no title comes: you are offline or not logged in, or your account has none
of these models. The reason is in `~/.orchestrator/logs/chat-titles.log`.

### Review rounds

The number of review rounds is not a setting. The packaged `lead` role prompt allows at most
two review rounds per branch (the review and one re-review of the fixes); after that the lead
reports the findings still open, with their severity, instead of sending them back. To change
this, override the `lead` role (see [Roles](#roles)).

## Automation profile

How far agents go without you, from what they may run to who merges, is a project's automation
profile. It is set in the desktop app, and no command sets it. Its presets, every setting and
the levels it holds at are in [automation.md](automation.md).

### How work lands

Whether a chat's work reaches its base with a pull request or without one. It is a row of
Settings › **Automation** for a project, and of Settings › **Automation defaults** for all of them.

| value | in the `dials` of `POST /api/automation` | what it does |
|---|---|---|
| **Pull request** (every preset) | `"land": "pull_request"` | **Land** starts on **Open a pull request**, and cuadrilla opens one by itself where the profile's *Pull request* says so |
| **Merge into the base** | `"land": "merge"` | **Land** starts on the merge, and cuadrilla opens no pull request by itself, whatever *Pull request* says |

It is only where **Land** starts: you can pick [another way](usage.md#landing-work) each time. Nor does
it let cuadrilla merge by itself. That is the profile's *Merge*, with
[all it needs](automation.md#letting-it-merge). No skill can change it.

## Budgets

A budget limits what the recorded turns may cost: one global budget, counting every agent and
the orchestrator, and one per project, counting that project's agents. Budgets are kept in a
table of their own in the database, not among the settings, and are set with
`cuadrilla budget set` ([usage.md](usage.md#cost-and-budgets)), or a folder's in the desktop app's
Usage view; the dashboard's **Cost** view shows them.

| field | values | default |
|---|---|---|
| amount | USD, more than 0 | none: a new budget needs one |
| period | `day`, `month` or `total` | `month` |
| warning threshold | percent of the amount, 1 to 100 | `80` |
| hard stop | on or off | off |

- **Periods** are in local time: `day` from local midnight, `month` from the first of the
  month, `total` all time. A new period starts from zero.
- **What counts.** Reported cost only: Codex reports no cost, so its turns count nothing
  towards any budget, and a budget does not hold Codex agents back. Only turns with a usage
  record count (not those of very old versions).
  `total` also counts what agents deleted for good had spent; a `day` or `month` does not,
  because the dates of their turns are not kept.
- **Warnings.** After each turn whose cost was recorded, every budget that counts it is
  checked. The first time in a period that the spend reaches the threshold, and once more
  when it reaches the amount, you get a desktop notification about the agent whose turn did it
  (`Budget warning, project my-app: $8.10 of $10.00 this month (81 %)`), through the same way
  as other notifications ([desktop notifications](#desktop-notifications-desktop_notifications));
  with them off, none is shown. What was announced is stored with the budget, so parallel
  turns and restarts announce each once; a turn that jumps past both announces only the
  amount. Changing a budget's amount, period or threshold lets it warn anew.
- **Soft.** Cost is known only when a turn ends, and turns run in parallel, so the spend can
  pass the amount: by the cost of every turn that was running when it was reached.
- **Hard stop** (opt-in). With it on, once the amount is reached in the current period, a new
  message turn of any agent the budget counts (Maestro, a lead, a worker) is refused before
  its CLI starts: it ends as failed, with an error that names the budget and says that
  changing it is the owner's decision. The error reaches the parent agent, so it does not
  spell out the commands; you raise the budget with `cuadrilla budget set AMOUNT`, turn the
  stop off with `cuadrilla budget set --no-hard-stop` or remove it with
  `cuadrilla budget remove`, with `-p PROJECT` for a project's budget. A running turn is never
  stopped. Notification turns (a parent told that its agents finished) and compactions still
  run, so no parent is left waiting. With no budget, or the stop off, turns run as without
  budgets. The hard stop is a spending brake, not a security boundary: an agent with a shell
  can run the same commands as the owner.

## Loadout

Without restrictions every agent would inherit your whole Claude Code, Codex or OpenCode
configuration (claude.ai connectors, plugins, skills, MCP servers), which multiplies the size
of every request. Each role therefore declares what its CLI loads besides the role prompt. By
default, agents load only the `orch` MCP server (leads), the project's own `CLAUDE.md` and
`.claude/` settings, and a fixed set of built-in tools; skills and slash commands are off,
and Codex ignores `~/.codex/config.toml`. OpenCode keeps your global opencode config (your
providers and models, plugins, skills), within the turn's limits ([OpenCode](#opencode)).
If you rely on `~/.claude/settings.json` or on Codex's
`model_provider` or profiles, see
[Authentication and model settings](#overrides-loadouttoml) below.

### Keys

| key | values | CLI flag |
|---|---|---|
| `tools` | comma-separated built-in tools; `default` = the CLI's default set; `none` = no built-in tools. MCP tools are not affected. An agent on Claude Code also gets the task tools its [checklist](providers.md#checklists) comes from, unless it is `none`. | `--tools` |
| `mcp` | `strict` = only the `orch` server (lead roles) and the [MCP servers added in cuadrilla](mcp.md) that are on for the turn; `inherit` = also user, project, plugin and claude.ai connector servers (not from a project's own files, see [below](#overrides-loadouttoml)) | `--strict-mcp-config` |
| `setting_sources` | `project,local` = without the user level (user plugins, skills, commands, hooks), keeping the project's `CLAUDE.md` and `.claude/`; `user,project,local` = everything. A list with `user` does not count from a project's own files, see [below](#overrides-loadouttoml) | `--setting-sources` |
| `slash_commands` | `false` = no skills or slash commands at all, the project's included | `--disable-slash-commands` |
| `codex_user_config` | `false` = Codex does not read `$CODEX_HOME/config.toml` (the login is kept); `true` = it does. Only `false` counts from a project's own files, see [below](#overrides-loadouttoml) | `--ignore-user-config` |
| `opencode_user_config` | `true` (default) = OpenCode keeps your global opencode config, whatever `setting_sources` says; `false` = `setting_sources` decides ([OpenCode](#opencode)). Only `false` counts from a project's own files | none (OpenCode's configuration) |
| `memory` | `true` = also `Write` and `Edit`, but only into the session's own memory directory (`~/.claude/projects/<project>/memory/`), and on a planning turn into its plan file ([plans.md](plans.md#submitting)) | `--settings` (a PreToolUse hook) |
| `tool_search` | `auto`, `always` or `never`: when Claude Code loads MCP tools on demand ([Tool search](#tool-search)) | `ToolSearch` in `--tools` |

Codex uses only `codex_user_config`; OpenCode uses `tools`, `mcp`, `setting_sources`,
`slash_commands` and `opencode_user_config` ([OpenCode](#opencode)); the other keys apply to
Claude.

### Defaults

The packaged roles set `mcp = strict`, `setting_sources = project,local`,
`slash_commands = false` and `codex_user_config = false`, keep `tool_search = auto`, and set
these tools:

| role | `tools` |
|---|---|
| orchestrator, lead | `Bash,Read,Glob,Grep` (plus the `orch` MCP tools), `memory = true` |
| worker, tester | `Bash,Read,Edit,Write,Glob,Grep` |
| reviewer | `Bash,Read,Glob,Grep` |
| planner | `Bash,Read,Glob,Grep,WebSearch,WebFetch` |

The packaged roles have no `Skill` tool, so skills and slash commands are off for them. A role
that should use the project's skills or commands needs `slash_commands = true` and `Skill` in
its `tools`.

A custom role that sets none of the keys gets `tools = default` (including `Skill`),
`mcp = strict`, `setting_sources = project,local`, `slash_commands = true`,
`codex_user_config = false`, `opencode_user_config = true`, `tool_search = auto`. An empty
value (`tools:`) is an error.

### OpenCode

An OpenCode agent's loadout becomes permission rules and policies in the turn's own opencode
configuration, which a project's `opencode.json` cannot lift:

| key | on OpenCode |
|---|---|
| `tools` | each listed tool allows opencode's counterpart: `Bash` its shell, `Read` read, `Edit`, `Write`, `MultiEdit` and `NotebookEdit` edit, `Glob`, `Grep`, `WebFetch`, `WebSearch`, `Task` or `Agent` its sub-agents, `Skill` skills (with `opencode_user_config = true`, skills are allowed by any list but `none`); the others are denied. `default` denies nothing extra, `none` every built-in tool. A tool without a counterpart (such as `ToolSearch`) is ignored, with a line in the log |
| `mcp` | `strict`: only the `orch` MCP server (leads); every other server, yours or the project's, is refused. `inherit`: also the MCP servers of the opencode config that applies (yours with `user`, the project's with `project`) |
| `opencode_user_config` | `true` (default): your global opencode config applies as when you run `opencode` yourself, whatever `setting_sources` says: its `opencode.json` (custom providers and models), plugins, skills, agents, commands and global `AGENTS.md` (or `~/.claude/CLAUDE.md` in its place), and the agent's commands run in your shell. OpenCode's skills are allowed even with `slash_commands = false` and a `tools` list without `Skill` (as the packaged roles'); `tools = none` still denies them. `false`: `setting_sources`, `slash_commands` and `tools` decide, as below |
| `setting_sources` | without `project`: the project's `opencode.json` and its `AGENTS.md` are left out (unlike Claude Code, where `CLAUDE.md` stays). Without `user`, and with `opencode_user_config = false`: your global opencode config is left out for the turn: its `opencode.json`, plugins, agents, commands and global `AGENTS.md`, and `~/.claude/CLAUDE.md`, which opencode reads in place of a missing global `AGENTS.md`. A provider whose key is set only in the global `opencode.json` is then not available to agents; a login made with `opencode auth login` and a provider's environment variable still are. The agent's commands get your own `XDG_CONFIG_HOME`, so `git` and `gh` keep their configuration, and run in bash, not your shell |
| `slash_commands` | `false`, with `opencode_user_config = false`: skills are denied (as by a `tools` list without `Skill`) |
| `memory`, `tool_search`, `codex_user_config` | no effect |

Every OpenCode turn also denies opencode's `question` tool (nobody answers), its tools that
move sessions or manage worktrees (cuadrilla owns both), and access outside the worktree but
for the shared `.git`. These hold with your global opencode config too, and so do `tools`,
the permission mode, and `mcp = strict`: the MCP servers of your global config stay refused.

`opencode_user_config` is set like any other key, but only your own files can turn it on: a
`true` from a project's `.orch/loadout.toml` or from a role file of the project is
skipped with an `info` event, as `mcp = "inherit"` is ([below](#overrides-loadouttoml)); a
`false` from there applies. It changes nothing for Claude Code and Codex, so a role keeps
`setting_sources = project,local` for Claude. To leave your global opencode config out of
every OpenCode agent, or of one role's:

```toml
# ~/.orchestrator/loadout.toml
[default]
opencode_user_config = false             # OpenCode: setting_sources decides again

[reviewer]
opencode_user_config = false             # or for one role only
```

### Overrides: `loadout.toml`

Keys can be overridden without copying a role file, in `<project>/.orch/loadout.toml` and
`~/.orchestrator/loadout.toml`, with a `[default]` table (every role) and `[<role>]` tables.
For each key the first hit wins:

1. project `[<role>]`
2. project `[default]`
3. home `[<role>]`
4. home `[default]`
5. the role's frontmatter
6. the defaults above

A malformed file or value makes the turn fail with the file and the error named. A table for
an unknown role (for example a misspelt `[wroker]`) is ignored and reported as an `info`
event.

**Some values are honoured only from your own files**: `~/.orchestrator/loadout.toml`,
a role file in your home and the packaged roles. They load your own setup into an agent, which
a repository must not be able to grant to itself:

| value | what it gives an agent |
|---|---|
| `mcp = "inherit"` | every MCP server Claude Code would load, with your credentials: your own servers, plugin servers, claude.ai connectors and the servers of the repository's `.mcp.json` |
| `setting_sources` with `user` in it | your `~/.claude/settings.json`, plugins, skills, commands and hooks |
| `codex_user_config = true` | your `~/.codex/config.toml` |
| `opencode_user_config = true` | your global opencode config ([OpenCode](#opencode)) |

From the project's `.orch/loadout.toml` (`[<role>]` and `[default]`) and from any role file in
the project, such a value is skipped whole, as if the key were not there, and the next level
decides. The turn's log gets an `info` event naming the file. Values that leave your setup out,
such as `mcp = "strict"` or `setting_sources = "project"`, still apply from there.

A project may set `memory = true`, which only lets an agent write to that project's own memory
folder, and `lead: true` in a role file, which gives the role the `orch` tools.

**Authentication and model settings.** Dropping the `user` setting source drops all of
`~/.claude/settings.json`, not only plugins: also `env` (for example Bedrock, Vertex or proxy
routing), `apiKeyHelper`, `model`, permissions and hooks. With Codex,
`codex_user_config = false` also drops `model`, `model_provider` and profiles from
`config.toml`. If you rely on these:

```toml
# ~/.orchestrator/loadout.toml
[default]
setting_sources = "user,project,local"   # Claude: ~/.claude/settings.json applies again
codex_user_config = true                 # Codex: ~/.codex/config.toml applies again
```

A model can also be set with `cuadrilla config set` instead.

**User-level plugins and skills.** Your user level, and the MCP servers of plugins, your user
level and connectors, can only be turned on in your home's file, for every project. A project
then turns on slash commands and skills; `tools` is set per role, so `Skill` must be added to
every role that uses skills:

```toml
# ~/.orchestrator/loadout.toml
[default]
setting_sources = "user,project,local"   # user plugins, skills, commands
mcp = "inherit"                          # plugin, user and connector MCP servers
```

```toml
# <project>/.orch/loadout.toml
[default]
slash_commands = true

[worker]
tools = "Bash,Read,Edit,Write,Glob,Grep,Skill"

[tester]
tools = "Bash,Read,Edit,Write,Glob,Grep,Skill"

[lead]
tools = "Bash,Read,Glob,Grep,Skill"
```

### Tool search

Claude Code can load MCP tools on demand: it sends their names, and a tool's schema only once
the model has looked it up with the built-in tool `ToolSearch`. It does so only when
`ToolSearch` is among the built-in tools: with a `tools` list that leaves it out, every MCP
tool's full schema goes with every request. The CLI's default set (`tools = default`) has it.
`tool_search` decides when cuadrilla adds it to a role's list:

| value | `ToolSearch` is added | the `orch` tools of a lead |
|---|---|---|
| `auto` (default) | on a turn with a capability that brings MCP tools, such as [`chrome`](capabilities.md#cost) or an [MCP server](mcp.md) | loaded upfront (`"alwaysLoad": true` in `--mcp-config` on such a turn), as without tool search |
| `always` | on every turn with MCP tools: a lead's, the orchestrator's, or one with such a capability | loaded on demand too |
| `never` | never: every MCP tool's schema is sent upfront | loaded upfront |

Nothing is added with `tools = default` or to a list that names `ToolSearch` already.
`tools = none` gets `ToolSearch` alone under the same rule, since without it the MCP tools
would all load upfront. Under `auto`, a turn without such a capability runs with the same
flags as before. `cuadrilla chat` has no capabilities, so only `always` adds it there. cuadrilla
neither sets nor removes `ENABLE_TOOL_SEARCH`: a value in its environment reaches the CLI and
keeps applying (`false`, for example, removes `ToolSearch` even from a list that names it).
Codex is not affected.

Measured once with Claude Code 2.1.322 (`--model sonnet`), on the first request of a lead's
turn:

| lead's turn | prompt tokens |
|---|---|
| `auto` or `never`, no capability (the `orch` tools upfront) | about 14,100 |
| `always`, no capability (the `orch` tools on demand) | about 9,900 |
| `auto`, with `chrome` (the `orch` tools upfront, the browser tools on demand) | about 16,900 |
| `always`, with `chrome` | about 12,100 |

`always` saves about 4,300 prompt tokens per request for a lead. In exchange, the lead calls
`ToolSearch` before it first uses one of the `orch` tools, which costs one extra request.

### Notes

- The flags are passed on every turn, resumed ones included.
- `cuadrilla chat` uses the `orchestrator` role's loadout, with only the home-level
  `loadout.toml` applied. `Bash` is always kept (for `cuadrilla` commands), and slash commands stay
  on so that `/compact`, `/clear`, `/model` and `/context` work; `slash_commands` affects only
  headless agents.
- With Codex and `codex_user_config = false`, the model, MCP servers and plugins of the user
  configuration are not loaded (the model is Codex's default unless set in cuadrilla), and the
  lead roles' `orch` tools run without approval.
- **`memory`** keeps Claude Code's memory (one file per fact and a `MEMORY.md` index) usable
  for the orchestrator and the leads; a lead's memory is the project's, shared with your own
  interactive sessions there. Only `Write` and `Edit` are confined, not `Bash`. It has no
  effect when `tools` already grants a writing tool (`default` does), in `cuadrilla chat`, or with
  Codex. It takes effect only when the session's hooks are proven to run: the prompt is sent
  after a marker file written by the hook appears. If hooks are disabled (`disableAllHooks`,
  the policy `allowManagedHooksOnly`; not in a turn with a [connection](mcp.md#what-agents-may-do-with-a-server), whose
  hooks are given in another way), the turn restarts without `Write`/`Edit`; this is
  remembered per agent in `~/.orchestrator/hooks-off/<agent>.json` and retried in a new
  session or after a day, with an `info` event on each change. If the CLI exits before the
  marker appears (for example an expired login), the turn fails with the CLI's error. If the
  memory directory cannot be located reliably (a symlinked `.git`, environment variables that
  move it), every write is refused; with `autoMemoryDirectory` only the default directory is
  writable.
- A session started before a loadout change keeps the earlier tool, skill and MCP lists in its
  conversation history, so its turns stay large; the savings show in full for new agents.

## Roles

A role is a Markdown file: frontmatter, then the prompt. Lookup order, first hit wins:

1. for an agent in a task, the task's roles, generated from its workflow:
   `.agents/tasks/<task>/roles/<name>.md` in the lead's working directory
   ([workflows.md](workflows.md#at-run-time))
2. the project: `<project>/.agents/roles/<name>.md`, then `<project>/.orch/roles/<name>.md`,
   then its [Claude Code subagents](#claude-code-subagents) in `<project>/.claude/agents/`
3. you: `~/.agents/roles/<name>.md`, then `~/.orchestrator/roles/<name>.md`
4. `<project>/.agents/agents/vendor/<set>/<name>.md`, the project's reviewed
   [vendored agents](#vendored-agents)
5. the packaged roles (`src/agentd/roles/`)

Save new roles in `.agents/roles/`: in the project, so that your team gets them with the code,
or in your home for all your projects. The `.orch/roles/` and `~/.orchestrator/roles/` folders
of earlier versions keep working.

A file with the name of a packaged role overrides it completely: copy the packaged file and
change it, rather than writing only the keys that differ. `cuadrilla roles` lists the packaged roles
and yours (whether each is a lead role, and whether it works in a
worktree or the checkout); it has no project option and does not list a project's own roles.
Those are still used by `cuadrilla spawn -p <project> -r <name>` and are
listed for agents by the MCP tool `list_roles(project)`.

### Frontmatter

```markdown
---
name: docs-writer
description: Writes and updates API documentation
lead: false
worktree: true
program: claude
model: sonnet
effort: medium
advisor: opus
output_schema: none
owns: docs/api/, README.md
tools: Bash,Read,Edit,Write,Glob,Grep
---
You are a documentation agent. ...
```

In `.agents/roles/` the frontmatter is YAML, so `tools`, `owns` and `skills` may also be lists.
A file there that cannot be used (no frontmatter, invalid YAML, a `name` that is not the file's)
is left out of listings, and starting an agent with it is refused with the reason; no role
further down the lookup takes its place. In the two older folders the frontmatter is plain
`key: value` lines, and `program` and `name` are not read.

| key | meaning | default |
|---|---|---|
| `name` | the role's name, the same as the file's | the file's name |
| `description` | one line shown in listings | empty |
| `lead` | `true` gives the agent the `orch` MCP tools so it can start agents | `false` |
| `worktree` | `false` makes the agent work in the main checkout by default | `true` |
| `program` or `provider` | default provider for the role: `claude`, `codex`, `opencode`, … (falls back when not available, [providers.md](providers.md#how-a-provider-is-chosen)) | the project's |
| `model` | the role's model, above the tier settings and below the per-role settings in precedence ([Precedence](#precedence)); only for agents of the role's `provider` | none |
| `effort` | the role's effort, likewise | none |
| `advisor` | model for Claude's advisor tool ([The advisor](#the-advisor)); only for agents of the role's `provider` | none |
| `output_schema` | file name of a JSON Schema for the final answer; `none` = free text | `none` |
| `owns` | the files it may change: comma-separated paths, relative to the agent's working directory, that its file-writing tools alone may change ([Owned paths](#owned-paths)). A folder may be written `src/ui/**`; other patterns are refused | none: no restriction |
| loadout keys | see [Loadout](#loadout) | see there |

### Packaged roles

| role | provider and model | what it does |
|---|---|---|
| `orchestrator` | tier settings | the top-level orchestrator you talk to |
| `lead` | tier settings | owns one project, plans work, runs workers |
| `worker` | tier settings | implements one task in its own worktree and branch |
| `planner` | tier settings | read-only; turns a goal into a plan |
| `tester` | tier settings | writes and runs tests for a change |
| `reviewer` | Claude, Sonnet | read-only; reviews a change with a fresh context |
| `explorer` | Claude, Haiku | read-only; finds things in the codebase and answers questions |
| `test-runner` | Claude, Haiku | read-only; runs tests and reports the outcome, fixes nothing |
| `curator` | Claude, Sonnet | keeps the knowledge base in `.knowledge/`; no shell |

A role with a `provider` starts its agents on that provider unless the request names another
([providers.md](providers.md#how-a-provider-is-chosen)). The curator owns `.knowledge/`
([Owned paths](#owned-paths)): its edits anywhere else are refused.

### Claude Code subagents

The `.md` files in a project's `.claude/agents/`, at any depth, are roles too, under the `name`
in their frontmatter. As in Claude Code, a file without valid YAML frontmatter, a `name` or a
`description` is not an agent. They are read as follows; tools a role cannot express are left
out, not widened:

- `tools` and `disallowedTools` become the role's `tools`. A tool limited to some calls
  (`Bash(git *)`) is left out, and so are MCP tools, which [`mcp`](#keys) decides on. A file with
  only `disallowedTools` starts from Claude Code's usual tools.
- A `model` or `effort` makes Claude the role's provider; `model: inherit` sets no model.
- `skills` must name skills of the [registry](#skill-registry), reviewed if vendored, or the
  agent is refused.
- The [role keys](#frontmatter), such as `owns` or `worktree`, work here too; Claude Code ignores
  them. Its other fields (`permissionMode`, `hooks`, `mcpServers`, `memory`, …) are not read.

A subagent named like a packaged role, such as `reviewer`, takes its place in that project,
workflows included. One named `lead` or `orchestrator` does not: those must be able to run agents,
which this format cannot say. Your own `~/.claude/agents/` is not read, as agents leave out your
user-level Claude Code setup by default ([Loadout](#loadout)); to use one
everywhere, import it as a role of yours: `cuadrilla workflow import FILE`
([workflows.md](workflows.md#copying-and-importing)).

### Vendored agents

A project can copy Claude Code agent definitions (a `.md` file with `name`, `description`,
`tools` and `model`, then the prompt) from another project into
`.agents/agents/vendor/<set>/`. They are roles: cuadrilla's agents are top-level sessions and
never Claude Code's built-in subagents, so a lead gives one to a sub-agent with
`spawn_agent(role="<name>")`. The set's `vendor.toml` names where they came from and decides
which are roles:

```toml
upstream = "https://github.com/affaan-m/everything-claude-code"
commit = "49ae5e42129ef79f41eab659eb65068dbd7df0b2"
license = "MIT"  # LICENSE
reviewed = ["python-reviewer"]

[role.python-reviewer]
worktree = false
provider = "claude"
skills = "python-patterns"
```

Only the files listed in `reviewed` are roles; a set without a readable `vendor.toml` has none,
and a listed name that is not a plain file name, or whose file has no readable frontmatter, is
left out.
Of the file's frontmatter, the [role keys](#frontmatter) are kept (`description`, `tools`,
`model`, ...) and the rest (`name`, `color`) left out, as is `model: inherit`. A
`[role.<name>]` table holds the keys only cuadrilla reads and is merged over the frontmatter,
so the file stays as it is upstream. A role of the project, of your home or of a task wins over a
vendored one; between sets, the first in name order wins.

cuadrilla's own repository vendors two of
[Everything Claude Code](https://github.com/affaan-m/everything-claude-code)'s agents (MIT),
from the commit its skill set pins: `python-reviewer` and `typescript-reviewer`. Both are
read-only, with the packaged `reviewer`'s loadout, and start with their language's patterns
skill. They report findings in prose. Their licence is kept beside them and listed in
`NOTICE`; to update them, follow the steps of [vendored sets](#vendored-sets) and read each
changed file again before it stays in `reviewed`.

### Owned paths

`owns` gives every agent of the role owned paths: its `Write`, `Edit`, `MultiEdit` and
`NotebookEdit` calls may change only files under them, and a `PreToolUse` hook refuses the
rest. They are the agent's owned paths when the spawn names none (`spawn_agent`'s
`owned_paths`); a spawn that names some may only narrow the role's, so `owned_paths:
docs/api/v2/` works for a role that owns `docs/api/` and `src/` is refused. The paths are
fixed when the agent is created; a later change to the role file does not reach it, so a
curator created before its role had `owns` stays unrestricted: start a new one.

Only a provider that enforces owned paths (Claude) runs such a role: an agent of it is
refused on any other, including when the role's provider is not available and another would
be chosen.

### Output schemas

`output_schema` names a JSON Schema file (a file name, not a path), looked up in the same
directories as roles, so a project can override a packaged schema too. It is the role's
default when the agent is started or messaged through the MCP tools (`spawn_agent`,
`send_message`); the caller can pass its own `output_schema` or ask for prose with
`freeform: true`. The command line and the dashboard always get prose. The packaged worker,
planner, reviewer, tester and curator roles have compact schemas; the lead and orchestrator
answer in prose.

The schema must be strict enough for both Claude's `--json-schema` and Codex's
`--output-schema`: every property listed in `required`, `additionalProperties: false`, and an
optional value expressed as nullable or as an empty list.

## Skill registry

Skills are routed per agent, so cuadrilla keeps an index of every skill an agent could be given,
outside any agent's always-on context: `<project>/.agents/skills/registry.json` (generated; keep
it out of Git). It is built from these sources, in this order; each skill is a folder holding a
`SKILL.md` in the [Agent Skills](https://agentskills.io/specification) format:

| source | where | trust |
|---|---|---|
| `repo` | `<project>/.claude/skills/<name>/`, `<project>/.agents/skills/<name>/` | `yours` |
| `user` | `~/.claude/skills/<name>/` (`$CLAUDE_CONFIG_DIR/skills/` when set) | `yours` |
| `vendored` | `<project>/.agents/skills/vendor/<set>/`, at any depth | `reviewed` or `unreviewed` |

A vendored set is pinned to a commit and described by `vendor/<set>/vendor.toml`:

```toml
upstream = "https://github.com/example/skill-set.git"
commit = "0123abcd"
license = "MIT"
reviewed = ["brainstorming", "debugging"]  # the skills someone has reviewed

[claude.debugging]                         # Claude-only frontmatter for one skill
argument-hint = "<file>"
```

The skills it lists are `reviewed`; every other skill of the set, and every skill of a set
without the file, is `unreviewed`. Unreviewed skills are never routed to an agent automatically.
A vendored `SKILL.md` keeps to the Agent Skills frontmatter, so that every provider reads it the
same way; a field only Claude Code reads goes in the set's `[claude.<skill>]` table instead.
When the skill is routed to a Claude agent, that table is merged into its frontmatter
([skill routing](#skill-routing)). A table may not set a key of the Agent Skills format
(`name`, `description`, `license`, `compatibility`, `metadata`, `allowed-tools`), which stays
in `SKILL.md`; such a key, a table that is not a table, or one that names no skill of the set
is listed under `problems`.

Each entry of the registry holds:

| field | meaning |
|---|---|
| `name`, `description` | from the frontmatter; `name` must match the skill's folder |
| `tags` | `metadata.tags` (a comma-separated string, the portable form) or a `tags` list |
| `paths` | the file globs the skill applies to: Claude Code's `paths`, a list or a comma-separated string |
| `tokens` | an estimate of the body's size (characters / 4) |
| `file` | the `SKILL.md`, relative to the project (`~/` for user skills) |
| `source` | `kind` (`repo`, `user`, `vendored`); vendored skills add `set`, `upstream` and `commit` |
| `trust` | `yours`, `reviewed` or `unreviewed` |
| `claude_only` | the frontmatter keys outside the Agent Skills format, such as `paths` or `model` |
| `claude_overlay` | a vendored skill's `[claude.<skill>]` table from its set's `vendor.toml`; `{}` for every other skill |

A skill that cannot be read (no frontmatter, invalid YAML, no name or description, a name that
differs from its folder) is left out and listed under `problems` with the reason.

`GET /api/skills?project=` gives a project's registry, read fresh from these sources, with each
skill's usage in the project: how many of its agents it was routed to, and how many times its
agents invoked it.

### Vendored sets

cuadrilla's own repository vendors these sets, for its agents to use:

| set | upstream | skills |
|---|---|---|
| `superpowers` | [obra/superpowers](https://github.com/obra/superpowers) (MIT) | all 15 |
| `anthropic` | [anthropics/skills](https://github.com/anthropics/skills) (Apache 2.0) | `skill-creator` |
| `ecc` | [Everything Claude Code](https://github.com/affaan-m/everything-claude-code) (MIT) | `tdd-workflow`, `security-review`, `verification-loop`, `search-first`, `python-testing`, `python-patterns`, `typescript-patterns`, `e2e-testing` |

Only the skill folders are copied, with their own files: no hooks or plugin manifests, so
superpowers' session hook runs for no agent. Agent definitions are vendored apart, as roles
([vendored agents](#vendored-agents)). Leads get its
`using-superpowers` skill another way ([skill routing](#skill-routing)). Each `vendor.toml` names the pinned commit, the reviewed skills and why
the others were left out: those are for a person to invoke. The licences are kept beside the
skills and listed in `NOTICE`.

To update a set, copy its skill folders from the new commit over the old ones, set `commit`,
carry over the `[claude.<skill>]` moves, and read every changed skill again before it stays in
`reviewed`.

### Skill routing

A sub-agent with a slice starts with only the skills that fit it, at most 8, instead of every
skill. An agent has a slice when `spawn_agent` gives it `owned_paths`, `skills` (names) or
`skill_tags` ([agents.md](agents.md#dependencies-and-results)); every other agent sees every
skill, as before. Its skills are chosen once, when it is created, in this order:

1. skills whose `paths` reach into one of its owned paths (a renderer slice,
   `apps/desktop/src/renderer/`, gets a skill with `paths: "apps/desktop/src/renderer/**"`);
2. skills with one of the given `skill_tags`;
3. the skills the lead named in `skills`.

One copy of each name is used: the user's over the repo's over a vendored one, as Claude Code
orders them. `unreviewed` skills are never routed, and a name that no routable skill has is
refused. Matches past the limit are left out, and the `spawn_agent` reply says which.

On each turn the chosen skills' full text is preloaded into the agent's system prompt
(`--append-system-prompt`; cuadrilla's agents are top-level sessions, so a subagent's
`skills:` field does not apply), and an info event records it with its size against every
skill's: `skills routed: renderer-change (412 of 6,900 tokens)`. For a Claude agent, a
vendored skill with a `[claude.<skill>]` table is preloaded with its frontmatter, the table
merged in, as a `---` block above its text; other providers get its text as it is. With Claude Code, the turn's
`--settings` hide every other skill of the registry: `skillOverrides` set to `"off"` and a
`Skill(skill:<name>)` deny rule for each. Plugin skills ignore `skillOverrides` and are not in
the registry, so a skill to route must be in a repo, user or vendored folder, not a plugin.
Each skill an agent invokes is logged as a `skill` event (not those of Claude Code's own
subagents inside its session). Other providers get the preload but no hiding. A chosen skill
that is no longer in the agent's working directory is left out, and the info event names it.

Every agent of a lead role (`lead: true`) also gets superpowers' `using-superpowers` preloaded
on each turn, in place of the session hook that gives it to every Claude Code session, when its
working directory can route it (a reviewed vendored copy, or a repo or user one). Nothing is
hidden for it, and a lead without a slice still sees every skill; an info event records it:
`skills preloaded for a lead: using-superpowers (745 tokens)`. Workers never get it, routed
or not. A project without the skill preloads nothing.

Every lead also gets `lead-task`, the skill that takes a task from goal to team: it reads the
issue, the knowledge base and memory, sizes the task (one worker for small work, two or three
on paths that do not overlap for large work), splits it into slices with owned paths, done
conditions and contract files, picks a model per slice within the workflow's
[team limits](workflows.md#team-limits), writes the plan and briefs each worker from a
template. It is built into cuadrilla (`services/agentd/src/agentd/lead_skills/lead-task/`), so
a lead has it in any project; a repo, user or reviewed vendored `lead-task` wins over the
built-in one, to tailor it. Built-in skills reach leads only, and are not in a project's
registry.

## What shapes a project's agents

`GET /api/inventory?project=` lists what each harness finds on its own for a project: skills,
instruction files, hooks, MCP servers, built-in tools and roles. It is read from the disk on each
call and never stored, so a file added outside cuadrilla shows up. What an agent
loads of it is still decided by its [loadout](#loadout), and routing uses the
[skill registry](#skill-registry).

It looks in the project's folder, in each repository of a folder of several, in your own folders
(`~/.claude`, `~/.agents`, `~/.codex` and the other harnesses' own) and in the Claude Code plugins
that are on for the project. Folders below a repository's top, such as a package's own
`.claude/skills/`, are not searched. Each entry has its `source` (`repo` with the repository's
name, `user`, `plugin`, or `app` for an MCP server added in cuadrilla), its `file` and `path`, and
`harnesses`, those that read it.

| list | what it holds |
|---|---|
| `skills` | name, description and frontmatter; `files`, every folder that leads to it; `routable`, whether a role can name it (the [registry](#skill-registry) has it); `editable`, whether it is the project's own. A plugin's is named `plugin:skill` |
| `instructions` | `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.claude/rules/`, `.cursor/rules/`, Copilot's instructions and your own ones |
| `hooks` | from each harness's settings: the event, the matcher, what it runs and whether it is `on`. OpenCode has none |
| `mcp_servers` | its command or its URL's host, the names of its variables and headers, and whether it is `on`; `tools` when its configuration names them, else null |
| `tools` | each harness's built-in tools. `all_tools` of a harness is false where its documentation gives no full list |
| `roles` | [roles](#roles), as on the Roles page |
| `warnings` | `same_name`: different skills with one name. `one_harness`: a skill only in one harness's folder, with the harnesses that don't read it (`missing`). `profile`: a skill that sets a dial of the [automation profile](adr/0026-automation-profiles.md#when-a-skill-says-otherwise-679) otherwise than you do, with both values. `connection`: a skill that would have a [connection](mcp.md#what-agents-may-do-with-a-server) used without asking, which has no effect |
| `problems` | files that could not be read, and why |

`GET /api/inventory/skill?project=&path=` gives a listed skill's name, description and text, below
its frontmatter and without tokens of well-known formats (`locked` when it holds one), and the
file's `version`. `GET /api/inventory/instruction?project=&path=` gives a listed instruction file's
text, without such tokens. `POST /api/inventory/skill/save` writes a skill of the project, or a new one
without a `path`, and refuses when the `version` is no longer the file's;
`POST /api/inventory/skill/copy` copies a plugin's skill or one of yours into the project's folder
that the same harnesses read. The desktop app shows it all in Workflows, under
[Skills and tools](../apps/desktop/README.md#skills-and-tools).

A server's arguments, its variable and header values, and the path and login of a URL can hold
secrets, so none of them is listed. A hook's command is, cut when it is long and without tokens
of well-known formats. A server that `~/.claude.json` keeps for one project counts as yours
(`user`). The skill folders and who reads them:

| folder | read by |
|---|---|
| `.claude/skills/` | Claude Code, OpenCode, Cursor, Grok Build, Copilot |
| `.agents/skills/` | Codex, OpenCode, Cursor, Gemini CLI, Antigravity CLI, Copilot; yours in `~/.agents/skills/` also Grok Build |
| `.codex/skills/` | Codex, Cursor |
| `.cursor/skills/`, `.opencode/skills/`, `.gemini/skills/`, `.grok/skills/`, `.factory/skills/` | that harness; yours in `~/.gemini/skills/` also Antigravity CLI |
| `.github/skills/` | Copilot |

## Providers and permissions

A new agent's provider is, first hit wins: `--provider` (or `provider` in `spawn_agent` and
`ask_project_lead`, or the dashboard's choice), the role's `provider`, the project's default
(`cuadrilla project add --provider`, default: the first available provider; changed with
`cuadrilla project provider`). An explicit provider must be available here
(`cuadrilla providers`). When the role's or the project's is not, the agent runs on the first available one
in the order `claude`, `codex`, `opencode`, `cursor`, `gemini`, `agy`, `grok`, `droid`, then the providers of `ORCH_PROVIDERS`; the reply and the
agent's log say so. The orchestrator agent uses the provider chosen before its first message
(`cuadrilla model orchestrator --provider`), else the `provider` of the `orchestrator` role (an
override in `~/.orchestrator/roles/orchestrator.md`), else the first available one; it is fixed
when the agent is first created (by its first message, or by setting its model, effort or
provider), until it is moved with `cuadrilla model orchestrator --provider`. A moved agent
continues its last conversation on the new provider, or starts one there; nothing is carried
over between providers. `cuadrilla chat` always runs Claude Code. All of it, with the
availability check: [providers.md](providers.md).

What agents may do without asking comes from the project's [automation profile](automation.md), in three levels:
read and edit files; edit files and run safe commands (the default); everything but the deny list.
Each program gets the nearest of its own settings, and an action that needs your approval stops
the turn and asks in the Inbox where the program allows that
([providers.md](providers.md#permissions)). OpenCode, Gemini CLI, Antigravity CLI, Grok Build and Factory Droid have
no sandbox unless your own settings turn one on; Codex and Cursor agents always run in theirs.
`cuadrilla spawn --permission <mode>` sets another mode for one agent.

A new agent CLI can be added by implementing the `Provider` protocol
(`src/agentd/providers/base.py`) and registering it in `providers/__init__.py`, or from
outside with `ORCH_PROVIDERS="name=package.module:Class"`; its optional attributes:
[providers.md](providers.md#other-providers).

The building blocks for multi-step pipelines (planning, breakdown, implementation, review,
test) are `--after`, `{{result:…}}`, `--base`, shared worktrees and output schemas; there is
no declarative pipeline layer.

## Dev servers: `.claude/launch.json`

A project with a web front end describes its dev servers in `.claude/launch.json`, in the format
of Claude Code desktop's, so the same file works in both. cuadrilla reads it from the agent's
worktree, so a branch can change it; a project without the file has no dev servers, and the
desktop app shows its chats no Preview tab unless a server runs for them (an agent's view has
`launch_config`: whether its worktree has the file).

```json
{
  "version": "0.0.1",
  "configurations": [
    {
      "name": "web",
      "runtimeExecutable": "npm",
      "runtimeArgs": ["run", "dev", "--", "--port", "${port}"],
      "port": 3000,
      "cwd": "app",
      "env": {"API_URL": "http://localhost:${port}/api"},
      "autoPort": true,
      "url": "http://localhost:${port}"
    }
  ]
}
```

| key | meaning |
|---|---|
| `name` | the server's name, unique in the file |
| `runtimeExecutable`, `runtimeArgs` | the command and its arguments |
| `port` | the port it should get; none: a free one of [the chat's ports](#ports-per-chat) |
| `cwd` | the directory it runs in, relative to the worktree (default: the worktree) |
| `env` | extra environment variables; `PORT` is always set to the port it gets |
| `autoPort` | `true` (the default): another free port, the chat's own first, when `port` is taken; `false`: refuse to start, and say which chat holds it |
| `url` | where it is reached (default `http://localhost:${port}`) |

`${port}` in `runtimeArgs`, `env` and `url` becomes the port the server gets. Each agent's
worktree gets its own server on its own port: a port another dev server of cuadrilla holds or
another program listens on is skipped, so five tasks can run the same configuration side by side.
A server starts when it is asked for, runs in a process group of its own (a turn's end does not
stop it), and stops when its agent is archived or deleted. Its output goes to
`logs/devserver-<agent-id>-<name>.log`.

The service runs the command, with the service's environment, outside the agent's sandbox and
permission prompts: running this file's commands is the feature. Whoever can write a worktree,
an agent included, can start a process this way, as they could with the project's own scripts.

## Run commands

What a project runs to be tried, such as `pnpm dev` in its front end and in its back end. The
desktop app finds them in the project's files, you confirm or edit them in its Settings, and each
chat runs them in its own worktree ([apps/desktop](../apps/desktop/README.md#run-commands),
[ADR 0029](adr/0029-run-commands.md)). They are kept in `orch.db`, never in the repository.

In each repository, the first of these that has something is what it is taken to run:

| found in | the command |
|---|---|
| `.claude/launch.json` | each configuration, with its port |
| `Procfile.dev` | each process |
| `package.json` | the script `dev`, `develop`, `start` or `serve`, with the package manager of `packageManager` or the lockfile |
| `Makefile` | the target `dev`, `run`, `start` or `serve` |
| `manage.py`, or FastAPI or Flask in `pyproject.toml` | the framework's dev server, through `uv` or `poetry` when it has their lockfile |
| `Procfile` | each process but `release` |
| `docker-compose.yml`, `compose.yml` (or `.yaml`) | `docker compose up` |

A command is a line for your shell. `$PORT` in it, and in its environment, is the port it gets: the
one set for it while nothing listens there, else one of the chat's. Over HTTP:
`GET /api/projects/<name>/run-commands`, and `POST` with
`{"commands": [{"repo": "", "name": "web", "command": "pnpm dev", "port": 5173}]}`, or
`{"commands": null}` to find them again.

## Setting up worktrees

A new worktree is a bare checkout. A command per repository makes it ready before an agent works in
it ([ADR 0043](adr/0043-worktree-setup.md)). It is found in the files that Git tracks, and **it doesn't run
until you confirm it**; what you confirm stays when the repository changes, and it may be none. It is kept
in `orch.db`, never in the repository.

| found | the command |
|---|---|
| `pnpm-lock.yaml`, `bun.lock` | `pnpm install --frozen-lockfile`, `bun install --frozen-lockfile` |
| `yarn.lock` | `yarn install --frozen-lockfile`, from Yarn 2 on `yarn install --immutable` |
| `package-lock.json`, `npm-shrinkwrap.json` | `npm ci` |
| `uv.lock`, `poetry.lock`, `Pipfile.lock` | `uv sync`, `poetry install`, `pipenv sync --dev` |
| `Gemfile.lock`, `composer.lock`, `mix.lock` | `bundle install`, `composer install`, `mix deps.get` |
| `go.sum`, `Cargo.lock` | `go mod download`, `cargo fetch --locked` |
| no lockfile, at the top: `package.json` with dependencies, `[tool.uv]` in `pyproject.toml`, or `requirements.txt` where Git ignores `.venv` | an install with that tool |

A part of the repository with a lockfile of its own is set up too, in its directory; those of tests,
fixtures and examples are not.

- **When:** before the first turn that may write files in the worktree, also in one that was removed and
  is brought back, and again once another lockfile is committed there, as after a merge. A planning turn
  or a question sets nothing up.
- **With** the chat's [ports](#ports-per-chat), for 15 minutes at most.
- **When it fails,** only the chat's lead starts there. It gets the last lines and asks you how to go on,
  and the chat is *Waiting on you*. You can have it tried again or skipped.

Over HTTP: `GET /api/projects/<name>/setup`, and `POST` with `{"repo": "", "command": "uv sync"}`
(`""`: none, `null`: find it again); `repo` is `""` in a project that is one repository. Of a chat:
`GET /api/projects/<name>/chats/<id>/setup`, `GET …/setup/output?repo=<name>` for all it printed, and
`POST …/setup` with `{"answer": "retry"}` or `{"answer": "skip"}`.

## Env files in worktrees

Git ignores `.env`, so a new worktree has none. Each repository has a choice of what its new worktrees get
([ADR 0044](adr/0044-env-files.md)), kept in `orch.db` as paths, never as values:

| choice | a new worktree gets |
|---|---|
| `mine`, the default | copies of your env files: those called `.env` or `.env.*` that Git ignores, in every part of the repository, or the ones you tick |
| `own` | files that start from another one: the first of `.env.worktree`, `.env.example`, `.env.sample`, `.env.template`, `.env.dist`, or the one you name. The files of that name in other parts are used too; `.env.local.example` makes an `.env.local` |
| `lead` | what the chat's lead picks: `mine`, unless the task changes the database's schema, its seeds or other shared state. Until it has picked, yours |

- **A `.worktreeinclude`** at the repository's top, in the words of a `.gitignore`, says which ignored files
  are ticked at first. It may name others than env files, such as `config/local.json`.
- **When:** before the setup command, and again when a removed worktree is brought back. What is there already
  stays, whatever changes later: the chat then offers your new file.
- **Never committed:** a file that Git tracks, or doesn't ignore in that worktree, is not written.
- **Ports:** a fixed `PORT`, or one such as `API_PORT`, becomes one of the chat's [ports](#ports-per-chat), and
  so do the `localhost` addresses with that number in all of the chat's env files. A run command that asks for
  a port replaced there gets the new one. `DB_PORT` and the like stay, and so does what comes after the chat's
  ten ports.
- **Values** are in no prompt or database of cuadrilla's, and what a setup command or a check prints of them is
  replaced by `[redacted]` in its log; of a dev server, once it is stopped. Only values of files called `.env` or
  `.env.*` are known. An agent can read the files where it works, and what its tools print is in the chat's
  record ([state.md](state.md)).
- **An agent's changes** to these files go with the worktree: one that is brought back starts from the same files
  again. A worktree from before this gets its files with its next turn, unless it has them.

Over HTTP: `GET /api/projects/<name>/env-files`, and `POST` with `{"repo": "", "mode": "own", "start":
".env.example"}` or `{"repo": "", "files": [".env"]}` (`null`: those that are found). Of a chat:
`GET /api/projects/<name>/chats/<id>/env-files`, and `POST` with `{"repo": "", "mode": "mine"}` or `"own"`,
which changes its worktrees at once; the mode it has takes what changed in your file.

## Ports per chat

Each chat gets ten ports of its own, between 20000 and 31999, the first time an agent of it runs
or a terminal or dev server of it starts. It keeps them until it is archived or deleted; a chat
brought back from the archive gets others. When none are left, a new chat has no `PORT` until
another is archived or deleted. Its agents' turns, its terminals in the desktop app,
`cuadrilla attach` and its dev servers have them in their environment:

| variable | meaning |
|---|---|
| `PORT` | the first port of the range, which many dev servers take by themselves (a dev server of `launch.json`: the port it got) |
| `ORCH_PORTS` | the whole range, such as `20000-20009` |
| `ORCH_CHAT` | the chat's id |
| `ORCH_RUN` | only for a [run command](#run-commands) of the project: its name |

A server that ignores `PORT` still needs its port as an argument, such as `--port $PORT`.

While the dashboard's server runs, it looks every three seconds at what listens on this machine.
A server started from a chat, by an agent or by you, on any port, is listed with the chat, and the
chat gets a line that says which port and who started it; one that stops leaves the list without
a line. A process belongs to the chat whose
`ORCH_CHAT` it or a parent of it has, else to the one whose own worktree it runs in. Ports the
system gives out by itself (from 32768 on Linux, 49152 on macOS) are not listed, except for the
dev servers of `launch.json`: tests and tools use them for a moment. Only your own processes are
looked at.

## Environment variables

| variable | meaning |
|---|---|
| `ORCH_HOME` | state directory (default `~/.orchestrator`) |
| `ORCH_AGENTS_HOME` | the user's agent files across repos (default `~/.agents`); user workflows are in its `workflows/`, user memory in its `memory/` |
| `ORCH_PROVIDERS` | extra providers, `name=package.module:Class`, comma-separated |
| `ORCH_CAPABILITIES` | extra capabilities, `package.module:attribute`, comma-separated ([capabilities.md](capabilities.md#adding-a-capability)) |
| `ORCH_NOTIFY_DELAY` | seconds a notification turn waits to collect results (default 5) |
| `ORCH_DESKTOP_NOTIFICATIONS` | `off` (or `0`, `false`, `no`): no desktop notification by any path; notices are still recorded, with the reason, in `cuadrilla notices` ([desktop.md](desktop.md#notifications-with-click-through)). For CI and manual runs of a checkout |
| `ORCH_KEYCHAIN` | `off`: no keychain, so MCP servers have no [keys](mcp.md#keys). A path: that program in place of the Mac's `security` (tests) |
| `ORCH_AGENT_ID` | set by the runner for every command of an agent's turn: its own agent id. A `cuadrilla` command run there acts as that agent ([capabilities.md](capabilities.md#giving-capabilities-from-agents)) |
| `ORCH_CHAT`, `ORCH_PORTS`, `PORT` | set for what a chat starts: the chat and its ports ([Ports per chat](#ports-per-chat)) |
| `ORCH_TURN_HOME` | set by the runner for an agent's turn: the home of the instance it belongs to. A process with it that works on another home shows no desktop notification |
| `CODEX_HOME` | read for Codex rollout files and `config.toml` (Codex's own variable) |
| `CURSOR_CONFIG_DIR`, `CURSOR_DATA_DIR` | where Cursor's CLI finds its settings and chats, and its data (Cursor's own variables); passed on to turns and to the `orch` MCP server of leads |
| `GEMINI_CLI_HOME` | the folder whose `.gemini` holds Gemini CLI's settings, login and sessions (its own variable); passed on to turns and to the `orch` MCP server of leads |
| `GROK_HOME` | Grok Build's home: its settings, login and sessions (its own variable); a Grok Build agent's turn gets a home of its own, linked to yours; passed on to turns and to the `orch` MCP server of leads |
| `XAI_API_KEY` | Grok Build's API key (its own variable): the login check counts it as a login |
| `FACTORY_HOME_OVERRIDE` | Factory Droid's home, `~/.factory` by default: its settings, MCP servers and sessions (its own variable); a Factory Droid agent's turn gets a home of its own, linked to yours; passed on to turns and to the `orch` MCP server of leads |
| `FACTORY_API_KEY` | Factory Droid's API key (its own variable): the login check counts it as a login |
| `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `OPENCODE_DB` | where opencode finds its config, its data and its database (opencode's own variables); passed on to turns and to the `orch` MCP server of leads |
| `PYWEBVIEW_GUI` | the pywebview backend of `cuadrilla app` on Linux (pywebview's own variable; default Qt) |

The background service (`cuadrilla service install`) keeps only `PATH`, `LANG`, `LC_*`, `ORCH_*`
(not `ORCH_AGENT_ID`, `ORCH_TURN`, `ORCH_CHAT`, `ORCH_PORTS`, `ORCH_TURN_HOME` or
`ORCH_DESKTOP_NOTIFICATIONS`),
`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME` and `OPENCODE_DB` from the
shell it is installed from; run the install
again after changing them. See [desktop.md](desktop.md#background-service).

## Files

The main files under `~/.orchestrator/` (or `$ORCH_HOME`):

| path | contents |
|---|---|
| `orch.db` | the SQLite database: projects, agents, turns, events, settings, budgets, board, decisions, notices |
| `worktrees/<project>/<name>/` | agents' worktrees, and the chats' copies of a folder without Git |
| `snapshots/<project>/<agent-id>/` | the snapshots of such a copy ([concepts.md](concepts.md#folders-without-git)) |
| `workspace/` | the orchestrator's working directory |
| `roles/`, `loadout.toml` | your roles and loadout overrides |
| `backups/` | backups made by `cuadrilla state backup` and `restore` ([state.md](state.md)) |
| `logs/run-<id>/` | per turn: the CLI's output, stderr, `result.md`, `result.json` |
| `logs/web.log` | output of the background service (macOS; emptied at install above 5 MB) |
| `hooks-off/` | agents whose memory hook did not run (see [Loadout](#notes)) |
| `run/web.json` | the running dashboard server: pid, host, port, start time |
| `run/owner-web.json` | the same, of the service that the desktop app started: `cuadrilla decide` leaves approvals to the app while it runs |
| `run/devservers.json` | the running dev servers: agent, name, pid, start by `ps` and by the kernel (Linux), port, URL ([Dev servers](#dev-servers-claudelaunchjson)) |
| `run/app.lock` | held by the open `cuadrilla app` window |
| `run/page-notifier` | touched by a dashboard page that shows notifications |
| `run/app-notifier`, `run/app-notifier.json` | the open native window's pid, start by `ps` and by the kernel (Linux), and notification state |
| `run/app-notify.json` | the launcher's app that may post notifications |
| `run/private/` | readable by you only (0700): a turn's MCP configuration while it runs; OpenCode's files per agent (`agents/<agent-id>/`: the role prompt, the moved config home, the shell wrapper) and Cursor's (its configuration folder), removed with the agent; Gemini CLI's settings and policy for a turn, removed with the turn; Grok Build's home per agent (links to yours, removed with the agent) and its `config.toml` and prompt for a turn, removed with the turn; the directory `opencode models` runs in |
| `run/notices/` | notices the busy database did not take yet (recorded by the next helper or poll) |
| `logs/notices.log` | one line per step of each notification (see `cuadrilla notices`) |
| `run/app-profile/` | the browser profile of `cuadrilla app` in Chromium app mode |
| `run/app-webview/` | the native window's web storage (Linux; macOS WebKit keeps its own) |
