# ADR 0005: The desktop app serves agents' browser tools over local HTTP

**Status:** accepted, 2026-12-15

## Context

Agents should check their own web work in the preview (spec 10): open their worktree's app,
read it, take screenshots, click and type, and read the console (#42). The preview's pages
are `WebContentsView`s in the desktop app's main process (ADR 0002). Agents are Claude Code
turns that agentd starts, each with its own `--mcp-config`. So the tools run in one process and
the pages live in another.

Pages are data, never trusted (spec principle 11), and some are yours: a page you're signed in
to isn't something an agent should read just because it's open. An agent may see only the
pages it opened and those you shared with it.

## Options

1. **A stdio MCP server per turn** (`packages/browser-tools` as a Node program), which calls back
   into the app to reach the pages. That means two hops, a Node runtime on every turn's `PATH`,
   and a second channel back into the app anyway.
2. **The app serves the MCP server itself over local HTTP**, and agentd passes it as an `http`
   entry in each turn's `--mcp-config`. One hop, nothing to spawn, and the tools run next to
   `webContents.debugger`.
3. **A remote debugging port** for Playwright or a CDP MCP server. That would expose every page,
   yours too, to anything on the machine that finds the port, with no consent at all.

## Decision

Option 2.

- `packages/browser-tools/` holds the server: stateless Streamable HTTP (one JSON-RPC message
  per POST, a JSON reply, no session, no event stream) and the tools. The tools are written
  against an abstract CDP and a `PageHost`, so they're tested without Electron. The tools are
  modelled on VS Code's browser tools: `list_pages`, `open_page`, `navigate_page`, `read_page`,
  `screenshot_page`, `click`, `hover`, `type`, `handle_dialog`, `read_console`.
- The app serves it on `127.0.0.1`, on a free port. It refuses requests with an `Origin` or for
  a host that isn't the loopback, so a web page can't reach it, not even through DNS rebinding.
- **Who's calling:** at start the app makes a random 256-bit secret, and it passes the URL and
  the secret to the service it starts. For each turn, agentd puts three headers in the server's
  entry: the agent's id, its worktree, and `HMAC-SHA256(secret, agent + "\n" + worktree)`. The
  server acts only for a caller whose signature checks out. The secret never reaches a turn's
  environment.
- **Consent:** each preview tab has an owner (an agent, or you) and a set of agents it is shared
  with. An agent sees and acts on a tab only if it owns the tab or the tab was shared with it.
  Anything else gets `not shared with you`, whether the tab exists or not. An agent's tabs open
  in its worktree's session, in the background.
- **Sharing a tab gives full use of it**, not only reading: the agent can navigate, click and
  type in it, as whoever the tab is signed in as. Share a signed-in tab only with an agent you'd
  let act on that account.
- **The secret goes only to the service.** The app passes it in the service's environment, not
  its own, so no other child of the app inherits it. agentd removes it from every turn's
  environment before the turn starts. A Claude lead's own `orch` MCP server is the exception: it
  gets the secret in its private (0600) MCP configuration, because it starts the turns of the
  lead's sub-agents, and those turns must be signed too.
- Text read from a page comes back labelled as data from the page, not instructions.

## Consequences

- Only a service the app started gets the browser tools. One that was already running, or a
  terminal's `openfleet` run, doesn't (#153 marks the capability unavailable there).
- Consent decides what the tools will expose. It isn't a sandbox. An agent with a shell runs as
  you, and could look for the service's environment and sign for itself. The secret keeps
  agents from reaching pages through the tools by accident, or because a page or an issue told
  them to. It doesn't hold off a process that sets out to get around it. Keeping the secret out
  of every turn's environment makes that a deliberate act, not an accident.
- Only Claude agents get the tools for now: Codex and OpenCode don't carry openfleet's MCP
  servers yet.
- Revisit if agents ever run as another user or in a container: then the secret could live
  where agents can't read it, and consent would become a boundary.
