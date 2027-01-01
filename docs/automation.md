# Automation: hands-on to hands-off

How far agents go without you is set per project, by its **automation profile**. In one project
you try every change yourself and commit it; in another, agents open the pull request and merge it.
This page has, in order:

- [the presets](#the-presets) and [each setting](#the-settings);
- [where a profile holds](#where-a-profile-holds): your defaults, a project, a chat;
- [what each agent program supports](#what-each-program-supports);
- [done means](#done-means), what makes work finished;
- [the hands-on loop](#the-hands-on-loop), from a change to its pull request;
- [landing work yourself](#landing-work-yourself), with or without a pull request;
- [Autopilot](#letting-it-merge), and what it needs before it merges;
- [skills and the profile](#skills-and-the-profile), when the two disagree.

Why it works this way is in [ADR 0026](adr/0026-automation-profiles.md).

The profile decides what happens around the agents' work. A [workflow](workflows.md) decides how
they work, *done means* decides when a step is finished, and skills are followed, not enforced.

## The presets

In the desktop app, Settings › **Automation** has the three as cards. A new project starts on
**Review**.

- **Hands-on.** You test in the Preview, commit what you choose and open the pull request.
- **Review.** Agents commit each step and open a draft pull request when done.
- **Autopilot.** Agents open the pull request and merge into the branches you list.

| Setting | Hands-on | Review | Autopilot |
| --- | --- | --- | --- |
| **Agents may** | Read and edit | Edit and safe commands | Everything but the deny list |
| **Plan first** | Always | Large tasks | No |
| **Preview starts by itself** | on | off | off |
| **Commit** | You choose | Each step | Each step |
| **Push** | When the PR opens | When the PR opens | Every commit |
| **Pull request** | You click | Draft when done | Ready when checks pass |
| **Merge** | Never | Never | Into listed branches |
| **How work lands** | Pull request | Pull request | Pull request |
| **Done means** | Your OK | Tests, Lint, Review agent | Tests, Lint, Build, Review agent |
| **Tries before asking you** | 1 | 3 | 5 |

Change any of them and the profile is **Custom**, based on the preset you started from. Picking a
preset takes back the changes made at [that level](#where-a-profile-holds), but keeps the list of branches to merge into.

## The settings

- **Agents may** is what agents do without asking you. A few things are refused at every level: the
  [deny list](providers.md#the-deny-list).
- **Plan first** is whether a chat starts with a plan that you approve ([below](#plan-first)).
- **Preview starts by itself** runs the project's
  [run commands](configuration.md#run-commands) and opens the page when a change is
  [ready to test](#the-hands-on-loop).
- **Commit.** On *Each step*, cuadrilla commits after each step of a workflow, and otherwise when
  the chat comes to rest after a turn. A new file whose name says that it holds a secret, such as
  `.env`, stays out, and the chat names it. On *You choose*, you commit in the
  [Changes tab](../apps/desktop/README.md#the-changes-tab). You can do that under every profile.
- **Push.** *Every commit* pushes after each one. *When the PR opens* pushes only with the pull
  request.
- **Pull request.** *Draft when done* opens a draft once the chat is done. *Ready when checks pass*
  also takes it out of draft when *done means* has passed, the review agent aside: a pull request is
  where review happens.
  **Land** in the chat's header is yours to use under every profile.
- **Merge** goes into the chat's base branch, only if it is on your list
  ([what else it needs](#letting-it-merge)).
- **How work lands.** *Pull request*, or *Merge into the base* for a project where you work
  straight on `main`: cuadrilla then opens no pull request by itself, whatever **Pull request**
  says, and *Merge* still needs all of [its own conditions](#letting-it-merge).
- **Done means** and **Tries before asking you** are [below](#done-means).

One more setting is kept with the profile and is no part of a preset: **Plan diagrams**, in Settings ›
Capabilities, is whether the lead [draws its plan](capabilities.md#the-plan-and-what-changed) *Every
time*, for *Large tasks* or *Never*. Changing it makes no profile Custom. The app sets it for all
projects; the API (`plan_diagrams`) also for one project or chat.

cuadrilla takes these Git steps itself, only in a chat with a worktree of its own and never in your
checkout. Each shows in the chat with its result. A pull request is opened with the GitHub CLI
(`gh`), or with the GitLab CLI (`glab`) as a merge request when the remote is on GitLab
(`gitlab.com`, or a host named `gitlab.…`).

### Plan first

It is read as a chat's work starts, in its first step. A later change doesn't bring a plan into work
that is under way.

- **Always.** The lead writes a plan and changes nothing until you approve it.
- **Large tasks.** The lead judges your request before it changes a file, and says in a line whether
  it plans and why. It plans when it expects to change more than one repository, more than about five
  files, or a schema or an API. This is the lead's own judgement; nothing checks it.
- **No.** It goes ahead.

**A workflow with a plan of its own wins**, so you never approve two. That is one with a gate between
two of its steps, as in [`default`](workflows.md#default), or, without steps, with
[`gates.plan`](workflows.md#gates). A gate after the last step approves the work, not a plan. When a
workflow starts with [parallel steps](workflows.md#parallel-steps), each one's agent plans its own
part.

The plan waits in the Inbox as a [plan review](plans.md) on every program. On *Always*, Claude Code
writes it in plan mode, which refuses changes. Any other program has no such mode: the lead is told
to change nothing and gets no file-writing tools where the program lets cuadrilla choose them, and
its answer in the chat is the plan. On *Large tasks* the answer is the plan on every program.

## Where a profile holds

Each level holds over the one before it:

1. **Your defaults**, in Settings › **Automation defaults**, for every project. One that changed a
   single setting still follows them on the others; one that picked a preset has all of that preset.
2. **The project's**, in Settings › **Automation**. The top bar shows it next to the project's name.
3. **The chat's**, in the **Profile** row of New chat's settings, or of an open chat's composer.
   There you pick a preset, for this chat only.

A change counts from the next step, or the next turn outside a workflow with steps. In an open chat
it shows as a line.

On top come [the project's skills](#skills-and-the-profile), then [overnight mode](overnight.md),
which sets *Plan first* to *No* while it is on.

Profiles are kept on your machine, in `orch.db`, never in the repository: a pull request can't change
its own project's profile. No command sets one. Over HTTP it is
`GET /api/automation?project=&chat=` and `POST /api/automation`
([the keys](adr/0026-automation-profiles.md#decision)).

## What each program supports

Commits, pushes, pull requests, merges and *done means* are cuadrilla's own work, so they are the
same with every agent program. **Agents may** is not: each program gets the nearest of its own
settings.

| Program | Hands-on's level | From Review's level on | Deny list | Asks you in the Inbox |
| --- | --- | --- | --- | --- |
| Claude Code | edits files, asks for the rest | runs what its own check finds safe; on Autopilot, everything else too | all of it | yes |
| OpenCode | asks for shell commands | runs shell commands | all of it | for shell commands |
| Gemini CLI | asks for shell commands | runs shell commands | all of it | for shell commands |
| Grok Build | refuses shell commands | runs shell commands | all of it | no |
| Factory Droid | edits files, stops at commands | runs what its `medium` level allows; no more on Autopilot | commands by their first words | when it stops |
| Antigravity CLI | skips shell commands | runs shell commands; no more on Autopilot | all of it | no |
| Cursor | runs commands in its sandbox | the same | commands without arguments | no |
| Codex | runs commands in its sandbox | the same | none, its sandbox stays on | no |

So Hands-on is strictest with Claude Code. With Codex or Cursor the level changes nothing: their
sandbox is the limit at each one. Where a program doesn't ask, it goes on without what it was
refused, and you aren't told. The options each program gets, and what doesn't match:
[providers.md](providers.md#permissions).

What you allow in the Inbox stays allowed in that chat, for the same command, file or page.

## Done means

Work is done when it passes these checks, never because an agent says so:

| Check | What it does |
| --- | --- |
| **Tests**, **Lint**, **Type check**, **Build** | run the project's `checks`. The list doesn't say which command is which, so any of the four runs them all |
| **Review agent** | an agent in a new session reads the diff against what you asked for |
| **Preview without errors** | starts the first dev server of `.claude/launch.json` and opens it in the desktop app; an error in the console fails it |
| **Your OK** | asks you, once the rest has passed |

Name the `checks` in the project's `.agents/config.yaml`. They are read as committed on the default
branch, so an agent can't loosen them in its worktree:

```yaml
# .agents/config.yaml
checks: ["pnpm test", "pnpm lint"]
```

The checks run after the lead's turn, when it changed something. What fails goes back to the
lead. When **Tries before asking you** are used up, the chat asks you: **Let it try again**,
**Go on anyway**, or, in a workflow, **Stop the workflow**. A message of yours starts the tries anew.
What no agent can solve, such as a review whose turn failed, is asked about at once, with **Check
again** in place of another try.

A check that nothing here can make, such as Tests in a project without `checks`, holds no agent up.
The chat says so once. It does hold up a merge.

The review agent costs a turn after each change, on Review and Autopilot. To save it, take
**Review agent** off, or have a workflow's step skip it
([workflows.md](workflows.md#done-means)).

## The hands-on loop

On **Hands-on**, you and the agents go round until the change is right:

1. **Ask.** An agent changes the chat's own branch, and commits nothing.
2. **Ready to test.** The chat says so when no agent of it is at work. The desktop app starts the
   [run commands](../apps/desktop/README.md#run-commands) in the chat's worktree and opens the page
   in the Preview. The first time, you confirm the commands; nothing runs before that.
3. **Say what is off.** Write in the chat, or [pick an element](../apps/desktop/README.md#selecting-an-element)
   of the page and comment on it. The same agents change the same branch, and the page loads
   again. A server that doesn't watch its files needs **Restart**.
4. **Looks good.** That is your OK. Where **Commit** is *You choose*, the Changes tab shows next.
5. **Commit** the files and hunks you ticked, with a message drafted for you. The rest stays in the
   worktree.
6. **Land**, in the chat's header, and there **Open a pull request**: this branch into a base you pick, with a drafted title and
   description. It pushes first. In a folder of several repositories you tick those to open one in.

Opening the pull request ends the loop too, except in a workflow that still runs: there, only
**Looks good** ends its step. With another profile you get the same loop by turning on **Preview
starts by itself** or adding **Your OK** to *Done means*. Each part, as the app shows it:
[apps/desktop](../apps/desktop/README.md#ready-to-test).

## Landing work yourself

Besides a pull request, you can land a chat's work straight in its base, with **Land** in the chat's header
([apps/desktop](../apps/desktop/README.md#the-chats-header)). Under every profile:

- **Merge into `main`** merges the chat's branch into `main` with a merge commit, and pushes `main`.
- **Push to `main`** moves `main` on to the chat's branch, with no merge commit. It works only while
  `main` has nothing that the branch lacks.

Before either, you see what it would do in each repository the chat changed. They all land in one
action, and if one can't, none does. A push that fails half-way says what landed before it.

- **Nothing is ever forced.** A base that moved on the remote meanwhile refuses.
- **Your own commits go along.** When your local `main` has commits you haven't pushed, they are pushed
  with the merge, and you are told how many. When it has parted from the remote's, pull first.
- **Only what you saw lands.** If the chat's branch or its base has a commit since you looked, you are
  asked to look again.
- **Your checkout follows** when it has the base open. If a file you haven't committed is in the way,
  `main` lands on the remote and stays behind here, and the chat says so.
- **A protected base refuses.** Protected means on GitHub or GitLab, or by `protected_branches` in the
  project's `.agents/config.yaml`. If the host can't be asked, the base counts as protected.
- **A conflict is resolved first.** When both changed the same lines, Land merges the base into the
  chat's branch, in the chat's worktree, and you
  [resolve the conflicts](../apps/desktop/README.md#conflicts) there or let an agent do it. Until you finish or
  abort that merge, cuadrilla checks, commits, pushes and merges nothing of the chat.
- **It waits for the agents.** Nothing lands while an agent of the chat is at work.
- The merge is made outside any checkout, so the hooks that run before a merge or a commit don't run.
  `pre-push` does.

**Another base.** A chat's work goes into the project's [work branch](#where-chats-start-and-land), or
into the chat's branch it was started from. You can pick any other branch, also another chat's, to stack one chat's work on another's.
When the chat below lands, the one stacked on it goes where that went. The base you pick is also the one
your profile uses, but it adds nothing to the branches Autopilot may merge into.

A pull request onto a chat's branch that isn't on the remote pushes that branch first, only when you
open it yourself.

Files not committed in the chat's worktree stay there. Landing needs git 2.38 or later.

Over HTTP it is `GET` and `POST /api/projects/<project>/chats/<chat>/land`. A service that the desktop
app started takes the second only from the app, so that no agent lands work by itself. A service
started without the app can't tell the two apart.

## Where chats start and land

Settings › **Branch flow** has two branches for each repository of the project:

- the **work branch**: new chats start from it, and Land and pull requests offer it first;
- the **release branch**: **Release** opens a pull request into it from the work branch.

With nothing chosen, the work branch is `next` where there is one, else the default branch, and the
release branch is `main` or `master`. A repository without the branch you chose goes on with its
default one, and the page says so.

**Release** is in the top bar and over the pull requests while a work branch is ahead. It lists the
repositories with something to release and opens one pull request in each. It pushes nothing: commits
you haven't pushed are counted, and stay out. *Show a Release button* turns it off.

**The release branch is protected** where it isn't also the work branch: agents can't push to it, and
cuadrilla merges nothing into it by itself, even if it is on your merge list. The first is a rule for the
agent's program, which not every program can hold ([what each supports](#what-each-program-supports)),
so protect it on GitHub or GitLab too. You can still land there yourself.

**Chat branches** begin with `orch/`, or with `feature/` if you prefer. Those that exist keep their name.

**A skill can say otherwise:** "Branch from develop", or "open a pull request from develop into main".
It wins and shows as **Set by skill**, until you turn on **Profile wins**. It can't lift the
protection of your release branch.

Over HTTP: `GET` and `POST /api/projects/<project>/branch-flow`, with
`{"repo": "backend", "work": "develop", "release": "main"}` (`null` takes one back), and
`POST /api/projects/<project>/release`.

## Letting it merge

Autopilot merges nothing until all of these hold:

- the chat's base branch is on your list, under **Merge** › *Into listed branches*. The list starts
  empty and takes names, not patterns;
- the project has `allow_merge: true` in its `.agents/config.yaml`
  ([workflows.md](workflows.md#the-projects-part));
- the branch isn't protected, by the project or by its host, and isn't its
  [release branch](#where-chats-start-and-land);
- every check of *done means* has passed on the very files that are merged. *Go on anyway* and
  overnight mode's OK don't count.

A workflow that ends in a [merge](workflows.md#endings) needs the same. Without it, the chat waits on
you and says what is missing. A chat or a skill can't add a branch to the list.

## Skills and the profile

A project's skill may say otherwise than its profile: "When the tests pass, open a pull request", in
a project where you open them. **The skill wins, and you see it:** the setting says **Set by skill**,
with the skill's line under it, and [Skills and tools](workflows.md#skills-and-tools) warns on
the skill.

To have it your way, turn on **Profile wins** beside the line. It holds for that skill and
setting in this project, also after the skill is edited, and the project's agents are told not to
follow the skill there.

- **Which skills:** those in the project's folder and its repositories, as they are in your
  checkout. Your own skills and a plugin's set nothing, nor does one that an agent writes in its
  worktree.
- **Which settings:** *Agents may*, *Commit*, *Push*, *Pull request* and *Merge*.
- **Which lines:** plain instructions, commands in a code block, and `allowed-tools`. They are
  read with fixed rules, not by a model. A line that holds only at times ("if the user asks,
  commit") sets nothing.

| A skill with | sets |
| --- | --- |
| "Commit after each step." | **Commit** to *Each step* |
| "Never push without asking." | **Push** to *When the PR opens* |
| "When the tests pass, open a pull request." | **Pull request** to *Ready when checks pass* |
| `gh pr create` in a code block | **Pull request** to *Draft when done*, if you open them yourself |
| `allowed-tools: Bash` | **Agents may** to *Edit and safe commands*, if it is less |

The deny list and the branches to merge into never move. But a skill that arrives with a pull, or in a
repository you clone, can raise what agents may do up to that list. Look at Settings ›
**Automation** after you open a project you don't know.

A chat with a profile of its own can disagree with a skill that the project's profile agrees with. It
names in a line what the skill sets, and its settings, in New chat and in an open chat's composer,
show the skill's line under the **Profile** row, with **Profile wins in this project**. That is the same switch as
on the project's page: it holds for every chat of the project whose profile the skill disagrees with.
