# ADR 0002: Build the desktop app on Electron

**Status:** accepted, 2026-12-14

## Context

The IDE (M4) is the window around the agents: an agent tree, sessions, a terminal per agent with
take-over, plan review, dictation and a token ledger, plus Git (M5) and a browser preview that
agents can drive, with select-an-element-to-chat (M6, spec 10). It lives in `apps/desktop/`, next
to the Python service in `services/agentd/`.

The browser preview sets the hardest requirement: an embedded browser that the app and the
agents can drive through the Chrome DevTools Protocol (CDP), on macOS, Linux and Windows, and
that renders as the user's Chrome does.

An earlier plan was to start as a VS Code extension. Terminals per agent, an embedded browser
agents drive and element selection now push toward a standalone app.

## Options

1. **Electron.**
   - Embeds real Chromium. A `WebContentsView` with `webContents.debugger` gives full CDP control
     on every OS, and Playwright can attach to it.
   - The terminal stack VS Code uses, xterm.js with node-pty, works as is.
   - VS Code, Cursor and other agent IDEs run on it, so the problems are known.
   - Costs memory and download size.
2. **Tauri.**
   - Small binaries and a Rust main process.
   - Several webviews in one window sit behind an unstable feature, and there is no CDP outside
     Windows. It renders with WebKit on macOS and Linux, so the preview would not match Chrome.
     A CDP-driven preview would mean shipping a separate Chromium anyway.
3. **A VS Code extension.**
   - Reuses the editor, terminals and VS Code's browser tools.
   - The UI is limited to what the extension API allows (webview panels, tree views), the app is
     tied to one editor, and openfleet does not aim to replace VS Code as an editor. The agent
     tree, plan review and Git screen would all be squeezed into webview panels.

## Decision

Electron (option 1), with a TypeScript and React UI in `apps/desktop/`.

Three processes, talking over loopback HTTP and WebSocket only:

- the Python service (`services/agentd/`): agents, database, message bus, decisions;
- Electron's main process: terminals, browser views, Git and forge calls; it starts the Python
  service if it isn't running, checks its health and restarts it if it dies;
- the React UI.

## Consequences

- Preview tabs are `WebContentsView`s driven through `webContents.debugger`; Electron's
  `<webview>` tag, which its docs advise against, is not used.
- "Loopback HTTP and WebSocket only" is the boundary with the Python service. Between Electron's
  main process and the React UI, what only the main process knows (such as the service's
  supervision status) goes over Electron's IPC, through a context-isolated preload.
- Memory and download size are the known cost. Heavy work stays out of the UI process, and
  long-lived state (terminals, browser sessions, agent processes) lives outside it, so a UI
  reload loses nothing.
- The service keeps no login, as the dashboard has none today, so it stays on loopback.
- The repo gains a Node toolchain for the app (pnpm and Turborepo are already set up); end-to-end
  tests use Playwright's Electron support against the fake CLIs.
- The forge interface (ADR 0003) lives in the main process, in TypeScript.
- Revisit if Tauri gains stable multi-webview support with CDP on every OS, or if memory use
  becomes a problem in M7's dogfooding.
