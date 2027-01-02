# Agents in detail

- [MCP tools](#mcp-tools)
- [Turns and the queue](#turns-and-the-queue)
- [Dependencies and results](#dependencies-and-results)
- [Notifications](#notifications)
- [Task board](#task-board)
- [Decisions](#decisions)
- [Archiving](#archiving)
- [Context and compaction](#context-and-compaction)
- [Tokens and cost](#tokens-and-cost)

A *turn* is one prompt and the agent's answer, stored as a run with a run id. A *lead role* is
a role with `lead: true`: the orchestrator and the project leads.

## MCP tools

Every agent gets the `orch` MCP server. An agent whose role is not a lead role sees only its
three messaging tools (`post_message`, `read_inbox`, `list_team`) and `memory_read`, and its
provider allows only those; so does an agent the server cannot find. The CLI of each agent, and `cuadrilla chat`, start it
as `<python> -m agentd.mcp_server` with the tool's own Python, never through the command
(`cuadrilla mcp serve` runs the same server by hand; there is no need to). An agent's own id reaches the server in
`ORCH_AGENT_ID`: agents it starts become its children, and a project lead is confined to its
own project. The orchestrator (and the interactive `cuadrilla chat` session, which has no agent id)
can act on every project.

| tool | purpose |
|---|---|
| `list_projects()` | projects with their number of agents |
| `add_project(path, name, default_provider)` | register a repository; `default_provider` must be available (default: the first available one) (orchestrator only) |
| `set_project_provider(project, provider)` | the provider of a project's new agents; it must be available, existing agents keep theirs (orchestrator only) |
| `remove_project(project, confirm)` | unregister a project with its settings, budget, board items, decisions and messages; archived agents with safe work deleted only with `confirm`: their ids, as the first reply names them (orchestrator only) |
| `list_roles(project)` | roles available, with `lead` and `worktree` flags |
| `spawn_agent(task, project, name, role, provider, model, effort, worktree, share_worktree_with, base, after, output_schema, freeform, notify, capabilities, owned_paths, skills, skill_tags, plan, workflow, purpose)` | start an agent; returns at once; `name` and `purpose`: the job in 2 to 4 plain words, and one line on what it is for ([Names](#names)); `plan`: it plans first and you review the plan ([plans.md](plans.md)); `workflow`: a lead's ([workflows.md](workflows.md#choosing-a-workflow)) |
| `make_agent(instructions, task, name, model, effort, after, owned_paths, notify, purpose)` | start an agent you make yourself: its instructions, kept in the chat, take the place of a role, and it has no more access than you (only the lead of a workflow's step whose `sub_agents` may be its own); see [workflows.md](workflows.md#sub-agents) |
| `ask_project_lead(project, message, notify, provider)` | message a project's lead, creating it; `provider` applies to a new lead only (orchestrator only) |
| `send_message(agent_id, message, after, output_schema, freeform, notify, capabilities)` | follow-up to an agent; queued if busy |
| `withdraw_message(run_id, replacement)` | withdraw a message you sent that has not started, or replace its text |
| `wait_for_agents(agent_ids, timeout_seconds, result_chars)` | block until the agents and their sub-agents are idle (default 120 s, at most 1800 s) |
| `list_agents(project, archived)` | agents with status, parent, branch, model/effort, context, `cost_usd`, short `tokens`, `capabilities` (the names that are on) |
| `get_agent(agent_id, result_chars, result_offset, run_id, max_commits, max_status)` | one agent in detail: result, commits, changes, overrides, queue, usage of the last 10 turns, `capabilities` |
| `agent_log(agent_id, tail, event_chars, max_chars, event_id)` | recent events, one line each |
| `stop_agent(agent_id)` | stop running and queued turns |
| `post_message(to, body, blocking, attachment, contract)` | message a team member (every agent); see [Messages](#messages) |
| `read_inbox()` | your waiting messages, oldest first; read in a turn, each is returned once (every agent) |
| `list_team()` | whom you may message, with role, status and parent (every agent) |
| `memory_read(scope, topic)` | the full entries of a memory topic that the Memory section lists; without `topic`, the scope's topics (every agent); see [Memory](#memory) |
| `propose_memory(title, body, type, source, topic, paths, recommendation, provenance)` | propose a memory entry; the owner picks where it goes (headless lead roles only); see [Writing memory](#writing-memory) |
| `archive_agent(agent_id, confirm, restore)` | archive (unmerged work only with `confirm`), or restore |
| `set_task_estimate(usd)` | record the estimated cost of your task in USD; the token ledger flags it once spent past that |
| `quick_action(action, branch, base, repos, title, body, commits, files, number, draft, method)` | Git and pull requests on your checkouts, run by cuadrilla after a card or as your profile allows (a project's leads only); see [Quick actions](#quick-actions) |
| `describe_change(connection, tool, setting, before, argument, unit, affects)` | what the card says of the change the agent makes next (agents with an MCP server on only); see [Changes outside the code](#changes-outside-the-code) |
| `read_git(what, repos, ref, base, path, since, limit)` | the status, log or diff of your checkouts; never asks (a project's leads only) |
| `choose_env_file(use, why, repo)` | picks the [env file](configuration.md#env-files-in-worktrees) of the chat's worktrees, yours or its own, or lists what there is by the names of the variables (only a lead that you let pick) |
| `issue_action(action, query, where, issue, title, body, labels, unlabel, issues)` | find, read, file and change the project's issues, after a card or as your settings allow (a project's leads, and only in the desktop app); see [Issues from a chat](#issues-from-a-chat) |
| `draw_diagram(file)` | draws the diagram that a JSON file describes, or says what is wrong with it (a project's leads with [Diagrams](capabilities.md#diagrams-diagrams) on only) |
| `draw_map(file)` | draws a view of [the project map](capabilities.md#the-project-map) from a JSON file that names the file behind each part, and saves it in `.knowledge/map/`, or says what is wrong with it (the same leads) |
| `step_result(result)` | give the result of the workflow step you lead, one of those the step declares; read as data, never from your text (only a step's lead or a parallel step's agent, while the step declares results); see [workflows.md](workflows.md#running) |
| `pick_workflow(workflow, why)` | pick the workflow your chat runs, one of those your brief lists, and why; its first step starts when your turn ends; `none` when no file has to change (only the lead of a new chat on Auto, until it picks); see [workflows.md](workflows.md#auto) |
| `request_decision(question, options, recommendation, item, more)` | ask the owner (headless lead roles only); `item`: the board item it blocks; `more`: up to 5 more questions on the same card |
| `review_plan(agent_id, choice, comments)` | answer the plan of a worker you started with `plan`: `Approve`, `Approve with my edits` or `Keep planning` ([plans.md](plans.md#answering)) |
| `withdraw_decision(decision_id)` | close an open decision: your own; a lead also its project's, the orchestrator any |
| `list_board(project, state, live)` | the project's task board, shortened to fit; `live` adds agent and git status |
| `add_board_item(project, title, description, state)` | add an item |
| `update_board_item(item_id, state, title, description, agent, branch)` | change an item |
| `delete_board_item(item_id)` | delete a wrong or duplicate item for good, with its history |
| `set_issue_status(status, issue)` | move an issue on the owner's board (leads, and only in the desktop app); see [Issue statuses](#issue-statuses) |
| `dispatch_board(project, items)` | send board items to the project's lead (default: all `ready`; orchestrator only) |

Replies are kept short: results and logs are cut to a budget, and say how to read the rest
(`result_offset`, `event_id`, the `result_file` path in `get_agent`).

`dispatch_board`, `add_project`, `ask_project_lead` and `set_project_provider` are listed only
to the top-level orchestrator and the interactive `cuadrilla chat` session; other lead agents do
not see them, so their descriptions cost them nothing per turn. A provider named in
`spawn_agent` or `ask_project_lead` that is not available here is refused, naming the available
ones. When the role's or the project's provider is not available, the agent runs on the first
available one; such a fallback is reported in the reply (`note`) and in the agent's log. The
same holds for a lead that `dispatch_board` creates. The reply for an existing lead that runs
on another provider than the one asked for has a `note` too. The replies of `spawn_agent`,
`ask_project_lead` and `dispatch_board` have the `note` key only when there is something to
tell. Those of `add_project` (a default provider that is not available, a repository without
commits) and `set_project_provider` (existing agents on another provider) always have it,
`null` when there is nothing to tell. Details:
[providers.md](providers.md#how-a-provider-is-chosen).

`capabilities` in `spawn_agent` and `send_message` changes the agent's own setting of
[capabilities](capabilities.md), comma-separated: `"chrome"` turns one on, `"-chrome"` off; an
MCP server added in cuadrilla is named `mcp:<name>` (`"mcp:docs-db"`, [mcp.md](mcp.md)).
Unset, the configured levels apply. In `send_message` the change is made before the message is
queued and stays for the agent's later turns; a refused change queues nothing. An agent can
turn on only a capability that its own next turn has, and not one that the target's own setting
turned off; the orchestrator and `cuadrilla chat` can give any, turning one off is always
allowed (removing an off is not, at any level, for agents other than the orchestrator), and
nobody turns on one that the agent's role turns off. A `cuadrilla` command run in
an agent's turn follows the same rules
([capabilities.md](capabilities.md#giving-capabilities-from-agents)). A capability
that the agent's provider does not support is kept and skipped in its turns; `spawn_agent`'s
`note` says so. `get_agent` shows each capability's state for the next turn (`capabilities`:
`on`, and per capability `state`, `source`, `override`, `final`, `note` and `kind`:
`builtin`, or `mcp` for an MCP server, whose item also has `origin`, `tools`, `null` for all
of them, and `last_status`, the server's status as the CLI reported it at the agent's last
turn, such as `connected`, `failed` or `needs-auth`, `skipped: DOCS_DB_URL is not set` for a
server left out, or `null`); `list_agents` only the names that are
on. Agents have no MCP tool to add or remove MCP servers: that is the owner's alone.

### Names

The user follows a chat by its agents' names, so a lead names each one for its job. `name` is
2 to 4 plain words ("Fix home strip odds"), shown as is; the agent's id is a slug of
it (`fix-home-strip-odds-3f2a`), and a branch of its own ends in it
([names of branches](concepts.md#names-of-branches)). `purpose` says in one line what the agent is for;
the app shows it, and the role, with the name.

With a `purpose`, a name that is missing, only a role (`reviewer`) or a code (`h1-readpath`)
becomes the role's readable name and the purpose's first words: "Reviewer: Check the login on a
phone". Without one, the name stays as given, and an agent without either is called by its role.

## Messages

Agents message their team with `post_message`; the message waits in the recipient's inbox,
which `read_inbox` reads. Who may message whom (the caller is the agent in `ORCH_AGENT_ID`):

- every agent: its parent and the agents with the same parent;
- a lead, as well: every agent below it;
- in a task whose workflow sets `messaging.scope: task`, every agent of the task
  ([workflows.md](workflows.md#message-bus));
- never an agent of another project, nor the orchestrator, and never yourself.

`list_team` lists exactly these agents. A message outside them is refused.

- **Body:** at most 2,000 characters, or the task workflow's `messaging.cap_chars`. A longer
  one is refused; write it to a file under `.agents/notes/` and send its path as `attachment`.
- **Blocking:** `blocking=true` marks a message whose answer the sender needs to go on. An agent
  that is not a lead may send 5, or the task workflow's `messaging.blocking_budget` (withdrawn
  ones not counted); one more is refused with the advice to send it queued or ask its lead.
  Leads have no such budget.
- **Contract:** `contract=true` marks a message that fixes an interface others rely on.

Delivery:

- **Queued** (the default): the message starts no turn. It waits for the recipient's next turn
  of any kind but a compaction, whose prompt starts with the waiting messages, oldest first,
  one `[from <sender>]: <body>` each (with `(attachment: <path>)` when there is one). Taking
  the turn and taking the messages are one step, so no other turn takes them meanwhile, nor
  can their senders withdraw them. They count as delivered once the prompt goes to the CLI;
  a turn that ends before that (refused by a budget, stopped, its runner crashed) gives them
  back for the next turn. A message thus reaches exactly one prompt.
- **Blocking:** the message also queues a turn for the recipient, which runs after the turn it
  is running, if any.
- **To a finished worker:** a blocking message to an agent that is not a lead and whose last
  turn is done (or that is archived) goes to its lead instead, its body starting with
  `[for <worker>, which has finished its task]`; `post_message` answers with the lead in `to`
  and a `note`. A lead's own blocking message to its worker still wakes the worker.
- **Removal:** deleting an agent withdraws the waiting messages to and from it, except those a
  starting turn has already taken; removing a project deletes all of its messages.

`read_inbox` returns the waiting messages, oldest first: `id`, `from`, `body`, `blocking`,
`at`, and `attachment` and `contract` when set. Read in a turn, they count as delivered by that
turn and are not returned again.

### Team and identity

Every turn's system prompt has a **Team** section: the agents `list_team` would return (at
most 20; the rest through `list_team`), each with its role and its owned paths (at most 5)
or, for the parent, "your lead"; the agent's own owned paths; and the rules above in three
lines. An agent without a team (a lead with no agents yet, the orchestrator) gets none.

Each agent keeps an identity file, `.agents/identity/<agent-id>.md` in its working directory:
5 to 15 lines with its role, owned paths and current focus. An **Identity** section of the
system prompt names the file and holds its first 15 lines, so the identity comes back at the
start of every session, after a compaction too. Claude and opencode get the system prompt on
every turn. Codex only gets it on a session's first turn, so a resumed Codex turn (not a
compaction) starts with the Identity section instead. An agent with owned paths may also
write its own identity file.

Identity files and message notes are the agents' working files, not the project's. Before
every turn in a git checkout, the runner writes a `.gitignore` of `*` into
`.agents/identity/` and `.agents/notes/`, so `git status` doesn't list them and `git add -A`
leaves them out of the agent's commits. The project's own `.gitignore` is not touched, and a
`.gitignore` already in either folder is kept. Project memory (`.agents/memory/`) and the
task folders (`.agents/tasks/`) are not covered: they stay visible to git.

### Memory

Every turn's system prompt also has a **Memory** section, between Team and Identity: one line
per active memory entry ([usage.md](usage.md#memory)) of user memory and, for an agent in a
project, of its project and private memory. A line gives the entry's scope, topic file and id,
its title, type and `last_validated` date, and the first line of its text. `memory_read(scope,
topic)` returns a topic's entries in full; without a topic it lists the scope's topics.

- **Routing:** an entry with `paths` reaches only an agent whose owned paths it matches, the
  way [skills are routed](configuration.md#skill-routing). An agent without owned paths sees
  every entry.
- **Precedence:** entries whose titles make the same id are about the same thing, and the
  agent sees only the strongest: private over learned over project over user, unless the
  user entry is marked `global`, which wins over them all. The order is fixed, not left to the model
  ([ADR 0006](adr/0006-memory-precedence.md)).
- **Cap:** at most 200 lines and 25 KB, like a memory index. What does not fit is left out from
  the weakest end, with a line saying how many entries; `memory_read` still reads them.

An agent without memory gets no section. Memory that cannot be read leaves the section out
with a note in the agent's log, and the turn goes on.

Each turn records which entries its section listed, so you can check what an agent was told:
`cuadrilla memory --agent AGENT`, or **About** in the agent view
([usage.md](usage.md#memory)).

#### In plain Claude Code

A plain Claude Code session reads the same memory through `@` imports, which every memory
write adds:

- **User memory:** a write to it appends an import of `~/.agents/memory/MEMORY.md` (an
  absolute path when `ORCH_AGENTS_HOME` is outside your home) to `~/.claude/CLAUDE.md`, or
  to `CLAUDE.md` in `CLAUDE_CONFIG_DIR`, with a line saying what it is. It is added once: a
  line that is already that import, anywhere in the file, is kept where it is.
- **The project's memory:** a write to its project, learned or private memory writes `.claude/rules/agents-memory.md` in
  the project. It imports `.agents/memory.local/MEMORY.md`,
  `.knowledge/learned/MEMORY.md` and `.agents/memory/MEMORY.md`, and
  says which memory wins on the same subject: private over learned over project over user, unless a user
  entry is marked global (the index shows `global` after its type). Commit it with the
  project memory; a clone without private memory skips that import. The file is generated,
  and says so: a memory write replaces it when it differs, edits to it included. A `.claude` or `.claude/rules` folder, or the file
  itself, that is a symbolic link is left alone.

Claude Code itself gives no order between user and project instructions, so the order is
written into the rules file, and the session follows it as an instruction, not as code. Claude
agents don't read the rules file: each turn leaves it out with `claudeMdExcludes` in its
`--settings`, because the agent's Memory section already lists the same entries, in that
order. `cuadrilla chat` is your own session, so it keeps the file. A link that cannot be written
leaves the memory written and the session without the import.

### Writing memory

Nothing is saved to memory without your answer, and workers never write it.

- **Candidates.** A worker lists what should outlast its task in its result's `memory`: for
  each, a title, the text to remember, a type (`preference`, `feedback`, `decision`, `fact`,
  `convention`, `gotcha`, `map`)
  and your exact words as `source`. Its lead reads them. A lead, or the headless orchestrator,
  also proposes from your corrections (the preference it infers from "make all the fonts like
  this", with your words quoted) and from "remember ..." requests.
- **Your answers.** Each question you answer on a decision card is proposed for you, a memory
  card per question for the agent that asked: the question as title and `source`, your answer
  as the text, type `decision`, topic `answers`, origin `owner, decision #N` (the question's
  decision). A project's card recommends This project. No card is made for an answer that
  memory would refuse (one that looks like a secret) or for a question an active entry already
  answers. An entry you keep stops the question being asked again.
- **Where it came from.** Each candidate has a `provenance`: `owner` (your words), `agent`
  (an agent quoting you, or its own finding) or `untrusted` (an issue, PR, review, web page or
  tool output). Only your answers to questions are `owner`: an agent may give `agent` or
  `untrusted`, and `untrusted` is the default when it gives none. The card says which:
  `From your words`, `<agent> quotes`, or `From untrusted text (…), check it`. An `agent`
  label is only as honest as the agent that gives it, so check the quote. An untrusted card
  carries no recommendation, so the text cannot argue for itself. Memory never writes
  untrusted text without your answer, and an entry you keep from it has
  `, from untrusted text` at the end of its origin. Claude Code's auto memory, read as
  candidates, is `untrusted`.
- **Your confirmation.** `propose_memory(title, body, type, source, topic, paths,
  recommendation, provenance)` checks the entry as a write would (the topic name, no secrets,
  a title, origin or `paths` on one line by any line break, U+2028 too, the provenance) and
  records a [decision](#decisions) card of kind `memory` with four choices: **This project**
  (`.agents/memory/`, committed), **All projects** (user memory), **Private**
  (`.agents/memory.local/`) and **Don't remember**. Without a project, only **All projects** and
  **Don't remember** are offered. Answer with the option's number or its name; other text is
  refused, and the card stays open.
- **The write.** Your answer writes the entry to the topic file it names, with `source` as
  given and the origin `owner, decision #N, proposed by <agent>`. An active entry of the same
  title in that location that says something else is superseded by it and linked
  (`status: superseded by <file>#<id>`): it updates, it does not pile up. An entry that already
  says the same is only marked validated again. A write the location refuses (an index past its
  cap, a folder that is a link) leaves the card open with the reason.
- The agent gets your answer as a message: `Answer: This project: saved as project memory
  typography.md#fonts-are-inter (supersedes typography.md#fonts-are-geist).`, or `nothing was
  saved`.

### Learned from your corrections

A correction you give twice is suggested as a memory
([ADR 0017](adr/0017-memory-from-corrections.md)):

- **Kept.** When a turn ends, the messages of yours it took are read for corrections: "no, use
  pnpm", "tabs, not spaces", "stop adding comments". Each is kept in the service's database with
  its chat and what the agent had done that you corrected, until the chat is deleted. This goes by
  rules on your words, in English: no model is asked. Only what you
  type to an agent in the app or the dashboard is read: not messages sent with the command line
  or by `cuadrilla chat`, which agents use too, nor answers to decisions, nor a message that
  carries comments of a pull request or an issue's text. The first message of a chat corrects
  nothing.
- **Suggested.** The second correction in the project that says the same, in the same chat or
  another, records a memory card for that chat's lead, with your words as its evidence. Two that
  want the opposite never match, and a rewording that shares few words ("use pnpm", "stop
  running npm install") is missed. A message sent again before the agent did anything counts once.
  What was suggested before, whatever you answered, what a memory entry says already and what an
  agent proposed is not suggested again.
- **Your answer.** **This project** writes it to `.knowledge/learned/corrections.md`, which is
  committed with the project (scope `learned`), **All projects** to user memory, and **Don't
  remember** nowhere. Nothing is saved before that. Its `source` is your words.
- **Secrets.** A message that looks like it holds a secret is not kept, so it is never
  suggested: the formats memory refuses, "the password is ...", a password in a URL, and long words that mix letters
  and digits. An action that looks like it holds one is left out. Detection goes by patterns and
  can miss one, so read the card before you keep it.

### The daily log

Each turn that ends done, of an agent in a project, adds a line to the project's daily log,
`.agents/memory/log/YYYY-MM-DD.md` in its main checkout:

```text
# Memory log 2026-12-17

- 14:03 fix-login-3f2a (worker, run 12): Fixed the login form; tests pass.
- 14:10 lead-my-app (lead, run 13): compacted 48k -> 1k tokens; last turn: Sent the fix to review.
```

A turn gives its report's summary, or its answer's first line; a compaction gives its result
and what the agent's last turn did, which the compaction takes out of its context. Each note
is cut to 200 characters, and a note that looks like a secret is written as `(left out: it
looks like it holds a secret)`. A run is logged once in a day's file (one ended again after
midnight, by a later check, can appear in the next day's too). The folder holds a `.gitignore` of `*`,
as private memory does: the log is raw notes nobody reviewed, so it stays out of git, and the
memory files never read it as entries. A log that cannot be written (a folder that is a
symbolic link) is noted in the service's output; the turn ends as usual.

### The curator's memory candidates

The [curator](concepts.md) turns the log and the task's reports into memory candidates
([ADR 0010](adr/0010-curator-memory.md)). When it runs in a project, its system prompt ends
with a `## Memory to consolidate` section: the latest 80 lines of today's log (only its task's
agents' lines when it is in a task) and the `memory` candidates of its task's reports, a
repeated one shown once with the agents that reported it, one an active entry already says
left out. Its report (`curator.schema.json`) lists in `memory` the candidates worth keeping,
one per lesson however often it came up, each with a `topic`, a `provenance` and a
`recommendation`.

The curator proposes nothing itself. When its turn ends done, each candidate becomes a
`memory` card for the agent that started it (its lead, or the orchestrator), which gets your
answer; the card reads `<curator> quotes`, and the entry's origin is
`owner, decision #N, proposed by <curator>`. Left out, with a note in the curator's events: a
candidate whose title an open card of the project already asks, one whose text an active entry
already says, one a write would refuse (a secret, a bad topic), and a repeat within the report.
A provenance other than `agent` is taken as `untrusted`, so its card carries no recommendation.
A run is proposed once, also when the service checks it again. A curator with no parent
proposes nothing.

## Turns and the queue

- A message continues the agent's session (`claude --resume`, `codex exec resume`); the agent
  keeps its conversation.
- An agent runs one turn at a time. Messages run in the order they were sent; a waiting
  notification turn comes after the messages that are ready to run.
- `get_agent` shows the waiting turns in `queue`; every view shows the number of working
  descendants in `children_running`. `cuadrilla status` lists the queue with run ids.
- A queued message can be edited or withdrawn until it starts (`cuadrilla edit`, `cuadrilla withdraw`,
  `withdraw_message`, the dashboard's **Queued** list). Through `withdraw_message` an agent
  can change only the messages it sent itself.

## Dependencies and results

- **`after`** (`--after`): the turn starts only after the given agents (or turns, by run id) have
  finished successfully. If one fails, the turn is `skipped`.
- **`{{result:<agent-id>}}`** in a task or message is replaced, when the turn starts, with
  that agent's last successful answer (not a compaction). A structured answer is inserted
  whole as compact JSON; a text answer is cut at 4000 characters, followed by a line with the
  full length and the path of the result file. `{{result:<agent-id>:full}}` inserts the full
  text. A reference to an unknown agent or one without a finished answer is left as it is.
- **`base`** (`--base`): the new worktree branches from that ref or agent's branch.
- **`share_worktree_with`** (`--share`): the agent works in another agent's worktree (review,
  test, fix).
- **`owned_paths`**: comma-separated paths relative to the agent's working directory
  (`"src/api/,docs/api.md"`), for workers that share their lead's worktree: the agent's
  Write, Edit, MultiEdit and NotebookEdit may change only these, and the lead keeps the shared
  files. Enforced as it edits by a `PreToolUse` hook (`ownership_guard.py`), which refuses an
  edit outside them with the reason, so the agent can ask its lead instead. Claude only: an
  agent with owned paths cannot be created on or moved to another provider, and its turn
  fails, without running, when Claude Code's hooks are disabled in the session. Such an agent
  gets no memory writes from the loadout's `memory` key: its Write and Edit are for its owned
  paths only, and, while it plans, for its plan file ([plans.md](plans.md#submitting)).
  Limit: commands run through Bash are not checked. A role with `owns` (the packaged
  `curator`) gives its agents owned paths without this option, which may then only narrow
  them ([configuration.md](configuration.md#owned-paths)). So does a parent with owned paths,
  such as the lead of a workflow step with `owns`
  ([workflows.md](workflows.md#owned-paths-on-a-step)).
- **`skills`**, **`skill_tags`**: comma-separated skill names (`"renderer-change,check"`) and
  tags (`"ui,tests"`). An agent with owned paths or either of these gets only the skills of
  its slice, at most 8, preloaded into its system prompt; the reply's `skills` lists them
  ([skill routing](configuration.md#skill-routing)).
- **`output_schema`**: the final answer follows a JSON Schema and is returned as `structured`
  data. Without one, `spawn_agent` and `send_message` use the role's schema (compact, fixed
  fields for worker, planner, reviewer, tester; prose for the lead roles); `freeform: true`
  asks for prose. The command line and the dashboard always get prose.

## Notifications

Lead roles do not wait for their agents: they hand out the work and end the turn with a short
status, so they can receive messages meanwhile. When a child agent and all of its sub-agents
are idle, the parent gets an automatic `[orch notification]` turn: a short header stating that
it is a system event (not a message from the user or the parent, and no approval), then
compact JSON per agent with the answer of its last finished turn (up to 4000 characters per
agent and 10000 in total; the rest through `get_agent`) and the list of children still
running.

- Only turns the parent sent (`spawn_agent`, `send_message`, `ask_project_lead`) are reported,
  and the child's own notification turns that report on work done for that parent. Work
  requested from the command line or the dashboard is not.
- `notify: "each"` (default) reports each agent as soon as it is done; `notify: "all"` only
  once every agent the parent sent work to is done. The `next` field of the reply says whether
  the caller will be woken. The interactive `cuadrilla chat` session never is: it uses
  `wait_for_agents`.
- The notification text is written when its turn starts, after a short delay
  (`ORCH_NOTIFY_DELAY`, 5 seconds by default), so results that arrive together share one turn.
  If by then there is nothing to report, or the turn never starts (stopped, runner gone), it is
  deleted without a trace. If a notification turn fails, its results come with the next
  notification (there is no automatic retry); until then `wait_for_agents` returns them.
- Only the end of a turn triggers a notification, never waiting (`cuadrilla wait`,
  `wait_for_agents`). A stopped agent stays silent until its next real finish.
- Each result reaches the parent once: what `wait_for_agents` returned does not come again in
  a notification, and `wait_for_agents` marks a result already received in a notification as
  `already_delivered`. `wait_for_agents` returns early when a message has arrived for the
  caller, and refuses to wait for the caller itself or an agent above it.
- Each reported agent that sent or received [messages](#messages) during the reported work
  (from its oldest reported turn on) carries a digest, `messages`: `sent`, `received`,
  `blocking` (how many it sent were blocking), `contract_ids` (its contract messages, up to 20,
  the rest counted in `contract_more`) and `blocking_budget_spent` once it has sent all its
  blocking messages. The digest counts against the agent's 4000 characters. Every one of these
  messages is written in full to `messages.md` in the notification turn's log directory, named
  in `messages_log`. A lead whose task's workflow sets `messaging.digest: false` gets no
  digests, only `messages_log`.

## Task board

Each project has a board of items that survives across sessions. An item has a title (at most
200 characters), a description (at most 4000), one of the states `idea`, `ready`,
`in_progress`, `done`, and optionally the agent and branch working on it. Items are ordered
within their state; a new item, and an item that changes state, goes to the end.

- The orchestrator and the project's lead use `list_board`, `add_board_item`,
  `update_board_item` and `delete_board_item`; a lead only on its own project. `list_board`
  puts `in_progress` first, then `ready`, `idea` and `done`, and counts what does not fit in
  its reply.
- In the dashboard, the board button in a project's row opens it: one list per state, add,
  edit, move up or down, change state.
- **Board** in the dashboard's left column shows every project's board in one view: items
  move by drag or keyboard, a selection is dispatched to the leads, each card shows its
  agent's status and its branch's git state, and an item whose branch is merged moves to
  `done` by itself. See [board.md](board.md).
- On the command line: `cuadrilla board`, `cuadrilla board add`, `cuadrilla board edit`, `cuadrilla board move`,
  `cuadrilla board rm`.
- Deleting an item (`delete_board_item`, `cuadrilla board rm`, **Delete** in its detail on the
  dashboard) removes it for good, with its history, its source and its decision links; the
  decisions stay. Removing a project deletes all of its items.

```sh
cuadrilla board add -p my-app "Password reset" -d "Email link, expires in 1 hour" --state ready
cuadrilla board -p my-app
cuadrilla board dispatch -p my-app
```

**Dispatch** (`cuadrilla board dispatch -p <project>`, or the dashboard after a confirmation) sends
all of the project's `ready` items to its lead in one message, as if you had written it: each
item's id, title and description, and the request to keep their states up to date with
`update_board_item`. The items move to `in_progress`, linked to the lead, so a second dispatch
does not send them again. With no `ready` item nothing is sent. Dispatch never happens on its
own.

## Issue statuses

A lead can move the issue its chat works on, in GitHub, in a Linear team or in the project's own
issues (`.agents/issues/`), with `set_issue_status`. The trackers are the desktop app's
([Issue trackers](../apps/desktop/README.md#issue-trackers)), so the tool is listed only when the
app started the service.

- **Which issue:** the one the chat is linked to, such as the one it was started from with
  Start a chat in the Issues view; or the one the lead names, `12` for GitHub, `ENG-12` for Linear or `T-12` for
  a local issue. In a folder with several repositories a GitHub issue is named with its own,
  `frontend#12`; a bare `12` is refused there unless the chat works on that number.
- **Whether it may:** you decide per source. Local issues are allowed from the start; GitHub and
  Linear are not until you allow them, since others see the change. A refusal tells the lead why.
- **What it may write:** one of the source's statuses. An unknown one is refused with the list.
- **How it gets there:** the lead's `orch` server has the app's address and a token
  (`ORCH_ISSUES_URL`, `ORCH_ISSUES_TOKEN`), an HMAC of the agent's id, good for this and for
  [issues from a chat](#issues-from-a-chat) alone. The
  sign-ins to GitHub and Linear stay in the app.

## Decisions

The headless orchestrator and the project leads record what needs the owner's decision with
`request_decision(question, options, recommendation)`: a question of at most 500 characters,
at most 6 short options, one recommendation. They continue with whatever does not depend on
the answer, and close a decision that has become moot with `withdraw_decision(decision_id)`
(only while open). An agent withdraws its own decisions, a lead also those of the other agents
in its project, and the top-level orchestrator (and the interactive `cuadrilla chat` session)
any. A decision withdrawn by anyone other than its agent notes who did it, and the agent gets
a message (`Decision #12 — <question>` and `Withdrawn by <who>: no answer will come.`) unless
it is archived. The interactive session asks you directly instead of recording decisions.

Several questions go on one card: `request_decision(..., more=[{question, options,
recommendation}, …])` adds up to 5 more, each with the same limits, and no question twice.
You answer every question of a card at once (an option number or free text each), and the
agent gets one message, so one turn:

```text
Decision #12
1. Which database?
Answer: postgres
2. Which port?
Answer: 8080
```

A question you have answered before in the same project is not asked again: when an agent's
question matches an answered one (ignoring case, spacing and the closing punctuation), it is
left off the card, and `request_decision` replies with `already_answered`: for each such
question the decision it was answered in, the question and your answer. Memory counts too:
an active entry of the project's private, project or user memory whose `source` is the same
question answers it (an answer you kept, [Writing memory](#writing-memory)), and the reply
names that entry in `memory` (`project memory answers.md#which-database`); its `decision` is
the one named in the entry's origin, or null. When every question was answered before,
nothing is recorded and the reply has no `decision_id`. A lead's
`## Workflow` section lists the project's last 10 answers, so it can check them before it
asks ([workflows.md](workflows.md#gates)). Plan reviews and memory cards
([Writing memory](#writing-memory)) are not compared.

A refused tool call (here: someone else's decision, one already closed) returns an error with
the reason, `Error executing tool withdraw_decision: you have no decision #12`.

Open decisions from all projects are listed in one place: the dashboard's question-mark button
(with their number) opens the **Decisions** window (project, agent, question, options,
recommendation, age; a card shows each question with an answer field of its own, its options
fill that field in, and one button sends them all); on the command line:

```sh
cuadrilla decisions            # open decisions; --all includes closed ones
cuadrilla decide 12 2          # option 2
cuadrilla decide 12 "Use Postgres"
cuadrilla decide 13 2 8080     # a card of two questions: one answer each, in order
```

Each open decision the service lists (`/api/decisions` and the live state) also says what
happens until you answer it, in `without_answer`:

- A plan review: the agent stays in plan mode and changes nothing.
- A memory card: nothing is remembered.
- A quick action, or a [change outside the code](#changes-outside-the-code): nothing is changed.
- A question: the agent waits for your answer. If its task's workflow has `gates.questions:
  assume`, it goes on with its own assumption instead, and your answer reaches it as a message.

While [overnight mode](overnight.md) is on, it answers plan reviews (approved) and questions
(the agent's own recommendation, else the first option) for you. Its answers are marked
`answered_by: overnight`; they are never offered for memory, and never count as your earlier
answer to the same question.

The answer reaches the agent as an ordinary message from you (`Decision #12 — <question>` and
`Answer: <answer>`) and closes the decision; a closed decision takes no further answer. The
message restores an archived agent; if the agent was deleted, the decision closes without an
answer, with a note. Removing a project deletes all of its decisions, open and closed. A
waiting decision also triggers a desktop notification (see
[configuration.md](configuration.md#desktop-notifications-desktop_notifications)).

An agent started with `plan` asks for a plan review the same way: a decision whose options
are `Approve`, `Approve with my edits` and `Keep planning`, answered with `cuadrilla decide`
([plans.md](plans.md)).

### Questions from a team

Only the orchestrator and the leads ask you. Every other agent of a task asks up its team:
its `## Workflow` section tells it to check its memory and `.knowledge/` first, then to ask
its lead (its parent, if that is not the lead) with one blocking `post_message`, and, as the
workflow's `gates.questions` says, to end its turn and wait for the answer (`wait`) or go on
with a stated assumption and name it in its result (`assume`).

The lead answers what it can. A question only you can answer it forwards with
`request_decision(..., for_message=<the message's id>)`, which takes a message a team member
sent the lead. Your answer reaches the lead as usual, with a last line
`Passed on to <agent> (its message <id>).`, and the agent that asked as a blocking message
from the lead, which starts its turn:

```text
The owner's answer to your message 7:
Decision #12 — Should the login page remember the user?
Answer: yes
```

If that agent was removed meanwhile, only the lead gets the answer. If the decision is
withdrawn instead (by you, the lead or the orchestrator, or because the lead is removed), the
agent that asked is told in the same way, so that it asks again or goes on rather than waiting:

```text
Your message 7 went to the owner as decision #12, which was withdrawn: no answer will come from the owner. Ask again, or go on with a stated assumption.
```

With the lead removed, that comes as a plain message; an archived agent is not woken for it.
A forwarded question you answered before records no decision: the lead gets your earlier
answer in `already_answered` and passes it on itself.

## Quick actions

Ask a chat for a Git command or a pull request, and its lead does it with `quick_action`, on your own
checkouts, with no worker and no worktree ([ADR 0039](adr/0039-quick-actions.md)). cuadrilla runs it, not
the agent. In a folder of several repositories it acts in each one, or in those you name; one with
nothing to do is skipped.

| `action` | What it does |
| --- | --- |
| `create_branch` | makes `branch` from `base`, else from the branch checked out; checks nothing out |
| `switch_branch` | checks `branch` out, made from `base` when it is new; uncommitted changes come along, or refuse it |
| `commit` | commits the `files` you chose, on the branch checked out |
| `merge` | merges `branch` into `base`, on your machine |
| `rebase` | moves `branch` onto `base` |
| `cherry_pick` | puts `commits` onto `base`, which need not be checked out |
| `push` | pushes `branch`, never by force |
| `open_pull_request` | opens one of `branch` into `base`, with `title` and `body` |
| `merge_pull_request`, `close_pull_request` | the pull request `number`, or the open one of `branch` |

**The card.** Before anything changes, a card in the chat shows what will run, in which repositories, and
what is skipped. You confirm it, cancel it, or change the title first. It is worked out again as you
confirm: when a branch or a file to commit changed since, the card shows it as it is now and nothing runs. Only you confirm;
[overnight mode](overnight.md) leaves it for you. The card is in the Inbox too, and
`cuadrilla decisions` lists it.

**Without a card.** Your [automation profile](configuration.md#automation-profile) can allow an action,
each by the dial it is about: branches when agents may do everything but the deny list; commits,
rebases and cherry-picks when the agent also commits; pushes when every commit is pushed; pull
requests when they open ready by themselves; merges into the branches on your list, where the
repository's `allow_merge` is on.

**Protected branches** take pull requests only, whatever you confirm, and you merge those yourself: those of `protected_branches` in
the project's `.agents/config.yaml`, those the host protects, and the release branch of the
[branch flow](adr/0037-branch-flow.md).

A conflict refuses a merge, a rebase or a cherry-pick before a branch moves. New files named as
if they hold a secret, such as `.env`, are yours to commit; the content of others is not searched.

## Changes outside the code

An agent with a [connection](mcp.md#what-agents-may-do-with-a-server) makes its calls as any other. cuadrilla holds each one,
and a call that changes something waits for you:

1. The agent looks up the value there is, and says what it will change with
   `describe_change(connection, tool, setting, before, argument, unit, affects)`. `argument` names the argument of the
   call that has the new value, such as `policy.min_length`, and `unit` is a word or two, without digits.
2. It makes the call. Nothing runs: a card asks you, and the agent is told to go on with the rest and end its
   turn. Several changes can wait at once, each on its card.
3. You press **Change it**, and the agent makes the same call again. It runs once; with other arguments,
   it asks anew. **Cancel** refuses it, and so does any other text, which reaches the agent.

A card runs out after 72 hours. A call you confirmed counts in the turn that brings your answer: one that the agent
doesn't make there asks anew. Without
`describe_change` the card still comes, and says that the agent didn't say what changes.

## Issues from a chat

Say "set up an issue for this", and the chat's lead files it with `issue_action`, with no worker and no
worktree ([ADR 0043](adr/0043-beyond-the-code.md#issues)). The trackers and your sign-ins to them are in
the desktop app, so the tool is there only when the app started the service. While the app is closed nothing
is filed: the lead is told so, and a card that waits stays.

| `action` | What it does |
| --- | --- |
| `search` | finds issues that share words with `query`, in every source or in `where`; also lists the sources, whether each is public, and its labels |
| `read` | an issue's text and its last comments |
| `create` | files one with `title`, `body` and `labels`; with `issues`, an epic with those under it and what blocks what |
| `edit`, `comment`, `label` | changes its `title` or `body`, comments with `body`, adds `labels` and takes `unlabel` off |
| `close`, `reopen` | as done on Linear; in the last or the first column for the project's own issues |

**Where it goes.** GitHub, GitLab, a Linear team, or the project's own issues (`local`). With several, the lead
names the repository or the team, and asks you when it can't tell. A repository on GitLab needs your
`glab` sign-in only; its issues don't show on the board. GitLab has no sub-issues here, so an epic there lists its
issues in its text, and so does what blocks an issue where your plan has no such link. A repository with its
issues turned off is refused, and so is a label that isn't there.

**The card** shows the draft, where it goes and whether anyone can read it there, in the chat and in the Inbox.
Change its title, text or labels where they stand, those of an epic's issues too, then press **File it**; **File it and
start a chat** starts one on the new issue. It is checked again as you confirm: when the issue changed since, the
card shows it as it is now and nothing happens. Only you confirm; [overnight mode](overnight.md) leaves it for you, and a workflow's trial files nothing.
What looks like a secret is taken out of the lead's text before you see it.

**Without a card,** by settings of yours that are there:

- **Create, edit, comment, label:** where pull requests open ready by themselves.
- **Close, reopen:** where you let agents change that source's statuses. GitLab has no such setting, so it asks.
- **The project's own issues:** where agents may do everything but the deny list.

Only what you chose counts here, for all projects, this one or this chat. A skill of the repository can't
loosen it.

An epic is many requests. When one fails, what was filed stays, and the chat says where it stopped.

## Archiving

An archived agent disappears from `cuadrilla ps`, the dashboard's list and `list_agents`; its
record, turns, logs, branch and worktree are kept. The archive is shown by
`cuadrilla ps --archived`, the dashboard's **Archive** entry and `list_agents(archived=true)`. An
agent comes back with `cuadrilla restore`, **Restore** in the dashboard, `archive_agent(restore=true)`,
or any message to it (command line, dashboard, `send_message`, `ask_project_lead`, an answered
decision).

- An agent that, or one of whose sub-agents, has a queued or running turn cannot be archived.
- An agent's work is **safe** if it has no worktree of its own (planner, reviewer, a shared
  worktree), or if every commit of its branch and of the HEAD checked out in its worktree is
  contained in the project's base branch (not the case after a squash merge) and the worktree
  has no uncommitted changes (or no longer exists). Unsafe work is archived only after a
  confirmation (`--yes`, `confirm`).
- **Automatic archiving** (`archive_after_hours`, default 24) archives only idle agents whose
  work is safe, whose parent has already received their result, and in whose worktree no other
  agent is working; never a lead or the orchestrator, never an agent of a workflow's parallel
  steps before they have ended, and never on a git error or timeout.
  There is no background process: the listings (the dashboard's polling, `cuadrilla ps`,
  `list_agents`) run the check, at most every 5 minutes across processes and for at most about
  5 seconds per pass.
- Permanent deletion (`cuadrilla rm`, or the dashboard's archive) is possible only for archived
  agents and only by you; agents can archive but not delete.

## Context and compaction

### Context size

Every turn records how large the conversation was at its end and the size of the model's
context window.

- **Claude:** the prompt size of the turn's last main request (input + cache read + cache
  write; subagent and synthetic requests excluded); the window is the model's `contextWindow`.
- **Codex:** the last `token_count` event in the session's rollout file
  (`$CODEX_HOME/sessions/…/rollout-…-<thread>.jsonl`), read only. With a missing file or an
  unknown format there is no figure.
- **OpenCode:** the prompt size of the turn's last model step (input + cache read + cache
  write), without a window: the gauge shows the size alone, such as `120k ctx`.

`cuadrilla ps`, `cuadrilla status`, `list_agents`, `get_agent` (`context` field) and the dashboard show
it, for example `780k/1M 78%`; above the automatic compaction threshold (or from 80% of the
window when automatic compaction is off) in a warning colour. After a compaction the size is
unknown until the next request and `compacted` is shown.

### Compaction

```sh
cuadrilla compact fix-login-3f2a ["what the summary must keep"]
```

The dashboard's **Compact** button does the same. A compaction is queued like a message and
runs the CLI's own compaction in the same session:

- **Claude:** the `/compact [instructions]` command, passed as is (no `{{result:…}}`
  substitution, no output schema, slash commands allowed for this turn; otherwise the agent's
  usual loadout).
- **Codex:** `/compact` does not work in `codex exec resume`. Instead a turn runs with
  `model_auto_compact_token_limit` set to half the current size and a prompt that asks for no
  work. It takes no instructions and can start only when the context size is known.

The result is a short summary such as `compacted 91k -> 1k tokens`. A compaction is not the
agent's answer: it is not delivered to the parent, wakes nobody, and does not change the
agent's status, its last turn or what `{{result:<agent>}}` refers to. Its outcome is shown
separately (`cuadrilla status`, `get_agent`'s `last_compaction`, the dashboard). A queued
compaction can be withdrawn, not edited. Compaction can lose details from earlier in the
conversation.

For lead roles, a compaction without instructions (automatic or manual) uses short default
instructions: keep the owner's standing rules, the current state, open decisions and open
items, and work in progress with agent ids, branches and run ids. Other roles get the CLI's
default summary; Codex takes no instructions.

Claude Code also compacts on its own, even mid-turn, when the conversation nears the window
(window − 33k tokens); the turn's `info` event and usage fields record it.

An OpenCode agent cannot be compacted: the **Compact** button and `cuadrilla compact` refuse
it. opencode compacts on its own without reporting it, so its context size may drop without a
line in the log.

### Automatic compaction

When a turn ends successfully and the context is above `compact_at_tokens` (default 256000),
the runner queues a compaction before the turn closes, while the prompt cache is still warm.
It runs before the agent's next turn and ahead of messages already queued, which then run
normally, even if the compaction fails, is withdrawn or is stopped. Until it ends, the agent
counts as working: the parent's notification and `wait_for_agents` wait for it and report the
agent's real answer.

No compaction is queued after a compaction, after a failed or stopped turn, while one is
already queued or running, or when the agent cannot be compacted. An agent whose provider
cannot compact at all (OpenCode) has no threshold: `context` has no `compact_at` or
`compact_paused`, and `cuadrilla status` and the dashboard show none. The log's `info` event
records it (`automatic compaction: context 301k is above the threshold of 256k`), and
`last_compaction` has `automatic: true`.

**Pause.** Whether a compaction helped is judged by the size actually measured afterwards,
not by the CLI's own post-compaction figure: the compacting turn's own measurement if it made
one, otherwise the first request of the next turn (Claude), otherwise the size at the end of
that next turn (Codex). If that is still above the threshold, automatic compaction pauses for
the agent: an `info` event (`automatic compaction paused: …`) is written once, and the
`context.compact_paused` field, `cuadrilla status` and the dashboard show it. A compaction that
brings the size below the threshold, or a threshold above the measured size, lifts the pause.
While no size has been measured since the last compaction, nothing is queued.

With Codex, automatic compaction works like a manual one: it is queued only when the context
size is known, and runs the turn with the lowered limit. If the model does not compact during
that turn, the compaction fails (`nothing was compacted`), the context stays above the
threshold, and automatic compaction pauses for that agent as described above.

If `cuadrilla stop`
arrives while a compaction is being queued, the turn becomes `stopped` and the compaction is
withdrawn.

## Tokens and cost

Every turn stores its own tokens (input, output, cache read, cache write), its cost and the
model the CLI actually used. When a CLI reports totals for the whole session instead (Codex
always, Claude in some cases), the sum of the session's earlier turns is subtracted. Known
inaccuracy: the tokens of a turn that failed or was stopped without a result are counted in
the agent's next turn; the agent's total is correct. Codex reports no cost.

`cuadrilla ps`, `cuadrilla status`, `list_agents` and `get_agent` (with the last 10 turns) and the
dashboard show the figures. `model` and `effort` in these views are the values the next turn
will use; the agent's own values appear in the detailed views as
`model_override`/`effort_override`. The lists give per agent only `cost_usd` and a short
`tokens` object (`in`, `out`, `cache_read`, `cache_write`).

Spend over time (per project, day, agent, model or role) and budgets: `cuadrilla cost`,
`cuadrilla budget` and the dashboard's **Cost** view ([usage.md](usage.md#cost-and-budgets),
[configuration.md](configuration.md#budgets)).

Per-turn files are in `~/.orchestrator/logs/run-<id>/`: the raw output stream, stderr,
`result.md` (the full final answer; for a failed turn the last text or the error) and
`result.json` for a structured answer. A stopped turn or a crashed runner writes no
`result.md`. Its path is `result_file` in `get_agent`.
