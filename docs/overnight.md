# Overnight mode

Overnight mode lets work finish while you sleep. Until a time you choose, agents act without
asking you, and in the morning a summary says what they did. It's off by default, and it never
stays on longer than 24 hours. Why it works this way: [ADR 0018](adr/0018-overnight-mode.md).

```sh
cuadrilla overnight on --until 07:00
cuadrilla overnight            # on or off, and the morning summary
cuadrilla overnight off
```

In the app, the **Overnight** button in the top bar and **Settings > Overnight mode** turn it on
until a time, or off; the morning summary is the first card of the Inbox
([the app's README](../apps/desktop/README.md#the-inbox)). The service offers it at `GET` and
`POST /api/overnight` (`{"on": true, "until": "07:00"}` or `{"on": false}`), and `/api/state`
carries it as `overnight`. The commands are in [usage.md](usage.md#overnight-mode).

## What it skips

- **Workflow gates.** A gate passes as approved. The chat shows "Gate `<id>`: overnight mode
  approved it without you", and the run's report says "approved by overnight mode". A gate that
  was already waiting when you turned it on passes at the service's next tick, within about 15
  seconds.
- **Plan reviews.** A lead whose workflow has the plan gate starts without it: it writes its plan
  to its task folder and goes ahead. A plan that was already waiting for your review is approved.
- **Questions.** Leads and their teams are told to decide rather than wait, and to write down
  each assumption. A question an agent asks anyway (`request_decision`) gets the agent's own
  recommendation as its answer, or the first option when it gave none. The agent is told that
  overnight mode gave the answer. Questions that were already waiting when you turned it on are
  answered the same way at the next tick.
- **The question before a pull request.** The lead opens the pull request once the work is
  checked, without asking first.

Every answer overnight mode gives is recorded as its own: a decision it closed has
`answered_by: overnight`. Those answers are never offered as memories, and never reused as your
answers to the same question later ([agents.md](agents.md)).

Permission prompts need nothing from overnight mode. Agents run headless, and no agent program
shows you a prompt in that mode: each run already uses the program's own mode for not asking
(Claude Code's `auto` mode; for the others, see [providers.md](providers.md)). Overnight mode
doesn't switch any program into a mode that lifts its sandbox.

## What still holds

- Each agent works in its own worktree, with its owned paths and commit rules.
- Nothing merges unless the project allows it (`allow_merge`), and nothing merges into a
  protected branch ([workflows.md](workflows.md#endings)). A merge that isn't allowed waits for
  you, as it does by day.
- A step's caps (turns, minutes, cost) and the budgets still stop a runaway agent. A cap that
  is reached waits for you; overnight mode never retries it.
- A failed step, an end that couldn't happen and a memory card all wait for you.
- Secrets are still kept out of prompts, and the summary's texts are redacted.

## Turning itself off

It's off from the time you chose, whether or not anything ran then. The service's tick (in the
background service, and whenever the dashboard or the app reads the state) ends it at that time
and writes the morning summary, once. `cuadrilla overnight off` ends it at once, with its summary.
Turning it on while it's on moves the time it turns itself off.

## The morning summary

The summary covers the time it was on:

- **finished**: the chats whose turns ended in that time and that have no turn to come;
- **decided without you**: each gate, plan and question overnight mode answered, with its
  answer;
- **waiting for you**: the decisions still open when it ended.

The Inbox and `cuadrilla overnight` show it until you put it away: **Put away** on its card, or
`cuadrilla overnight seen <number>`.
