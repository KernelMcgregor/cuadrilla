# apps/desktop

The desktop app: the window around the agents, with Git, terminals, a browser preview and
memory. It is built on Electron with a TypeScript and React UI
([ADR 0002](../../docs/adr/0002-desktop-shell.md)). So far it is the IDE's layout, with the
Tasks and Preview panels and placeholders for the rest, and a status bar that shows the health
of the Python service in [`services/agentd`](../../services/agentd).

## Running it

You need what `services/agentd` needs (Python 3.14 and uv, with `uv sync` run there), plus
Node and pnpm. From the repository's root:

```sh
pnpm install
export ORCH_HOME="$(mktemp -d)"
export ORCH_DESKTOP_NOTIFICATIONS=off
export OPENFLEET_SERVICE_PORT=8790
pnpm dev
```

Set a temporary `ORCH_HOME` and a port other than 8787 while you develop, as for the service
([CONTRIBUTING.md](../../CONTRIBUTING.md#setup)). The app checks this: unless it is packaged, it
refuses to start, and prints why, when either variable is unset, `ORCH_HOME` is
`~/.orchestrator` or the port is 8787 (`src/main/settings.ts`).

## The service

Electron's main process supervises the service (`src/main/service.ts`):

- It asks `http://127.0.0.1:<port>/api/ping` who is there. A service of the same `ORCH_HOME`
  is used as it is, and left running when the app quits.
- Another home's service or another program on the port is an error; the app never starts a
  second service over it.
- When nothing answers, it starts `uv run python -m agentd web --host 127.0.0.1 --port <port>`
  in `services/agentd`, and stops it when the app quits.
- It checks the service's health every two seconds. When a service it started exits or stops
  answering, it starts a new one: at once, then after 1, 2, 4… seconds. After five failed starts
  in a row it gives up and shows the error.

| Variable | Default | Meaning |
| --- | --- | --- |
| `ORCH_HOME` | `~/.orchestrator` (packaged app only) | The service's home, passed to a service the app starts |
| `OPENFLEET_SERVICE_PORT` | `8787` (packaged app only) | The service's port on 127.0.0.1 |

The UI gets the service's status from the main process over Electron's IPC (`src/preload`).

The UI reaches the service through the main process too (`src/main/agentd.ts`). The page can't
fetch it itself: its content security policy allows only its own origin, and the service
refuses a POST whose `Origin` isn't its own address.

- The main process calls the few routes the IDE uses: `GET /api/state`, `POST /api/agents`,
  and an agent's `stop`, `compact`, `archive` and `model`. It refuses any other route.
- While the service runs, the main process reads its live state (`GET /api/live`). It sends
  each new state to the windows and keeps the last one for a window that opens later.
- After a dropped stream it reconnects with the last state's id. It waits the service's
  `retry` time, doubled for each attempt in a row that brought nothing, up to 30 seconds.

## The layout

Three areas (`src/renderer/layout/`): tasks and issues on the left; session, terminal, preview,
graph and pull request as tabs in the centre; message bus, token ledger, questions and memory on
the right. The side areas stack their panels, and a panel's title folds it.

- Drag a splitter, or focus it and press the left and right arrow keys, to resize a side column.
- Drag a panel's header or tab onto another panel (it lands before it) or onto an area (it
  lands last). The panel's `⋯` menu does the same from the keyboard: earlier, later, or to
  another area.
- **Reset layout** in the top bar restores the default.

The layout is saved per repo, 300 ms after a change, by the main process
(`src/main/layouts.ts`): `<ORCH_HOME>/desktop/layouts/<digest>.json`, where the digest is the
first 16 hex characters of the SHA-256 of the repo's key. The file is in the home, so a
development run with a temporary home leaves your real layout alone. A missing, damaged or
older file gives the default layout. Until the app can choose a repo, every layout is saved
under the key `default`.

## The Tasks panel

The Tasks panel (`src/renderer/tasks/`) shows each project's agents as a tree that follows the
live state. An agent sits under the agent that started it; one whose parent is elsewhere (the
orchestrator, an archived agent) is at the top. Archived agents are not shown.

- **Status dot:** running, waiting, done, failed or stopped. An agent shows as idle when its own
  turn ended well but its agents still work.
- **Model:** the one its next turn runs with.
- **Context:** how full its conversation is, or "compacted".
- **"Waiting on you":** a badge while it has a question open for you.

The `⋯` menu of a row stops the agent, compacts its conversation, archives it, or changes its
model and effort. An empty model or effort goes back to the default. To archive an agent with
unmerged work, you confirm first. While the service is not running, the tree is dimmed: it may
be out of date.

**New task** starts a task: a lead agent in a worktree of its own, branched from the base
branch. The dialog has these fields:

- **Project:** one of the registered repos. Add one with `project add` on the command line.
- **Task:** what to do, in your own words. Issues come as a source with the Git integration.
- **Workflow:** only the default until workflow files exist.
- **Base branch:** starts at the project's own, and follows the project you pick until you
  edit it.

## The preview

The Preview panel (`src/renderer/preview/`) shows the app an agent builds, in a browser of its
worktree's own. Pick the worktree (each agent's, from the live state), type the app's address
(`localhost:3000` gets `http://`) and press Enter. `+` opens a blank tab; each tab has back,
forward and reload. The device menu shows the page at a phone's, a tablet's or a laptop's size
(390 × 844, 820 × 1180, 1280 × 800), never larger than the panel, or filling it (Responsive).

The browser is an add-on: the Preview tab shows only when an agent's worktree has a
`.claude/launch.json` (its dev servers, [configuration.md](../../docs/configuration.md#dev-servers-claudelaunchjson)),
or while a preview tab is open, one an agent opened, say (`src/renderer/preview/shown.ts`). Hidden,
it keeps its place in the saved layout and comes back there.

The pages are kept by the main process (`src/main/previews.ts`): one `WebContentsView` per tab,
drawn over the panel, so a tab keeps its page while another centre tab is in front.

- **One session per worktree:** cookies, storage and cache of the tabs of one worktree are
  shared, and never those of another. A worktree's session is kept in
  `<ORCH_HOME>/desktop/previews/<digest>`, the digest being the first 16 hex characters of the
  SHA-256 of the worktree's path, so a development run with a temporary home leaves your real
  sessions alone.
- **What a page is:** the app under development, or whatever it links to: data, never trusted.
  A tab opens only http and https addresses (and a blank page), and a page can't navigate
  elsewhere. It has no preload and no Node, and every permission it asks for (camera,
  location, notifications…) is refused. A page's new window opens as a tab of the same
  worktree.
- The page is drawn above the window's own content, so while a menu or the New task dialog is
  open, the preview steps aside.
- **The drawer** under the page shows the active tab's **Console** (each message's level,
  source and line, from the page's `console-message`) and **Network** (each request's method,
  URL, status, type and time, from its session's `webRequest`). Click a view to open it and
  again to close it; **Clear** empties the tab's log. Each tab keeps its newest 500 messages
  and 500 requests, across navigations (`src/main/previewLog.ts`). What a page logs is shown
  as text, never as markup.

### Agents in the preview

Agents use the preview through the browser tools ([packages/browser-tools](../../packages/browser-tools/README.md),
[ADR 0005](../../docs/adr/0005-agent-browser-tools.md)). The main process serves them as an MCP
server on `127.0.0.1`, on a free port, and drives the pages through `webContents.debugger`, so
no debugging port is opened (`src/main/browserBridge.ts`). At start the app makes a random
secret, and it passes the server's URL and the secret to the service it starts
(`OPENFLEET_BROWSER_URL`, `OPENFLEET_BROWSER_SECRET`). A service the app found already running
doesn't get them.

- **An agent sees only its own tabs and the ones you shared with it.** A tab an agent opens is
  its own: it opens in that agent's worktree session, in the background, and doesn't take the
  front from your tab. Until it's shown, it renders at 1280 × 800, so the agent can still read
  it and take screenshots. A tab that isn't shown waits in a hidden window of that size: a
  page outside any window has nothing to render into on Linux, so it can't be captured there. A tab you open is shared with no agent. Asking about any other tab
  gets `not shared with you`, whether that tab exists or not.
- A window opened by an agent's page belongs to that agent too, and also opens in the background.
- **Sharing:** a tab an agent opened shows the agent's name. The **Share** menu in the bar lists
  every agent but the tab's own, with a check mark on those it is shared with: pick one to
  share the active tab with it, or to stop. The button says how many it is shared with
  (`Shared (2)`). A shared tab can be used as well as read: share a signed-in tab only with an
  agent you'd let act on that account.

## Checks

```sh
pnpm --filter @openfleet/desktop lint       # tsc
pnpm --filter @openfleet/desktop test       # Vitest: supervisor, settings, layout, preview (jsdom)
pnpm --filter @openfleet/desktop test:e2e   # build, then Playwright: the app against the real service
```

The end-to-end test starts the app with a temporary `ORCH_HOME` on a free port, and keeps its
window hidden (`OPENFLEET_E2E=1`). Another changes the layout, restarts the app on the same
home and checks the layout came back. A third starts it with neither variable set and checks
that it refuses.

`e2e/tasks.spec.ts` runs a task end to end. It puts a `claude` first on `PATH` that runs the
test suite's fake CLI (`services/agentd/tests/fakecli`), so no real Claude runs. It then
registers a temporary repo, starts a task from the New task dialog, and watches the lead go from
running to done in the tree.

`e2e/preview.spec.ts` serves a page locally and opens it for two temporary worktrees. A cookie and
`localStorage` set in the first worktree's tab are seen by its second tab, and not by the
other worktree's.
