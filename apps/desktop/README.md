# apps/desktop

The desktop app: the window around the agents, with Git, terminals, a browser preview and
memory. It is built on Electron with a TypeScript and React UI
([ADR 0002](../../docs/adr/0002-desktop-shell.md)). So far it is a window that shows the health of
the Python service in [`services/agentd`](../../services/agentd).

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

## Checks

```sh
pnpm --filter @openfleet/desktop lint       # tsc
pnpm --filter @openfleet/desktop test       # Vitest: the supervisor and the settings
pnpm --filter @openfleet/desktop test:e2e   # build, then Playwright: the app against the real service
```

The end-to-end test starts the app with a temporary `ORCH_HOME` on a free port, and keeps its
window hidden (`OPENFLEET_E2E=1`). A second one starts it with neither variable set and checks
that it refuses.
