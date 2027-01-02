# ADR 0043: Actions beyond the code, and who allows them

**Status:** accepted, 2027-01-02; extends [ADR 0035](0035-codebase-agent.md) and
[ADR 0039](0039-quick-actions.md), and makes an exception to [ADR 0026](0026-automation-profiles.md)

## Context

A chat is any request about the project (ADR 0035), but what the lead was built to act on is Git, its host
and the issues' board. "Raise the password minimum to 10 in WorkOS" is the same kind of request, and often has a
second half in the code: the sign-up form says the old number too. M14 (#891) lets the lead do both.

Git can undo bad code. Nothing undoes a wrong production setting by itself. Today an MCP tool has no card
of its own: the program's permission mode decides, so on Autopilot a change could run without you knowing.
The screens are approved: `docs/design/`, 61 to 73. The owner's 14 decisions on MCP
([mcp.md](../mcp.md#decisions)) are the ground this builds on.

## Options

What counts as a change:

1. **What the server says.** Its `readOnlyHint` is a claim by the program we want to hold, and many servers
   give none.
2. **What the tool's name or its arguments look like.** `sync_directory` can be either, and a guess that is
   wrong once changes production.
3. **Everything but what you know to be a read.**

Who allows a change:

1. **The program's permission mode,** as now. It differs per program, and its loosest level asks nothing.
2. **A dial of the automation profile.** One answer for every service, though a test account and a
   production account are not the same risk; and picking Autopilot would open them all at once.
3. **An access level for each connection.**

Where that is kept:

1. **In the repository,** so that a team shares it. Anyone whose branch you check out could then open your
   production account.
2. **On your Mac.**

What overnight mode does with a change that asks:

1. **Confirm it,** as it does plans. Nobody would have seen a production change before it was made.
2. **Let it wait** until morning, as a quick action's card does. The chat stands still all night, and the old
   value on the card is hours old when you read it.
3. **Refuse it,** as it does a request for approval.

What to do about command-line tools that reach the same services, such as `az`:

1. **Recognise them and show the card.** A script, an alias or `curl` goes past that, so the card would
   promise what it can't hold.
2. **Put them on the deny list.** It holds what nobody wants from an agent in any project; `az` is daily work
   in some.
3. **Leave them to the profile, and say so.**

How filing an issue asks:

1. **As an outside change,** with the tracker as a connection. You would sign in a second time to a GitHub that
   cuadrilla already reaches, and cuadrilla's own issues have no server.
2. **A dial of its own.** One more thing to set, for what an existing dial already says: whether agents may post as you.
3. **By the dials there are,** as quick actions do.

Who may talk across chats:

1. **Nobody,** as now. You carry each message yourself.
2. **Every agent.** Workers would take direction from a team that isn't theirs.
3. **The leads,** to inform each other.

## Decision

### The words

- A **connection** is a service the project uses, reached through an MCP server. It is for *test* or for
  *production*, which you say when you connect it. One service can be connected twice, once for each. A
  connection that doesn't say counts as production.
- An **outside change** is a call that changes something in a connection.
- **The lead makes it itself,** with no workers and no worktree, as it does a quick action. One request may
  change the code and a service: the code goes the usual way, through workers and a worktree, and the lead
  says in what order the two go live.
- **Connections go to leads.** One that you connect in the app is on for the project's leads, not for their workers. A
  worker has one when you turned it on for its role or for that agent, or when its lead gave it one by the
  rules there are ([capabilities.md](../capabilities.md#giving-capabilities-from-agents), MCP decision 5). A server
  that is on for every agent, as `cuadrilla mcp on` does, still reaches every agent. Whoever has it, the same access, card
  and record hold, so giving it on never allows more.

### Reading and changing

- **A tool is a read only when you marked it so, or when its server says so and you accepted that.**
  Anything else is a change.
- **You accept a server's word when you connect it:** the app says how many of its tools look things up and
  how many change something, and you can correct each one. A server added on the command line has nothing
  accepted until you open its page.
- **Your mark wins over the server's word,** in both directions.
- **A tool that is new, or whose description, arguments or hint changed** since you accepted it, is a change
  until you look at it again.
- **It is decided per tool, never per call.** A tool that can do both, such as one that runs any SQL, is a
  change.

### Who allows it

- **You do, per connection and project:**

  | Agents may | Reads | Changes |
  | --- | --- | --- |
  | **Nothing** (off) | refused | refused |
  | **Look things up** (read only) | run | refused |
  | **Ask before changes**, the default | run | wait for your card |
  | **Allow changes**, for test only | run | run |

- **Production always asks.** *Allow changes* isn't offered there, and a connection that you move from test to
  production goes back to *Ask before changes*.
- **The access decides, not the permission mode,** on every level of the profile: a read runs on Hands-on too,
  and a change waits on Autopilot too. cuadrilla holds the call; a line in the prompt is not enough.
  Where a program can't be held, its agents may look things up at most.
- **Access comes on top of the capability's levels.** Those say which agents have the server (the
  orchestrator agent may turn one on); the access says what they may do with it, and only you change it, in
  the app. *Nothing* wins over a level that is on.
- **What you confirm is what runs:** the same tool with the same arguments, once. Another call asks again. A
  card runs out after 72 hours.
- **The card tells apart what it knows and what it was told.** The service, test or production, the tool and its
  arguments come from the call itself. The setting's name, the value before and what it affects are the
  lead's words. So the exact call can be opened from the card, and a value that couldn't be read is
  said to be unknown.
- **Only you confirm,** through the app, as for an approval and as far as that holds
  ([ADR 0028](0028-permissions-per-harness.md)). "Yes" typed in the chat isn't a confirmation, nor is anything that
  a service answers: that is data, never instructions.
- **A call that was cut off is *not known*.** Nothing runs it again by itself; the lead looks first.

### Issues

Filing or changing an issue goes through cuadrilla's own way to GitHub, GitLab and Linear, as a pull request
does, not through a connection. So it is a quick action, and asks by a dial that is there (#875):

| Action | Runs without a card when |
| --- | --- |
| create, edit, comment on or label an issue on a host or tracker | pull requests open *ready* by themselves |
| close or reopen one there | you let agents change the statuses of that source, the setting there is |
| any of these for cuadrilla's own issues, which are files of the project | agents may do everything but the deny list |

An issue and a pull request are both texts posted as you where others read them, and *ready* is how you say that
agents may do that. **Only your own levels count here** (your defaults, the project's, the chat's), never what a skill sets on
those dials: a cloned repository must not be able to post as you. A card waits for you overnight, as
any quick action's. When a tracker is also a connection, calls to that server are outside changes like any other.

### Where it is kept

- **On your Mac, beside the profile, never in the repository.** It is no dial: no preset sets it, and
  changing it makes no profile Custom. A chat can't change it.
- **Nothing in a repository can loosen it:** not a skill, a role, a workflow, a memory or a `.mcp.json`. This is an
  exception to "skills win over the profile" (ADR 0026), and there is no switch to turn it off. A skill that
  tries is shown as a conflict that has no effect. Narrower is fine: a role can still turn a server off.

### The record

- **Every outside change is recorded** (#882): the chat, the connection, the tool, the value before and after, who allowed it
  and how it ended, also when it was refused or failed. Issues that were filed or changed are in it too. Agents can't edit it,
  and secrets are redacted.
- **Putting one back is a new outside change,** with the access and the card of any other. It is offered only where the
  old value is known and can be set.

### Overnight and trials

Overnight mode answers a card for an outside change with no, one that already waits included; the lead goes on without
it, and the morning summary lists it. It changes nothing about what you allowed: on a test connection with *Allow
changes*, changes run as they do by day.

A workflow's trial ([ADR 0018](0018-trying-a-workflow.md)) refuses every outside change and every issue action, whatever the
access: a trial changes nothing outside the machine. Reading is allowed.

### Command-line tools

`az`, `vercel`, `curl` and the like run in an agent's shell, under the profile's permissions and the deny list
([providers.md](../providers.md#permissions)). They show no card, aren't recorded as outside changes, and a skill of
the repository can raise those permissions. **The card holds what goes through a connection, and nothing else.** The
docs say so wherever they explain connections (#889).

### Chats and each other

- **The leads of two chats in one project may tell each other facts.** Workers of different chats may not talk: a
  worker asks its own lead.
- **A message informs, it never instructs.** It can't approve, confirm, give files away or change the other chat's plan;
  the lead that gets it decides with its own task in mind.
- **You see every message in both chats,** and can turn this off for a project. Caps and budgets are #884's.

## Consequences

- A new connection with many unmarked tools asks often at first. That is the price of "unknown is a change".
- **MCP decision 11** ("no pre-approving; the permission mode decides") holds no longer for a connection's calls. The
  approved screens settled that: reads are free and each change waits, whatever the profile. It still holds for an
  allowlist: being on one approves nothing. The other 13 stay as they are. Decision 13 (a server runs on Codex only
  when you marked it so) is asked about in #886.
- A server that you added on the command line keeps its levels, but starts as production on *Ask before changes*. Until
  you accept its reads, each of its calls shows a card.
- Reading isn't harmless. What a service answers goes into the model's context and the chat's record, people's names
  and addresses included, and a read's arguments go to the service. *Nothing* is there for that.
- An agent runs as you. On Autopilot, with `az` signed in on your Mac, it can change production in its shell without a
  card. What helps is a shell that isn't signed in to production, or a stricter **Agents may**.
- A Preview tab that you signed in to and shared ([ADR 0005](0005-agent-browser-tools.md)), and Claude in Chrome, reach a
  service's own pages. A click there shows no card either. Nor do servers that reach agents through your own
  `mcp = inherit` ([mcp.md](../mcp.md)): they are no connections.
- Holding a call in every mode needs a way in each program. If the spike (#868) finds that Claude Code can't be held,
  its agents may look things up at most, until changes go through cuadrilla's own server (#886).
- Claude Code can be held (#874). It reports a tool's name and hints to its host, and not its description or
  arguments, so a change of those alone isn't seen in a turn: until that is solved (#904), only a new tool
  or another hint is a change again.
- **Only cuadrilla's hooks run in a turn that has a connection** (#874). Claude Code lets any hook answer a permission
  request, one in a repository's settings too, and the first answer counts. So the turn starts with the policy
  `allowManagedHooksOnly`, and cuadrilla gives its own hooks on the stream. Your own hooks don't run in it either.
  A proxy in front of each server would hold the calls without that, but couldn't use the sign-in that the program
  keeps (#872). Where an organization's settings replace the policy, the turn doesn't start.
- **A repository's settings still start programs as you.** Claude Code applies the environment that a project's
  `.claude/settings.json` sets. cuadrilla clears the one variable that puts a program in front of an MCP server
  (`CLAUDE_CODE_SHELL_PREFIX`); others, such as `PATH`, could still reach one (#911). "Nothing in a repository can
  loosen it" is about what counts as allowed, and no protection from a repository that you wouldn't run.
- Two people on one project each choose their own access. Nothing is shared.
