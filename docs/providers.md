# Providers

A *provider* is the coding-agent CLI (the harness) that runs an agent's turns. cuadrilla
supports eight: Claude Code, Codex, OpenCode, Cursor, Gemini CLI, Antigravity CLI, Grok Build and Factory Droid. It checks which of them this machine can
start, and new agents and projects get one of those.

- [Supported harnesses](#supported-harnesses)
  - [Claude Code (`claude`)](#claude-code-claude)
  - [Codex (`codex`)](#codex-codex)
  - [OpenCode (`opencode`)](#opencode-opencode)
    - [Connecting DeepSeek, Grok or a local model](#connecting-deepseek-grok-or-a-local-model)
  - [Cursor (`cursor`)](#cursor-cursor)
  - [Gemini CLI (`gemini`)](#gemini-cli-gemini)
  - [Antigravity CLI (`agy`)](#antigravity-cli-agy)
  - [Which Google CLI](#which-google-cli)
  - [Grok Build (`grok`)](#grok-build-grok)
  - [Factory Droid (`droid`)](#factory-droid-droid)
- [Permissions](#permissions)
  - [The deny list](#the-deny-list)
  - [When an agent needs your approval](#when-an-agent-needs-your-approval)
- [Availability](#availability)
  - [Where the CLI is looked for](#where-the-cli-is-looked-for)
  - [When no provider is available](#when-no-provider-is-available)
  - [What is not checked](#what-is-not-checked)
- [How a provider is chosen](#how-a-provider-is-chosen)
- [A project's default provider](#a-projects-default-provider)
- [Moving an agent to another provider](#moving-an-agent-to-another-provider)
- [Other providers](#other-providers)

## Supported harnesses

| provider | name | CLI |
|---|---|---|
| Claude Code | `claude` | `claude` |
| Codex | `codex` | `codex` |
| OpenCode | `opencode` | `opencode` |
| Cursor | `cursor` | `cursor-agent` |
| Gemini CLI | `gemini` | `gemini` |
| Antigravity CLI | `agy` | `agy` |
| Grok Build | `grok` | `grok` |
| Factory Droid | `droid` | `droid` |

The registry order (`claude`, `codex`, `opencode`, `cursor`, `gemini`, `agy`, `grok`, `droid`, then [other providers](#other-providers)) is the
order in which "the first available one" is chosen. Model and effort are set per provider
([configuration.md](configuration.md#model-and-effort)).

### Claude Code (`claude`)

Anthropic's coding agent CLI, run as `claude -p --output-format stream-json`.

| | |
|---|---|
| efforts | `low`, `medium`, `high`, `xhigh`, `max` |
| cost | reported |
| role prompt | every turn |
| compaction | Claude Code's own `/compact`, with optional instructions |
| loadout | every key but `codex_user_config` and `opencode_user_config` ([configuration.md](configuration.md#loadout)) |
| attribution (when on) | the Claude Code line ([concepts.md](concepts.md#agents-and-roles)) |
| permissions | by the project's [automation profile](#permissions): `--permission-mode acceptEdits`, `--permission-mode auto` or `--dangerously-skip-permissions`; its own modes with `--permission` |

Limits: none listed. `cuadrilla chat` runs only Claude Code.

### Codex (`codex`)

OpenAI's coding agent CLI, run as `codex exec --json`.

| | |
|---|---|
| efforts | `low`, `medium`, `high`, `xhigh` |
| cost | not reported |
| role prompt | first turn of a conversation |
| compaction | a turn with a lowered auto-compaction limit, without instructions |
| loadout | `codex_user_config` only |
| attribution (when on) | the Codex line, in the first turn |
| permissions | the `workspace-write` sandbox at every level of the [profile](#permissions), and `approval_policy="never"`; its other sandbox modes with `--permission` |

Limits:

- reports no cost: budgets do not count its turns
- gets its role prompt and attribution only in the first turn
- compacts without instructions, once its context size is known
- runs commands in its sandbox at every level of the automation profile, and never asks
- of the loadout only `codex_user_config` applies: `tools` and `memory` do not restrict it

Codex names the files it edits without their diffs. cuadrilla makes them for the chat's record
from what each file held when the turn began, or after the turn's last edit of it, so a change a
command made in between shows in the next edit.

### OpenCode (`opencode`)

The open source coding agent CLI, run as `opencode run --format json`, each turn with a
private server of its own (`--standalone`). cuadrilla supports opencode 2.2.3 or later (the
2.x line); it was tested with 2.3.2. An older version, such as a 1.x release, is
`not_installed`.

| | |
|---|---|
| efforts | `low`, `medium`, `high`, `max` |
| cost | reported |
| role prompt | every turn |
| compaction | none: the Compact button and `cuadrilla compact` refuse an opencode agent |
| loadout | `tools`, `mcp`, `setting_sources`, `slash_commands` and `opencode_user_config` ([configuration.md](configuration.md#loadout)) |
| attribution (when on) | the OpenCode line, every turn |
| permissions | by the [profile](#permissions), else `default`: no `--auto`, so every request that would ask is rejected and the turn goes on; `auto`: `--auto` |

Limits:

- asks for an answer schema in the prompt without enforcing it
- cannot compact: opencode compacts on its own, and that is not reported
- reports the context size without a window
- takes no MCP servers added in cuadrilla (`mcp:<name>`) yet, as Codex; a lead's `orch` server it does
- of the loadout `memory`, `tool_search` and `codex_user_config` have no effect
- has no sandbox: only opencode's own tools are held back
- loads the user's global opencode config (providers, plugins, skills, global AGENTS.md); with `opencode_user_config = false` and no `user` in `setting_sources` it is left out, and a provider keyed only there is not available to agents
- with the user's global opencode config left out, runs the agent's commands in bash, not the user's shell
- may report no cost for subscription sign-ins, and misses opencode's title and compaction calls

What else to know:

- **Model and effort.** A model is `provider/model`, as `opencode models` lists it. The list
  is asked outside any project (in a private directory of cuadrilla's), so it shows the models of the user's own logins and global
  config, the same in every process; a model that is not listed, such as one of a provider
  keyed in a project's `opencode.json`, can still be given. The effort becomes the model's
  variant (`provider/model#high`); a model that names a variant keeps its own, and an effort
  without a model is ignored, with a line in the agent's log. A model without that variant
  fails the turn with opencode's error.
- **The answer schema** of a planner, reviewer or tester is asked for at the end of the prompt.
  An answer that is not JSON leaves the structured result empty, and the text is passed on.
- **Configuration.** Each turn's settings go into `OPENCODE_CONFIG_CONTENT`, which opencode
  loads after a project's `opencode.json`, so the project cannot replace them: the permission
  rules, the role prompt as an `instructions` file, the `shell` and the MCP servers, each
  server's entry in full. Its policies go into a private file (`OPENCODE_CONFIG`), which
  loads before the project's config; opencode lets an earlier policy win, so a project cannot
  lift them either. A project's `opencode.json` still adds what the turn does not set, such
  as its own providers, agents, `instructions` (read before the role prompt) or MCP servers
  under other names (with `mcp = strict` those servers are refused). It can also add or
  reconfigure providers for its agents, including where a provider's requests go, as a
  project's settings can for the other harnesses. Without `project` in `setting_sources` the project's opencode config and its
  `AGENTS.md` are left out (unlike Claude Code, where `CLAUDE.md` stays). With
  `opencode_user_config = false` and without `user`, the
  user's global opencode config is moved away for the turn (`XDG_CONFIG_HOME`), and the
  agent's commands get the user's own `XDG_CONFIG_HOME` back, so `git`, `gh` and other tools
  keep their configuration; those commands then run in bash, not the user's shell. Every turn
  denies `question` (nobody answers), opencode's tools that move sessions or manage worktrees,
  and access outside the worktree but for the shared `.git`.
- **The user's global opencode config** applies to agents by default
  (`opencode_user_config = true`), as when the user runs `opencode`: its `opencode.json`
  (custom providers and models), plugins, skills, agents, commands and global `AGENTS.md`,
  and the agent's commands run in the user's shell. The turn's permission rules and policies
  still hold, and with `mcp = strict` the global config's MCP servers are refused. OpenCode's
  skills are allowed even with the packaged roles' `slash_commands = false` and their `tools`
  lists without `Skill`; only `tools = none` denies them. Claude Code and Codex are not affected.
  `opencode_user_config = false` in `~/.orchestrator/loadout.toml` (`[default]` or a role's
  table) leaves it out again for roles without `user` in `setting_sources`: neither its
  `opencode.json` nor its plugins, agents, commands or global `AGENTS.md`, and
  `~/.claude/CLAUDE.md`, which opencode reads when there is no global `AGENTS.md`, is kept
  out too. A provider whose key is set only in the global `opencode.json` is then not
  available to agents; a login made with `opencode auth login` (or `/connect`), and a
  provider's environment variable, still are, and the agent's commands run in bash, not the
  user's shell. A project's own files can only turn the key off
  ([configuration.md](configuration.md#opencode)).
- **MCP servers** added in cuadrilla (`mcp:<name>`) are not carried to opencode agents yet, as
  for Codex; the `orch` MCP server of leads is.
- **The context gauge** shows the size of the conversation without a window. opencode
  compacts on its own when the conversation grows; that is not reported, and the gauge may
  drop without a line in the log.
- **Cost** is opencode's own, in USD, summed over the turn's model steps. Under a
  subscription sign-in it may show `$0.00`; opencode's calls that name a session or compact
  it are not counted, and a stopped turn reports none.
- **Sessions** are kept in the user's own opencode database: marked archived, but listed by
  `opencode session list` and visible in opencode's own UI. `cuadrilla attach` opens one with
  `opencode --session <id>`.
- **Claude in Chrome** is not available; the capability is skipped with a note.

#### Connecting DeepSeek, Grok or a local model

Models of other vendors run through OpenCode: connect the vendor there once, and cuadrilla
offers its models for OpenCode agents.

1. Run `opencode` in a terminal, enter `/connect`, choose the provider and paste its API key.
   DeepSeek's id in OpenCode is `deepseek`. Grok's is `xai`; OpenCode takes its display names
   from [models.dev](https://models.dev), which may list xAI under a newer company name.
   Instead of `/connect`, the key can be in the environment of the process that runs cuadrilla:
   `DEEPSEEK_API_KEY` or `XAI_API_KEY`. A background service does not see a variable that is set
   only in your shell, so prefer `/connect` there.
2. Check with `opencode models`: it lists `deepseek/…` or `xai/…`.
3. If cuadrilla's service is already running, make it ask again: `GET /api/models?refresh=1`, or
   restart it. It keeps the model list it has until then. (`cuadrilla providers --json` always
   shows the current list, but does not refresh the service's.)
4. Give an agent the model, as `opencode models` writes it:

   ```sh
   cuadrilla spawn --project my-app --provider opencode --model deepseek/deepseek-v4-pro "Fix the login"
   ```

OpenCode finds a local Ollama (`http://127.0.0.1:11434`) or LM Studio
(`http://127.0.0.1:1234/v1`) by itself. For one at another address, set its `baseURL` in your
global `opencode.json`, as [OpenCode's documentation](https://opencode.ai/docs/providers/)
describes. The vendor bills its own models, and your prompts and code go to it.

### Cursor (`cursor`)

Cursor's coding agent CLI, run as `cursor-agent -p --output-format stream-json`. Its installer
links it as `agent` and as `cursor-agent`; cuadrilla runs the second name, because the Grok
Build CLI installs an `agent` too. The turn, its flags and its events were read from the
published package 2026.12.15 and Cursor's archived documentation; they have not been tried with
a signed-in CLI yet.

| | |
|---|---|
| efforts | `low`, `medium`, `high`, `xhigh`, `max` |
| cost | not reported |
| role prompt | first turn of a conversation |
| compaction | none: the Compact button and `cuadrilla compact` refuse a Cursor agent |
| loadout | none |
| attribution (when on) | the Cursor line, in the first turn |
| permissions | at every level of the [profile](#permissions) `default`: Cursor's sandbox (`--sandbox enabled`), and a request that would ask for approval is rejected; `force`: `--force`, no sandbox |

Limits:

- reports no cost: budgets do not count its turns
- gets its role prompt and attribution only in the first turn
- cannot compact: Cursor compacts on its own, and that is not reported
- does not report the context size
- asks for an answer schema in the prompt without enforcing it
- takes no MCP servers added in cuadrilla (`mcp:<name>`) yet, as Codex; the `orch` server it does
- of the loadout nothing applies: the user's Cursor rules, MCP servers, plugins and hooks load as in the user's own sessions
- does not run while a team's administrator has headless mode turned off
- shows the prompt in the process list, where other users of the machine may read it

What else to know:

- **Cursor and Grok Build.** Cursor was renamed Grok Build at the end of November 2026, and its
  site now documents another CLI, `grok`, which cuadrilla runs as the [`grok` provider](#grok-build-grok),
  Cursor's successor. This provider is for Cursor's own CLI, whose versions are dates
  (`2026.12.15-…`), and stays while Cursor still ships it. `cursor-agent update --channel grok`
  replaces it with `grok` 2.x: the `cursor` provider is then `not_installed`, its version too old,
  and the `grok` provider runs the new CLI.
- **Headless mode turned off.** A team's administrator can turn off `cursor-agent -p`. A turn
  then fails at once with that reason, before the prompt is sent, and `cuadrilla providers`
  shows Cursor as `unknown` with the same reason. It can still be chosen, because only a turn
  can tell that the mode is on again; the next turn that starts clears the reason.
- **Login.** `cursor-agent login`, or `CURSOR_API_KEY` in the environment. The check does not
  see a key: without a login it shows `unknown`, and `not_logged_in` when there is no key either.
- **Model and effort.** The models are the ones `cursor-agent models` lists for the account. The
  effort becomes a parameter of the model (`gpt-5[effort=high]`); a model that names an effort
  keeps its own, and an effort without a model is ignored, with a line in the agent's log.
- **Configuration.** Each agent has a configuration folder of its own (`CURSOR_CONFIG_DIR`),
  with your `cli-config.json` copied in for each turn. In the `default` mode your own approval
  mode is left out of the copy, so that it cannot lift the sandbox. Your files are not changed.
  `--trust` marks the agent's worktree as trusted in Cursor.
- **The `orch` MCP server** comes as a local plugin, with only the agent's own tools allowed.
  `--approve-mcps` is not used: it would approve a project's MCP servers as well.
- **Sessions** are kept with your own Cursor chats. `cuadrilla attach` opens one with
  `cursor-agent --resume <id>`.
- **The prompt** goes on the command line, as the CLI takes it. One of more than 100,000 bytes,
  or of a single word, goes to its standard input instead.

### Gemini CLI (`gemini`)

Google's coding agent CLI, run as `gemini --output-format stream-json` with the prompt on its
standard input. The turn, its flags and its events were read from the published package 0.74.1
(its documentation and source); they have not been tried with a signed-in CLI yet.

| | |
|---|---|
| efforts | none |
| cost | not reported |
| role prompt | first turn of a conversation |
| compaction | none: the Compact button and `cuadrilla compact` refuse a Gemini CLI agent |
| loadout | none |
| attribution (when on) | the Gemini CLI line, in the first turn |
| permissions | by the [profile](#permissions), else `default`: edits in the worktree and shell commands are allowed, any other request that would ask for approval is rejected; `yolo`: every request is approved. Neither has a sandbox |

Limits:

- works only with a Gemini Code Assist licence or a paid Gemini API or Vertex AI key
- reports no cost: budgets do not count its turns
- takes no effort
- gets its role prompt and attribution only in the first turn
- cannot compact: Gemini CLI compresses on its own, and that is not reported
- does not report the context size
- asks for an answer schema in the prompt without enforcing it
- takes no MCP servers added in cuadrilla (`mcp:<name>`) yet, as Codex; the `orch` server it does
- of the loadout nothing applies: the user's Gemini settings, GEMINI.md files, MCP servers, extensions and hooks load as in the user's own sessions
- has no sandbox unless the user's settings turn one on
- attaches the file that an `@name` in a prompt matches in the worktree
- does not tell a shell command that failed from one that succeeded

What else to know:

- **Who can use it.** Since 18 June 2026 Google serves this CLI only to Gemini Code Assist
  Standard and Enterprise licences and to paid Gemini API and Vertex AI keys. Free, Google AI Pro
  and Google AI Ultra accounts were moved to another CLI, Antigravity CLI
  ([`agy`](#antigravity-cli-agy)). Google also says that Gemini CLI is not tuned for Gemini 4 and later models.
- **Login.** Run `gemini` once and choose one, or set `GEMINI_API_KEY`. The check reads which
  login your Gemini settings or the environment name, and no secret: a key in the environment is
  `available`; a key that may be in the keychain or a `.env` file is `available` with
  `login not checked`; sign-in with Google is `unknown`, because only a turn can tell whether the
  account has a licence; none at all is `not_logged_in`.
- **Model.** The models are the ones `gemini models` lists. Without a login, that is the CLI's
  own list.
- **Configuration.** Your `~/.gemini` is used as it is and not changed. What a turn adds is in a
  private file that is the lowest layer of Gemini CLI's settings
  (`GEMINI_CLI_SYSTEM_DEFAULTS_PATH`) and is removed with the turn; this machine's own system
  defaults are copied into it. `--skip-trust` trusts the agent's worktree for the turn, so the
  project's `.gemini` settings, hooks and MCP servers load.
- **Shell commands** are allowed by a policy of the lowest priority among your own: a rule in
  your `~/.gemini/policies` wins over it.
- **The `orch` MCP server** is in that file too, with only the agent's own tools. If your Gemini
  settings turn on its sandbox, the server runs inside it and may not reach cuadrilla's files.
- **Commands and edits in the chat's record.** Gemini CLI reports a shell command as done
  whatever its exit code, so the record leaves the outcome open unless the output says that it
  failed. It reports an edit without its diff, which cuadrilla makes from the file itself.
- **Sessions** are kept with your own, per folder. `cuadrilla attach` opens one with
  `gemini --resume <id>`.

### Antigravity CLI (`agy`)

Google's coding agent CLI for personal Google accounts, run as
`agy --input-format stream-json --output-format stream-json` with the prompt on its standard
input. The turn, its flags and its events were read from its documentation for version 1.6;
they have not been tried with a signed-in CLI yet.

| | |
|---|---|
| efforts | `low`, `medium`, `high`, `xhigh`, `max` |
| cost | not reported |
| role prompt | first turn of a conversation |
| compaction | none: the Compact button and `cuadrilla compact` refuse an Antigravity CLI agent |
| loadout | none |
| attribution (when on) | the Antigravity CLI line, in the first turn |
| permissions | by the [profile](#permissions), else `default`: edits in the worktree, shell commands, web requests and MCP tools run without asking, and any other action that would ask is skipped; `yolo`: every action is approved. Neither has a sandbox |

Limits:

- cannot reach the `orch` tools: no messages to other agents and no sub-agents, so it is no use as a lead; Antigravity CLI takes MCP servers only from the user's or the worktree's files, which cuadrilla does not change
- reports no cost: budgets do not count its turns
- gets its role prompt and attribution only in the first turn
- cannot compact: Antigravity CLI compacts on its own, and that is not reported
- does not report the context size
- takes no MCP servers added in cuadrilla (`mcp:<name>`)
- of the loadout nothing applies: the user's Antigravity settings, rules, GEMINI.md and AGENTS.md files, MCP servers, plugins and hooks load as in the user's own sessions
- has no sandbox unless the user's settings turn one on
- skips an action its permissions would ask about, and the turn goes on
- does not tell a shell command that failed from one that succeeded

What else to know:

- **Install.** `brew install --cask antigravity-cli`, or Google's install script
  ([antigravity.google/docs/cli](https://antigravity.google/docs/cli/)). Version 1.6 or later.
- **Login.** Run `agy login` once. The check runs `agy login --status`, which tells whether
  you are signed in without starting a turn. Signing in stores the login in the system's
  keychain; a turn of a service running without access to it fails with the CLI's words.
- **Model and effort.** The models are the ones `agy models` lists for your account. Effort is
  passed as `--effort`; a model that takes fewer levels may refuse one.
- **Permissions.** A turn runs in the CLI's `accept-edits` mode with its `toolPermission`
  setting at `always-proceed` (`request-review` in Hands-on) for that turn only (`--settings`,
  never saved), with your own `permissions` rules from `~/.gemini/antigravity-cli/settings.json`
  and the deny list: an action you deny stays denied. A headless turn skips an action that would ask, says so on its error
  output and goes on.
- **Answer schemas** are given to the CLI (`--json-schema`), which enforces them.
- **Configuration.** Your `~/.gemini` is used as it is and not changed. Every turn sets
  `AGY_CLI_DISABLE_AUTO_UPDATE`, so the CLI does not update itself while agents run.
- **No `orch` server.** Antigravity CLI reads MCP servers only from
  `~/.gemini/config/mcp_config.json` and the worktree's `.agents/mcp_config.json`, and a turn
  cannot add one any other way. An Antigravity CLI agent therefore works alone: it answers its
  task, and its answer reaches the lead or chat as every agent's does, but it cannot message
  another agent or start one.
- **Conversations** are kept with your own. `cuadrilla attach` opens one with
  `agy --conversation <id>`. A conversation the CLI no longer has goes on from the chat's
  summary.

- **Commands and edits in the chat's record.** Antigravity CLI reports a shell command as done
  without its exit code, so the record leaves the outcome open. It reports an edit without its
  diff, which cuadrilla makes from the file itself. The names and arguments of its tools were
  read from its documentation and the published 1.6.3.

### Which Google CLI

Google serves its two coding CLIs to different accounts:

| your Google account | CLI | provider |
|---|---|---|
| a personal account: free, Google AI Pro or Google AI Ultra | Antigravity CLI | `agy` |
| a Gemini Code Assist Standard or Enterprise licence | Gemini CLI | `gemini` |
| a paid Gemini API key or a Vertex AI project | Gemini CLI | `gemini` |

Antigravity CLI can also use a Gemini API key (its `modelProvider` setting with
`GEMINI_API_KEY`); with a key, either works. `cuadrilla providers` shows which of the two this
machine can run.

### Grok Build (`grok`)

Grok Build's coding agent CLI, run as `grok --prompt-file <file> --output-format
streaming-json`. Cursor became Grok Build at the end of November 2026, and `grok` (2.x) runs
Cursor's agent harness: it is the successor of [Cursor's own CLI](#cursor-cursor). The turn,
its flags and its events were read from Grok Build's documentation and from the reference the
published binary 2.0.25 carries; they have not been tried with a signed-in CLI yet.

| | |
|---|---|
| efforts | `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` |
| cost | reported |
| role prompt | first turn of a conversation |
| compaction | none: the Compact button and `cuadrilla compact` refuse a Grok Build agent |
| loadout | none |
| attribution (when on) | the Grok Build line, in the first turn |
| permissions | by the [profile](#permissions), else `default`: reads, shell commands, edits in the worktree and the `orch` tools are allowed, any other request is refused without asking (`--permission-mode dontAsk`); `always-approve`: every request is approved (`--always-approve`). Neither has a sandbox |

Limits:

- reports a cost only when xAI reports a complete one (an API key's turns): budgets do not count the others
- gets its role prompt and attribution only in the first turn
- cannot compact: Grok Build compacts on its own, and that is not reported
- does not report the context size
- asks for an answer schema in the prompt without enforcing it
- takes no MCP servers added in cuadrilla (`mcp:<name>`) yet, as Codex; the `orch` server it does
- of the loadout nothing applies: the user's Grok settings, rules, AGENTS.md files, MCP servers, plugins and hooks load as in the user's own sessions
- has no sandbox unless the user's settings turn one on
- does not run while a team's administrator has headless mode turned off

What else to know:

- **Login.** `grok login` (in a browser, or `grok login --device-auth`), or `XAI_API_KEY` in the
  environment. There is no command that tells: the check looks whether `auth.json` is in your
  Grok home (`~/.grok`, or `GROK_HOME`) or the key is set, and reads neither. A login that a
  team's administrator or an expired sign-in refuses shows only in a turn.
- **Cost.** A turn's last line carries the cost when xAI reported all of it, which it does for
  API-key turns today; a signed-in account's turns often have none.
- **Model and effort.** The models are the ones `grok models` lists; its lines are not
  documented, so a model the list misses can still be named. The effort is `--effort`; a model
  takes only the levels its own menu offers.
- **Configuration.** Each agent has a Grok home of its own (`GROK_HOME`), because Grok Build takes
  MCP servers from its `config.toml` only. For each turn it holds your `config.toml` with the
  `orch` server added; everything else in it is a link to your own Grok home, so your login,
  settings and sessions are used as they are. Your files are not changed. Whether Grok Build
  keeps the linked `auth.json` a link when it renews a sign-in has not been seen yet.
  `--trust` trusts the agent's worktree, so the project's Grok settings and AGENTS.md files load.
- **Permissions.** In the `default` mode the turn runs in Grok Build's `dontAsk` mode with
  `--allow` rules for reads (`Read`, `Grep`), shell commands (`Bash`), edits in the worktree and
  the shared git folder (`Edit(…/**)`, `Write(…/**)`) and the agent's `orch` tools
  (`MCPTool(orch__…)`). Your own deny rules still apply.
- **Commands and edits in the chat's record.** The exit code of a shell command is read from the
  call's output; without one, as for a command left running, the record leaves the outcome open.
  cuadrilla takes from an edit only the path of its file (for a patch, the files the call
  reports), and makes the diff from the files themselves.
- **Headless mode turned off.** A team's administrator can turn off headless runs; a turn then
  fails with that reason before the prompt is sent.
- **Sessions** are kept with your own (`~/.grok/sessions`). A new conversation gets its session
  id up front (`--session-id`), so a turn that failed can still be resumed. `cuadrilla attach`
  opens one with `grok --resume <id>`.
- **The prompt** is in a private file (`--prompt-file`, with `--verbatim`), removed with the
  turn: it is not in the process list, and it has no size limit.

### Factory Droid (`droid`)

Factory's coding agent CLI, run as `droid exec -f <file> -o stream-json`. Its flags and
autonomy levels come from Factory's documentation. The fields of its stream, its words when it
stops for want of autonomy and `FACTORY_HOME_OVERRIDE` come from the published binary 1.42.0.
None of it has been tried with a signed-in CLI yet.

| | |
|---|---|
| efforts | `off`, `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `dynamic` |
| cost | not reported |
| role prompt | every turn |
| compaction | none: the Compact button and `cuadrilla compact` refuse a Factory Droid agent |
| loadout | none |
| attribution (when on) | the Factory Droid line |
| permissions | by the [profile](#permissions), else `--auto medium`; its own levels with `--permission low`, `medium` or `high` |

Limits:

- reports Factory credits, not a cost: budgets do not count its turns
- cannot compact: Droid compacts on its own, and that is not reported
- does not report the context size
- asks for an answer schema in the prompt without enforcing it
- takes no MCP servers added in cuadrilla (`mcp:<name>`) yet, as Codex; the `orch` server it does
- of the loadout nothing applies: the user's Droid settings, AGENTS.md files, MCP servers, skills and hooks load as in the user's own sessions
- stays at autonomy `medium` on Autopilot: its rules cannot block all of the deny list
- has no sandbox unless the user's settings turn one on

What else to know:

- **Login.** `droid` signs you in on its first interactive start, or set `FACTORY_API_KEY`. The
  check counts the key as a login. A sign-in may be kept in the keychain, which isn't read, so
  without the key the status is `unknown`.
- **Model and effort.** The picker offers a few of the models Factory lists; any model id that
  `droid exec --help` names works (`-m`). The effort is `-r`; a model takes only its own levels.
- **Configuration.** Droid takes MCP servers only from `mcp.json` in its home (`~/.factory`) and
  in the project. So each agent has a Factory home of its own (`FACTORY_HOME_OVERRIDE`). For each
  turn it holds your `mcp.json` with the `orch` server added. Everything else in it is a link to
  your own Factory home, so your login, settings and sessions are used as they are, and your files
  aren't changed.
- **Permissions.** See [Permissions](#permissions). The deny list goes in as `block` rules of a
  `--settings` file for the turn, and a command you allowed in the chat as an `allow` rule.
- **Commands and edits in the chat's record.** Droid doesn't report a command's exit code, so the
  record leaves the outcome of a command that ran open. cuadrilla takes from an edit only the path
  of its file, and makes the diff from the files themselves.
- **Sessions** are kept with your own (`~/.factory/sessions`). A later turn continues one with
  `-s <id>`, and `cuadrilla attach` opens it with `droid --resume <id>`.
- **The prompt and the role prompt** are private files, removed with the turn, so they aren't in
  the process list.

More on these: [agents.md](agents.md#context-and-compaction),
[architecture.md](architecture.md#platform-support-and-limitations).
`cuadrilla providers --json` lists the same limits for each provider.

### Checklists

An agent's checklist is the task list, todos or plan its own program keeps
([the API](usage.md#dashboard)):

| provider | the checklist comes from |
|---|---|
| Claude Code | its task tools (`TaskCreate`, `TaskUpdate`), or `TodoWrite` |
| Codex | its plan. Codex does not report which step it is on: the first one that is not completed is shown as in progress while the turn runs |
| OpenCode | `todowrite`, which 2.3.2 has behind its `todo` flag |
| Cursor | its todos |
| Gemini CLI | `write_todos`, which 0.74.1 offers to Gemini 2 models only |
| Grok Build | its plan |
| Factory Droid | none is reported |
| Antigravity CLI | none is reported |

An agent that keeps no list, by its program or by its own choice, is shown its lead's plan
instead: the entries under the plan's `## Team`. Claude Code offers its task tools to current
models only when asked to, so cuadrilla adds `TaskCreate`, `TaskUpdate` and `TaskList` to the
`tools` of every agent (not to `none`). The formats of Claude Code's tools were read from
2.1.330 and those of the other programs from their published packages or source; no signed-in
run was tried.

## Permissions

What an agent may do without asking comes from its project's or its chat's
[automation profile](automation.md), which has three levels. It is the only setting of a profile
that depends on the program: commits, pushes, pull requests, merges and the checks of *done means*
are cuadrilla's own work. (Claude Code also runs the project's `checks` as its turn ends, so that a
failure goes back in the same turn.) Each program gets the
nearest of its own settings ([ADR 0028](adr/0028-permissions-per-harness.md)):

| program | Read and edit files (Hands-on) | Edit files and run safe commands (Review) | Everything but the deny list (Autopilot) |
|---|---|---|---|
| Claude Code | `--permission-mode acceptEdits` | `--permission-mode auto`, whose own check decides what is safe | `--dangerously-skip-permissions` |
| Codex | `workspace-write` sandbox, never asks | the same | the same |
| OpenCode | shell commands ask | shell commands run | `--auto` |
| Cursor | `--sandbox enabled` | the same | the same |
| Gemini CLI | `--approval-mode auto_edit`; shell commands ask | and a policy that allows shell commands | `--approval-mode yolo` |
| Antigravity CLI | `toolPermission: request-review`; shell commands are skipped | `toolPermission: always-proceed` | the same |
| Grok Build | `dontAsk`, no rule for shell commands | and a rule that allows them | `--always-approve` |
| Factory Droid | `--auto low` | `--auto medium` | the same |

A program goes past its own approvals only where its deny rules still hold. Where they don't
reach far enough, the program keeps its sandbox or its narrower mode, and Autopilot adds nothing.

What does not match, by program:

- **Codex** can't edit without running commands: in Hands-on it runs them in its sandbox without
  asking. The sandbox has no network and doesn't write outside the worktree.
- **Cursor** also runs commands in its sandbox in Hands-on. Its deny rules name a command, not
  its arguments.
- **OpenCode, Gemini CLI, Antigravity CLI and Grok Build** don't tell a safe command from another:
  from Review on they run every command that the deny list leaves.
- **Antigravity CLI, Grok Build, Cursor and Codex** don't report what they refuse in a way that
  cuadrilla can turn into a question: the turn goes on without it.
- **Factory Droid** has rules that match the first words of a command, with no wildcard between
  them. They block `git push --force`, but not `git push origin --force` or `rm -rf /`. Its
  `--auto high` allows forced pushes, so Autopilot keeps `medium`, which refuses them by itself
  (by Factory's documentation; not yet seen in a run). Droid's `medium` runs builds, tests,
  commits and pushes, and decides by itself what else is safe: the spellings its rules miss are
  left to that judgement.

The level is read as a turn starts; in a workflow with steps, as the step starts, for every turn
of it. `cuadrilla spawn --permission <mode>` sets one agent's mode whatever the profile says; the deny
list goes with it. An agent in plan review runs in plan mode.

### The deny list

These are refused at every level, and no chat or skill can change that:

- another user's rights: `sudo`, `doas`, `su`;
- rewriting or deleting what is on the remote: `git push` with `--force`, `-f`, `--mirror`,
  `--delete`, `-d` or a `+branch`. `--force-with-lease` is allowed;
- `gh repo delete` and `gh repo archive`;
- publishing a package: `npm`, `pnpm`, `yarn`, `bun`, `cargo` and `uv publish`, `twine upload`,
  `gem push`;
- deleting `/` or your home folder by name, and formatting or overwriting a disk.

Claude Code, OpenCode, Gemini CLI, Antigravity CLI and Grok Build get all of it (Antigravity CLI doesn't
document whether it holds in its freest mode, so it never runs in that one). Cursor gets the
commands without arguments, and Codex none: their sandboxes stay on instead. Factory Droid gets
the patterns that a command's first words can match (`sudo`, `git push --force`, `npm publish`,
...), and stays at `--auto medium`, which by Factory's documentation refuses forced pushes and
`sudo` by itself. The list looks at
the command an agent runs, in its usual spelling. It doesn't see a script that does one of these
things, and it misses other spellings: `rm -rf /*`, `git push origin :branch`, flags run together
as in `-uf`, or a call through `bash -c`. It guards against accidents and is no sandbox.

### When an agent needs your approval

Agents run with nobody at the terminal. When Claude Code, OpenCode or Gemini CLI would ask, or
Factory Droid stops at an action above its level, the turn stops and the Inbox asks you, with the
command, file or page:

- **Allow it in this chat**: the agent does it and goes on. The same request doesn't ask again in
  that chat: the same command, or any change to the same file. OpenCode and Gemini CLI look at each
  command of a list (`a && b`) by itself, so each of them is allowed.
- **Don't allow it**: the agent goes on without it. Any other answer refuses too, and the agent
  gets your words.

A workflow's step waits meanwhile. The answer is yours to give. When the desktop app started the
service, it takes the answer, and the answer for a workflow's step, only with a secret that the app
holds and agents never get, so answer in the app: the browser dashboard is refused there. A
service you started yourself can't tell. `cuadrilla decide` refuses both answers while the app's
service runs, and says to answer in the app. Without that service it refuses inside an agent's turn
only. Either way it is no sandbox: agents run as you and can write the state's files
([ADR 0028](adr/0028-permissions-per-harness.md)). [Overnight mode](overnight.md) answers *Don't allow it*, so it never raises what agents may
do. OpenCode and Gemini CLI ask this way for shell commands only. Factory Droid asks about the
call it stopped at. A command you allow there may also run with more arguments after it: Droid's
rules match the first words of a command.

## Availability

`cuadrilla providers` checks every provider now and prints one line each. `*` marks the
default: the first available one, which a new project gets. For example:

```
  NAME    STATUS         VERSION     CAPABILITIES  REASON
* claude  available      2.4.1       chrome        found on PATH; login not checked
  codex   not_installed  -           -             `codex` was not found on PATH or in the usual install locations

A background service or launcher keeps the PATH of its install: after installing a CLI, run `cuadrilla service install` or `cuadrilla app install` again.
```

The line below the table appears only when a provider is `not_installed`, and not with
`--json`. `CAPABILITIES` lists the [capabilities](capabilities.md) the provider supports (`-`:
none); an agent on a provider that does not support one skips it.

`cuadrilla providers --json` adds each provider's label, description, efforts, features,
limits and models (each with its `vendor`, such as `deepseek`; `null` when the CLI does not
say), and `capabilities`, the names of the capabilities it supports. The dashboard shows the same in every provider choice: one that is not
available is disabled, with the reason as its tooltip, and when the provider that would apply
is not available a hint says so, with a **Check again** button that checks once more. The JSON API: `GET /api/providers` (`?refresh=1` checks again), and `GET /api/models` for the models of every provider that can be
chosen as one list ([usage.md](usage.md)).

| status | meaning | can be chosen |
|---|---|---|
| `available` | the CLI was found and answered `--version` | yes |
| `not_installed` | the CLI was not found, its `#!` interpreter (such as `node`) is missing, it could not be started, or its version is older than the provider's `min_version` (opencode: 2.2.3, Cursor: 2026.1, Gemini CLI: 0.74, Grok Build: 2.0) | no |
| `not_logged_in` | the provider's own login check failed; opencode has one, where only a failing `opencode auth list` counts, and Cursor, where `cursor-agent status` shows no login and no key is set, and Gemini CLI, where neither its settings nor the environment name a login, and Grok Build, where neither its `auth.json` nor `XAI_API_KEY` is there | no |
| `unknown` | the CLI was found but `--version` failed or did not answer within 5 seconds, the provider names no CLI, opencode's `opencode auth list` lists no login, Cursor has a key but no login or had its headless mode turned off, Gemini CLI is set to sign in with Google, Factory Droid has no `FACTORY_API_KEY` (its sign-in isn't checked), or the check has not run yet | yes |

`unknown` can be chosen: the check could not tell, and the turn shows whether the CLI works.

The check runs only `<cli> --version`, with a 5-second timeout; for opencode also
`opencode auth list --standalone --format json`, which lists the connected providers by name
and never a secret, and for Cursor `cursor-agent status --format json`. It runs no agent turn
and reads no credentials, and it makes no network request but for Cursor's: when logged in,
`cursor-agent status` asks Cursor for the account's name, which cuadrilla does not keep. Gemini
CLI has no command for it: the check reads which login its `settings.json` names and which of its
variables are set. Grok Build has none either: the check looks whether its `auth.json` is
there or `XAI_API_KEY` is set, and reads neither.
With `--json` (and in the dashboard) an available CLI is also asked for its models: Claude Code
reads them without a model request, Codex with `codex debug models`, opencode with
`opencode models` (without fetching its catalogue, and outside any project): the models of
the providers it has credentials for, plus its free ones; Cursor with `cursor-agent models`,
which asks Cursor's service; Gemini CLI with `gemini models`, which may refresh its login; Grok Build with `grok
models`, which asks xAI's service. Each process keeps the availability for 5 minutes, and `cuadrilla providers`
always checks again. It keeps a complete model list until it is asked to check again
(**Check again**, `?refresh=1`) or ends; an empty or stand-in list is asked for again after
10 minutes. Each process checks with its own `PATH`: what `cuadrilla providers` finds
in a terminal can differ from what the background service sees, and the dashboard shows the
service's view.

### Where the CLI is looked for

First on `PATH`, then in these directories, in this order, where they exist:

```
~/.local/bin
/opt/homebrew/bin
/usr/local/bin
~/.npm-global/bin
~/.volta/bin
~/.bun/bin
```

The reason says which: `found on PATH`, or `found in ~/.npm-global/bin, not on PATH`. Every
CLI cuadrilla starts (turns, `cuadrilla attach`, `cuadrilla chat`, the model lists) gets these
directories appended to its `PATH`, so that a `#!/usr/bin/env node` script finds `node` next to
it.

A background service or launcher keeps the `PATH` of the shell it was installed from
([desktop.md](desktop.md#background-service)). A CLI installed in one of the directories above
is found anyway. After installing a CLI anywhere else, run `cuadrilla service install` or
`cuadrilla app install` again, then check with `cuadrilla providers`.

A turn whose CLI is missing fails with that reason, and `cuadrilla attach` and `cuadrilla chat`
refuse with it; these errors, like the refusal of a provider that is not available, end with
"`cuadrilla providers` says more".

### When no provider is available

An error that says no provider is available, or that a provider is not, gives each one's
status and reason. What to do:

1. Install a CLI (Claude Code, Codex, OpenCode, Cursor, Gemini CLI or Grok Build, as its own documentation describes) and log
   in with it in a terminal.
2. Run `cuadrilla providers`. It should show the CLI as `available`. If it shows
   `not_installed`, put the CLI's directory on `PATH` or install it into one of the
   [usual directories](#where-the-cli-is-looked-for); a `#!` interpreter it names (such as
   `node`) must be found too.
3. If the dashboard runs as a background service or from the launcher, run
   `cuadrilla service install` or `cuadrilla app install` again, so that it picks up the new
   `PATH`. Then use the dashboard's **Check again** button, or wait up to 5 minutes for the
   next check.

### What is not checked

Claude Code's and Codex's login is not checked: no check is known that is both offline and
free of prompts. opencode's is checked with `opencode auth list`, which lists the providers
connected with `/connect` in opencode or by an environment variable. It does not see a provider
whose key is in an opencode config file, and opencode's free models need no login, so a list
without any login leaves opencode `unknown`, which can be chosen. An `available` CLI that is not logged in, has no access to the model or cannot reach its service
still fails at its first turn, with the CLI's own error in the agent's log. Log in with the
CLI itself, in a terminal.

## How a provider is chosen

For a new agent, the first that applies:

1. **Explicit**: `cuadrilla spawn --provider`, `cuadrilla ask --provider` (a new lead), the
   `provider` of the MCP tools, or the dashboard's choice. It must be available, or the request
   is refused with the reason and the available alternatives:
   ``codex is not available: not installed (…). Available: claude. `cuadrilla providers` says more``.
2. **The role's** `provider` (role frontmatter, [configuration.md](configuration.md#roles)).
3. **The project's default** ([below](#a-projects-default-provider)).

When the provider from 2 or 3 is not available, the agent runs on the first available one in
registry order. So does the Maestro when nothing names its provider and `claude` is not
available (the note then calls `claude` "the first supported provider"). Such a fallback is
reported in the reply: a `note: …` line on the command line (`cuadrilla spawn`, `cuadrilla ask`,
`cuadrilla model`, `cuadrilla board dispatch`) and a `note` in the MCP and JSON replies. The
dashboard shows it as a message after a message to an agent (which may create a lead or the
Maestro), after adding a project and after starting an agent. When the dashboard creates the
Maestro by setting its model or effort, or a lead by a dispatch from its board, it shows no
message.

The agent's log has the note when the process that created the agent also sends its first
message, as for `cuadrilla spawn`, `cuadrilla ask`, the MCP tools, board dispatch and any
message from the dashboard. A Maestro created by a setting in one process
(`cuadrilla model orchestrator --effort high`) whose first message comes from another (the
dashboard) has no such log entry: only that command's `note: …` line reported the fallback.

When no provider is available, the agent is not created, and the error lists each provider's
reason ([below](#when-no-provider-is-available)).

**The orchestrator (Maestro)** is created by its first message, or by setting its model,
effort or provider. Its provider is the one chosen before that
(`cuadrilla model orchestrator --provider codex`, or the dashboard's setup panel), else the
`provider` of the `orchestrator` role (an override in `~/.orchestrator/roles/orchestrator.md`),
else the first available one. With none available it is created anyway, and its first turn
fails with the reason. After that it keeps its provider until it is
[moved](#moving-an-agent-to-another-provider).

**A project lead** is created by its first message too, on `cuadrilla ask --provider` or
`ask_project_lead`'s `provider`, else as any agent (2 and 3); the dashboard's lead
conversation and board dispatch name none. An existing lead keeps its provider until it is
moved; a request that names another one gets a note that says so.

A role's `model`, `effort` and `advisor` apply only to agents of the role's own provider (or to
every agent when the role names no provider): a Claude model name means nothing to Codex.

## A project's default provider

`cuadrilla project add --provider` sets it; without it the project gets the first available
provider, and the output names it (`provider: claude`). An explicit `--provider` must be
available. When none is, the project is still registered, on `claude`, with a note.

```sh
cuadrilla project provider my-app codex
# my-app: new agents run on codex
# note: 2 existing agent(s) keep their provider (lead-1c2d, fix-login-3f2a); new agents run on codex
```

The new default must be available. Existing agents keep theirs; move one as described below.
The same change: the dashboard's settings for the project, the MCP tool `set_project_provider`
(top-level orchestrator only), and `POST /api/projects/<name>/provider`.

If a project's default stops being available (the CLI is removed), its new agents run on the
first available provider, with a note, until it is back.

## Moving an agent to another provider

```sh
cuadrilla model fix-login-3f2a --provider codex
cuadrilla model orchestrator --provider codex --yes
```

In the dashboard: the `provider` select next to the agent's model and effort drop-downs, the
Maestro's included.

A conversation does not move from one CLI to another, but cuadrilla remembers an agent's last
conversation on each provider. The first move to a provider starts a new conversation there,
which knows nothing of the agent's conversations elsewhere: give it what it needs in the next
message. The conversation on the provider it left is kept, and moving back continues it; a
later move to a provider the agent has run on before continues that provider's conversation
the same way. Nothing is carried over from one provider's conversation to another's.

- **Stays:** the agent's id, role, worktree, branch, board items, sub-agents, its log and its
  last conversation on each provider.
- **Cleared on every move:** the agent's own model and effort (they named the old provider's
  models; the tier settings of the new provider apply until it gets its own again).
- **Logged:** the agent's log notes the move, and whether the next message continues the
  earlier conversation on the new provider or starts a new one.

It is refused while the agent has a running or queued turn (stop it or wait), and when the new
provider is not available. Moving to the same provider changes nothing. An agent with a
conversation is moved only after a confirmation, which says whether the next message
continues an earlier conversation on the new provider or starts a new one: `cuadrilla model`
asks (refusing exits with code 1, `--yes` skips the question), the dashboard asks, and the
JSON API answers `{"confirm": "…"}` until the request is repeated with `"confirm": true`. The Maestro before
its first message has no conversation: choosing its provider creates it on that one.

There is no MCP tool to move an agent.

### When a conversation's session is gone

The CLIs keep their session files themselves, and not for ever: Claude Code deletes them after
30 days by default. cuadrilla keeps its own record of every chat. When the CLI no longer has
the session of an agent, the agent's next turn starts a new one from a summary of that record
(the first message and the latest turns, about 6,000 tokens at most; no model is asked for it),
and a line in the chat says so. The agent's log and record go on as before.

- **Claude Code** answers that it has no such session; the turn then runs again in a new one.
- **Codex**, **Cursor** and **Grok Build**: cuadrilla looks for the session's file before the turn, and for Codex
  reads the CLI's error too.
- **Gemini CLI**, which also deletes sessions after 30 days by default, stops with an error; the
  turn then runs again in a new one.
- **OpenCode** starts a missing session anew, empty and without a word, so cuadrilla looks for it
  in OpenCode's database before the turn.

Where cuadrilla cannot tell (the files are not where it looks), it resumes as usual, and the
CLI decides what happens. A compaction of a conversation that is gone fails with the CLI's
error; the next message goes on from the summary.

## Other providers

`ORCH_PROVIDERS="name=package.module:Class,…"` registers more providers after the built-in
ones ([configuration.md](configuration.md#environment-variables)). A provider implements the
protocol in `src/agentd/providers/base.py`. Its self-description is optional:

| attribute | what | without it |
|---|---|---|
| `label` | the name people read | the provider's name |
| `description` | one line on what it is | empty |
| `executable` | the CLI's command name, for the availability check | not checked: `unknown`, which can be chosen |
| `version_args` | what the check runs | `--version` |
| `login_args` | a command that exits non-zero when not logged in; offline, never prompting | the login is not checked |
| `logged_in` | reads the output of `login_args`: `True` logged in, `False` not, a text: none listed but a login it does not list may work (`unknown`, the text its reason), `None` cannot tell. Without `login_args` it gets an empty text and reads the CLI's settings itself | the exit code alone decides |
| `failure` | why a turn that ended without a result failed, read from the CLI's stderr | the end of the stderr |
| `reports_cost` | whether its turns report a cost | not said |
| `role_prompt` | `every_turn` or `first_turn` | not said |
| `limits` | what it does not support, one phrase each | none listed |
| `model_vendor` | who its models come from, for those that `models()` lists without a vendor of their own | not said |
| `min_version` | the oldest CLI version it supports, such as `(2, 2, 3)`; an older one is `not_installed` | any version |
| `reports_context` | whether it reports the context size | not said |
| `cache_effect` | what a model or effort switch does to the prompt cache: `{"model": …, "effort": …}`, each `restarts`, `may restart` or `keeps` | `may restart` |
| `quick_turn` | the cheap model (or what finds one the account has), effort and permission mode of a small question of cuadrilla's own, such as a [chat's title](configuration.md#chat-titles) (`providers/base.py`, `QuickTurn`) | its chats keep their first line as the title |
| `config_env` | the variables that point its CLI at its configuration, carried into the background service | none |
| `carries_mcp_servers` | whether its turns get the [MCP servers](mcp.md) added in cuadrilla | no |
| `credit` | its agents' attribution section: `link`, the CLI credited after cuadrilla in a pull request description, and `trailer_rule`, how a commit's trailer names cuadrilla (`providers/kit.py`, `Credit`) | no attribution section |

A session that no longer exists ([above](#when-a-conversations-session-is-gone)) is told by
`session_gone(agent)`, before a turn, or `lost_session(error)`, from a failed one. A provider with
`resumes = False` cannot continue a session at all: every turn after an agent's first starts from
the summary.

Compaction (`compact_prompt`) and the context size (`context_after`) are optional too: a
provider without `compact_prompt` cannot compact.
