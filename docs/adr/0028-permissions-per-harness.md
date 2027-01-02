# ADR 0028: The profile's permissions in each program

**Status:** accepted, 2026-12-26

## Context

The automation profile ([ADR 0026](0026-automation-profiles.md)) says what agents may do without
asking: edit; edit and run safe commands; everything but the deny list. Each agent program has its
own settings for that, and none has exactly these three levels. Agents run headless, where most
programs refuse what they would ask about and go on, so the owner never hears of it (#670). The
owner decided that the deny list never moves, whatever a skill or a chat says.

## Options

What Autopilot does where a program can't keep the deny list:

1. **Run it unrestricted anyway.** "Everything but the deny list" would then be everything.
2. **Keep the program in its sandbox or its narrower mode,** and say so.

What happens at a request for approval:

1. **Refuse and go on,** as until now. The agent works around it, and the owner doesn't know.
2. **Hold the turn open until the owner answers.** A process and its session would wait for hours.
3. **Stop the turn, ask in the Inbox, and start the next turn with the answer,** as questions do.

## Decision

- **Each provider maps the level** to its nearest settings; the table and the gaps are in
  [providers.md](../providers.md#permissions). Review is each program's mode from before.
- **The deny list** is in `permissions.py`, the same for every project: other users' rights, forced
  pushes and deletions on the remote, deleting a repository, publishing packages, and wiping the
  disk or home folder. It goes to a program at every level, also beside `spawn --permission`.
  `--force-with-lease` is left out, because agents need it on their own branches.
- **Past its approvals only where the deny list holds.** Verified with Claude Code 2.1.330;
  documented for OpenCode and Grok Build; by the order of its policy tiers for Gemini CLI. Codex
  takes no deny list for a turn, Cursor's names no arguments, and Antigravity CLI doesn't say
  whether it holds, so these three keep their sandbox or mode on Autopilot. Factory Droid's rules
  match a command's first words only, so it keeps `--auto medium` on Autopilot too (#692).
- **A turn that needs approval stops and asks** with a decision of kind `permission`. Claude Code
  asks on its stream, so the runner keeps its stdin open and answers there. OpenCode and Gemini CLI
  refuse with a text of their own, on which the runner ends the turn. If a program doesn't stop,
  the runner ends it after 10 seconds, so a turn never hangs.
- **Allowed means in that chat, and only the same request:** the same command, file or page. It
  is kept as the answered decision. OpenCode and Gemini CLI match each command of a list by itself,
  so there each part is allowed too. The command line refuses an answer from an agent's turn, as
  it does for a workflow's step.
- **Only the app answers for the owner** (#694). An agent that may run any command could unset
  `ORCH_TURN`, or call the service on the loopback. So the desktop app makes a second random
  secret at start, the owner's, and passes it to the service it starts only, as it does the browser
  tools' ([ADR 0005](0005-agent-browser-tools.md)). The service takes it out of its environment
  before it serves, so no runner, turn or command inherits it, and the app's main process sends it
  in a header (`X-Openfleet-Owner`) on its calls. A service that holds it refuses, without it, an
  answer for a workflow's step or to a request for approval. Overnight mode's own answers come from
  the service and pass. The browser dashboard can't hold the secret, since anything on the machine
  can load it, so with the app's service it is refused there and says to answer in the app. A
  service started without the app holds none and can't tell. `cuadrilla decide` writes the state
  itself, as any program of the owner's could. So a service that holds the secret records itself
  in `run/owner-web.json`, and while it runs (`/api/ping` says whether it holds the secret), the
  command refuses these two answers and says to answer in the app (#717). Without such a service it refuses inside a turn only.
- **Overnight mode refuses.** It keeps what agents may do as it is ([ADR 0018](0018-overnight-mode.md)),
  and the agent goes on instead of waiting until morning.
- **Read once per step** (table `step_permissions`), else once per turn, as ADR 0026 says.
- **Plan mode keeps its own rules:** what it refuses while an agent plans asks nobody.

## Consequences

- In Hands-on, Claude Code, OpenCode and Gemini CLI stop at most commands until you have allowed
  them in the chat.
- Codex, Cursor, Antigravity CLI and Grok Build refuse without a question in the Inbox. That needs
  their refusals to be seen in a real run first.
- The deny list reads commands in their usual spelling, not what a script does. It is no sandbox.
- An agent still runs as the owner: it can write the state's files, or read a process's
  environment where the system lets it. The secret closes the service's door, not those.
- A service left running by an earlier run of the app keeps that run's secret, and refuses the
  new app's answers until it restarts.
- On Review, what Claude Code's `auto` check blocks is refused and the turn goes on, as before; it
  asks only where the CLI itself would show a prompt.
- Factory Droid (#692) asks in the Inbox when it stops at an action above its level. Its rules
  block the deny list only in the spellings that start a command; the others are left to its
  `medium` level's own judgement.
