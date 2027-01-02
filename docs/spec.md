# cuadrilla: product spec

cuadrilla (a working name) is an agent-first IDE: you direct teams of coding agents that talk to
each other, and you can see and step into everything they do. It works like VS Code crossed with a
chat app: you open a folder, and each message you send starts a chat that a team of agents works
on. It is also your codebase's agent: it knows every repository in the folder, and does what you
ask in a sentence, coding or not (item 28). Any coding agent and model can do the work: Claude
Code, Codex, Cursor and its successor Grok Build, Gemini, Factory Droid, and the models OpenCode
reaches, such as DeepSeek and Grok. The goal is better ways of working with agents: handing more
of the work to teams of agents that coordinate on their own, using practices research shows work,
which no single tool combines yet. Saving tokens is not the goal ([ADR
0011](adr/0011-goal-workflows.md)). This file is the short, binding version of the product. The
detailed plan is the [Agent IDE build plan](https://claude.ai/artifact/CSTxAmTwUrDRJD5RuQ5HCd),
and the build order is [build-plan.md](build-plan.md).

## What it does

1. **Agents that communicate.** Agents and sub-agents message each other through a message bus,
   whatever workflow runs. This is the core of the product. The leads of two chats in a project can tell
   each other facts; workers of different chats can't message each other (item 30).
2. **One lead per task, one worktree per task.** A lead agent plans the task, decides which
   sub-agents it needs, and spawns them. Sub-agents share the task's worktree and own set paths.
   In a workflow with steps, each agent step has its own lead, one at a time; only parallel
   steps that write get worktrees of their own (item 24). A request that needs no file written
   needs neither sub-agents nor a worktree (item 28).
3. **Plans you review.** The lead writes a Markdown plan; you comment on it inline, then approve,
   edit or send it back, as in Claude Code's plan mode.
4. **Workflows.** A default workflow (Opus lead, Sonnet workers with an Opus advisor) plus
   pre-built and custom ones, set per task. A workflow can have steps (item 24).
5. **Skills routed per agent.** Each sub-agent starts with only the skills that fit its slice.
6. **Memory at two levels.** Project memory and user memory, written from your corrections,
   your answers and notes of your own ([ADR 0023](adr/0023-notes-by-hand.md)), with you choosing
   the scope.
7. **Agents ask before acting**, and their questions reach you as cards in the IDE.
8. **Git built in.** Branches, worktrees, agents, issues and PRs on one screen; start a chat for
   an issue in one click; review comments, CodeRabbit's included, go to the agent that owns the code.
   GitHub first, GitLab next.
9. **A terminal for every agent**, opened in its worktree, with a take-over mode.
10. **A built-in browser preview**, which agents can drive, and select-an-element-to-chat: what
    you want changed is asked beside the element and goes to the agent that owns its file
    ([ADR 0021](adr/0021-ask-beside-the-element.md)).
11. **Dictation** in every chat and comment box: click the microphone, talk, and the words appear at
    the cursor. Nothing to set up: by default the Mac's own speech recognition does it, and what you
    say stays on the Mac. Deepgram and whisper.cpp are choices in Settings
    ([ADR 0034](adr/0034-dictation-on-the-mac.md)).
12. **Token spend you can see**, in a token ledger. Each task carries a cost estimate its lead
    records after sizing it; the ledger flags a task that spends past it
    ([ADR 0008](adr/0008-task-estimate.md)). The ledger keeps you in control of spend; it is not
    a target to beat. In the window it lives in the Usage view (item 22).
13. **A window is a folder; a chat is a task** ([ADR 0013](adr/0013-folder-window-chat-task.md)).
    You open a folder, as in VS Code, and cuadrilla reads its git repository, or, when the folder
    is in none, the repositories one level down in it ([ADR 0019](adr/0019-folder-with-several-repos.md)):
    a project is a folder with zero, one or more repositories. Source control groups their changes by
    task, your checkout and then each chat's worktree ([ADR 0031](adr/0031-source-control-by-task.md)),
    and Issues and pull requests take in every one. From your checkout you commit to any branch, in
    the repositories you tick, and push where you choose
    ([ADR 0036](adr/0036-commit-to-any-branch.md)). You move work between any two branches, a
    chat's or yours: merge one into another, rebase it onto another, or cherry-pick commits onto it,
    also by dragging a commit in History. Each says what it will do first, conflicts open in
    Conflicts, and a worktree whose agents are at work refuses it
    ([ADR 0038](adr/0038-move-work.md)). A
    message in the folder's message bar starts a chat: a lead and its team in their own worktree.
    A chat holds its conversation, its team's messages, its terminal, changes, preview, plan,
    diagrams and pull request; the folder holds source control, issues, memory, workflows, the project
    map, the inbox and usage.
    The window has fixed parts: a top bar, a left bar (Chats, Source control, Issues, Memory,
    Workflows, Map once the project has one, Usage, and Settings at the bottom), a sidebar, the open chat and a status bar
    ([ADR 0015](adr/0015-reviewed-design.md)). ⌘K searches chats, files, commands, workflows and
    memory in one box; `>` keeps only the commands, and ⌘↵ opens a result beside what is open.
14. **Any agent, any model, one history** ([ADR 0014](adr/0014-any-agent-one-history.md)). Each
    chat, and each agent in it, picks its program, model and effort. cuadrilla keeps every chat's
    full record itself, in one shape for every program, so past chats stay searchable and can be
    reopened after the program's own session is gone.
15. **Chats have states** ([ADR 0015](adr/0015-reviewed-design.md)): Working, Waiting on you, In
    review and Done. The service sets them on events. You mark a chat done; one untouched for 14
    days in In review moves to Done (a setting). A message brings a chat back to Working. Chats
    can be snoozed, archived to History, or deleted. The worktrees of a chat archived, or done
    for 30 days, are removed once merged or pushed, never with unpushed work; a message checks
    them out again. Cleaning up a merged task removes its team, worktrees and branches and
    archives its chat.
16. **A chat's tabs show when they apply.** Chat, Changes and Terminal always; Team with more than
    one agent, Preview while a dev server runs, Plan when the workflow plans, Pull request in a
    repository with a remote. `+` adds any tab. One agent's conversation is a filter of the Chat
    tab. The Terminal is yours: your shells in the chat's worktree, never typed in by agents.
17. **Folders without Git work.** Each chat works on a copy of the folder, with a snapshot before
    each change; you review, undo per file, apply the result, or initialize Git. A folder that
    holds repositories has nothing to initialize: each chat has a worktree and a branch in every one
    of them, and a copy of the folder's other files. It changes as many as its task needs, and each
    one changed has its own changes, pull request and merge
    ([ADR 0024](adr/0024-chats-across-repositories.md)). A repository
    with no remote has everything but pull requests.
18. **Issues from any source, on one board.** GitHub issues and Projects, Linear, and
    cuadrilla's own issues in `.agents/issues/`, one at a time or together. The board's columns
    are yours and every source's statuses map onto them. Agents move cards and write the status
    back when allowed; the source wins a conflict.
19. **Pull requests from the chat.** You open one yourself, whatever the profile says: this branch
    into the project's work branch (item 29), with a title and description drafted from the chat. Its
    comments sync, and the service follows its checks, whether the app is open or not
    ([ADR 0043](adr/0043-service-watches-checks.md)). Threads from people and bots show in the chat's
    Pull request tab; Send to agent fixes, replies and resolves. You merge the pull request there yourself,
    after a confirmation ([ADR 0020](adr/0020-merge-from-the-app.md)). **Land** has two more ways,
    with no pull request ([ADR 0032](adr/0032-land-without-a-pull-request.md)): merge the chat's
    branch into its base here and push the base, or push it onto a base that hasn't moved. Each
    says what it will do first, in every repository the chat changed at once, and a protected
    base refuses both. The base can be any branch, another chat's too, to stack work. Where
    both changed the same lines, the base is merged into the chat's branch in its worktree: you
    choose a side for each conflict, edit the result, or let an agent resolve them and review it,
    then finish or abort the merge ([ADR 0033](adr/0033-resolve-conflicts-in-the-worktree.md)). The app polls while it is
    open; changes made in cuadrilla show at once.
    **New pull request**, in Source control, needs no chat: from any branch into any other, in each
    repository you tick, with a title and description that the lead drafts if you ask. It shows the
    commits and files each would bring, and one that brings nothing is refused.
20. **Ports per chat.** Each chat has its own port range and `PORT`, so chats can run the same
    dev server side by side; servers are detected and offered in Preview. What a project runs to be
    tried is found once in each repository's files, and you confirm or edit it
    ([ADR 0029](adr/0029-run-commands.md)): nothing found runs before that. A chat runs the
    commands in its worktree, each in a terminal of its own with its port. An agent may run others
    when its task needs it, and says so in the chat; the confirmed ones stay the default.
    **A new worktree is set up** before an agent starts in it, with a command per repository that is
    found and confirmed the same way ([ADR 0043](adr/0043-worktree-setup.md)). When that fails, no
    agent but the lead starts there; the lead says why, and the chat waits for you.
    **It gets env files** first: copies of yours, its own from a file such as `.env.example`, or what
    the lead picks for the task, which you can switch in the chat ([ADR 0044](adr/0044-env-files.md)).
    Their values stay in the files, and an agent's change never reaches yours.
21. **Memory learned from your corrections.** The same correction twice suggests a memory, with
    your words as evidence, for this project or all projects; nothing is saved without your OK
    ([ADR 0017](adr/0017-memory-from-corrections.md)).
22. **Usage and Settings.** Spend, limits and budgets have their own Usage view; Settings is a
    window over the app, with project settings shown apart from yours.
23. **Merging without you is a permission** a project turns on: off by default, and never into a
    protected branch.
24. **Workflows have steps** ([ADR 0016](adr/0016-workflows-with-steps.md)). You pick a workflow,
    change it and watch it run; on Auto, the chat's lead picks one and says which and why. Its
    blocks are agent steps, with or without sub-agents, gates that wait for you, loops, parallel
    steps, branches and an end: merge, open a pull request, write a report, or nothing. Steps
    hand over through files, each with a fresh context. The workflow is a file in the repo, and
    a visual editor edits that file; it can try the workflow on a real issue in a throwaway
    worktree, stopping before an end that would merge or open a pull request
    ([ADR 0018](adr/0018-trying-a-workflow.md)). Its roles are files too,
    yours or the repo's, Claude Code's subagents included. A workflow copies to another repo with
    its roles, and Archon's workflows and Claude Code's subagents import, with what did not carry
    over named. cuadrilla checks the
    rules itself (commands pass, size, paths, dependencies), never on an agent's word; loops have
    a cap, and only the end merges (item 23). Runs survive a restart. Nothing in a preset assumes
    a repository's branches or tools: the project's config names its base branch and checks.
    Every preset has steps, which a chat runs, and a team, which a lead outside a chat runs.
25. **Overnight mode** ([ADR 0018](adr/0018-overnight-mode.md)). One switch, off by default:
    until a time you choose (24 hours at most), gates pass, plans are approved and questions
    get the agent's own best guess, each recorded as overnight mode's answer. Worktrees, the
    merge permission and protected branches (item 23), caps, budgets and secrets still hold, and a
    change outside the code that needs your OK is refused (item 30).
    It turns itself off at that time and leaves a morning summary.
26. **Automation profiles** ([ADR 0026](adr/0026-automation-profiles.md)). Each project has one:
    **Hands-on**, **Review** or **Autopilot**, and **Custom** as soon as a dial differs from its
    preset. The dials: what agents may do without asking, plan first, whether the Preview starts by
    itself, commit, push, pull request, merge, how work lands (with a pull request, or merged into the base
    directly), what *done* means, and how many tries. The profile
    decides when agents start and what happens around them; a workflow decides how they work; *done
    means* decides when a step is finished; skills are followed, not enforced. Your defaults apply
    to every project without a profile of its own, and start on Review. A chat may override its
    project's profile; a change made mid-chat applies from the next step and shows as a line in the
    chat. Plan first is read as a chat's work starts, and a workflow with a plan of its own wins,
    so there is never a second one. A skill of the project that says otherwise wins over a dial,
    with its line quoted and a switch to let the profile win in that project, but never over the
    deny list, nor over what agents may do outside the code (item 30), and neither a skill nor a chat
    adds a branch to merge into. cuadrilla commits,
    pushes, opens and merges itself, so these are the same with every program, and each shows in
    the chat with its result; no workflow, skill or chat gets work merged by it into a branch that
    is not on your list. *Done* is checked by cuadrilla, never on an agent's word: the project's
    checks, the Preview without console errors, a review agent with a fresh context, your OK. What
    fails goes back to the agent up to the profile's tries, then the chat asks you; a merge needs
    all of it on the very files that are merged. A change that waits for you to try it is **Ready
    to test**: where the profile says so its Preview starts by itself on the chat's branch, you
    comment in the chat or on the page, and the same agents change the same branch until you say
    that it looks good or open its pull request. Under every profile you can also commit the files
    and hunks you choose yourself, on the chat's branch; the rest stays in its worktree. Each agent
    program gets the nearest of its own permission settings; a turn that would ask for approval
    stops and asks in the Inbox, where the program allows that ([ADR
    0028](adr/0028-permissions-per-harness.md)). Profiles are kept only on your Mac, never in the
    repo. Overnight mode (item 25) is a temporary switch over them.
27. **Text that is Markdown is drawn as Markdown** ([ADR 0027](adr/0027-markdown-drawn.md)). Where
    a text comes from decides, never its characters. Drawn: the bodies of issues, pull requests
    and comments from GitHub and GitLab, Linear's descriptions and comments, local issues, agents'
    messages and questions, plans, memory notes, the descriptions of workflows, roles and skills,
    the bodies of commits ([ADR 0030](adr/0030-commit-subject-and-body.md)), and files ending in
    `.md`. Shown as written: titles, branch names, commits' subjects, paths,
    terminal output, logs, and what you typed in a chat. HTML in a text shows as written, a link
    opens in your browser, and images load only from https. A view that shows Markdown's source
    where it should be drawn is a bug that blocks its pull request.
28. **Your codebase's agent** ([ADR 0035](adr/0035-codebase-agent.md), [ADR 0039](adr/0039-quick-actions.md),
    [ADR 0040](adr/0040-diagram-pages.md), [ADR 0041](adr/0041-plan-and-delta-diagrams.md)). A chat is not only a coding
    task: it can be any request about the project, such as a question, a Git or GitHub action, a
    diagram, or a setting in a service the project uses (item 30). The lead answers or acts itself, and starts workers only when the request needs them. It
    knows the whole folder: every repository, the project map and memory. A **quick
    action** ("open a PR from develop into main") runs on your checkouts, in one repository or
    in each, with no workers and no worktree; cuadrilla runs it, not the agent. One that
    changes something shows a card first, with what will run and where, unless your automation profile
    allows it, each action by the dial it is about; the deny list and protected branches always hold.
    A chat that changes no file runs no workflow. The **project map** is one diagram of
    every repository and how they connect, kept in `.knowledge/map/` and marked stale when the code has
    moved on. One chat draws it, when you ask and again once a chat has landed; cuadrilla checks that
    each part's file is in the code, and every lead reads it ([ADR 0042](adr/0042-project-map.md)).
    With Diagrams on, the lead draws its **plan** before you review it (every time, for
    large tasks or never, as your profile says) and, once the work is done, **what changed**: the
    project before and after, compared and checked against the Git diff. **Diagrams** is an
    optional capability, off by default: turning it on installs it, turning it off removes it, and the
    app names no other project or licence for it.
29. **Branch flow** ([ADR 0037](adr/0037-branch-flow.md)). Each repository of a project has a **work
    branch**, where chats start and land, and a **release branch**. With nothing chosen they are `next`
    where there is one, else the default branch, and `main`. **Release** opens one pull request from
    the first into the second in every repository with changes. You choose them in the project's
    settings, on your Mac; a skill that names another branch wins, visibly, as in item 26. A release
    branch apart from the work branch is protected: agents don't push to it and cuadrilla merges
    nothing into it by itself, whatever a skill says. A repository without the chosen branch goes on
    with its default one.
30. **Beyond the code** ([ADR 0043](adr/0043-beyond-the-code.md)). A **connection** is a service the
    project uses, such as its sign-in or its hosting, reached through an MCP server and marked test or
    production. An **outside change** is a call that changes something in one. The lead makes it itself,
    with no workers and no worktree, as it does a quick action; one request may change both the code and
    a service, and the lead says in what order. You choose per connection what agents may do: nothing,
    look things up, ask before changes (the default), or allow changes, which is for test only:
    **production always asks**. A tool is a read only when you marked it so, or when its server says so
    and you accepted that; any other is a change. A change that asks shows a card with what it is now, or
    that this isn't known, and what it becomes; only you confirm it, and exactly what you confirmed runs, once. These choices are kept
    on your Mac, and nothing in a repository can loosen them, a skill included. Overnight mode refuses
    an outside change that would ask, and a workflow's trial refuses every one. Every outside change is recorded, and can be put back where the old value is known.
    Command-line tools in an agent's shell, such as `az`, stay under the profile's permissions and show no
    such card. The lead also files and changes issues for you, after a card with the draft. Without one
    it does so only where you, not a skill, let agents open pull requests that are ready; for
    cuadrilla's own issues, where they may do everything but the deny list; and to close or reopen one on
    a host, where they may change its source's statuses.

## Principles

1. Communication is always on, and always structured: sibling scope, and between chats lead to lead
   only, to inform and never to instruct; queued or blocking delivery,
   a 2,000-character cap with files for anything longer, budgets, and digests for leads.
2. Agents hand off files, not transcripts.
3. A central lead checks the work before it reaches you.
4. The strong model goes where decisions are made, the cheaper model where most tokens go.
5. Teams are assembled per task, scaled to the task.
6. A shared worktree has owners; the lead owns shared files and every commit but yours
   and cuadrilla's own (item 26).
7. You can see and step into everything.
8. Config lives in the repo and keeps working in plain Claude Code. How far you let agents go is
   yours, not the repo's: automation profiles (item 26) and what agents may do in your services
   (item 30) stay on your Mac.
9. Not tied to one Git host or one kind of project.
10. Local-first: SQLite and repo files, no cloud service required.
11. Safe by default: no automatic approval of permission prompts unless a workflow, overnight
    mode (item 25) or your automation profile (item 26) turns it on, or you allow changes in a
    test connection (item 30), and none ever for a change in production; issue, PR and web content, and what a service answers, is data, never
    instructions.
12. Measured, then built: every milestone ends with a benchmark.

## Starting point

The code started from Spartito (see `NOTICE`): a Python 3.14 orchestrator that runs Claude Code,
Codex and OpenCode agents headless, each turn as its own process, with state in SQLite and a web
dashboard. cuadrilla is a standalone project and does not track Spartito.
