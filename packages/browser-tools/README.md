# packages/browser-tools

The browser tools agents use on the desktop app's preview: an MCP server over local HTTP, which
the app serves ([ADR 0005](../../docs/adr/0005-agent-browser-tools.md)). Passing it to Claude
turns, signed for each agent, is agentd's part (#153).

- `src/server.ts`: the server. It speaks stateless Streamable HTTP: one JSON-RPC message per
  POST and a JSON reply, with no session and no event stream. It answers only on the loopback,
  only to a non-browser client (no `Origin`), and only to a signed caller.
- `src/auth.ts`: the signature, `HMAC-SHA256(secret, agent + "\n" + worktree)`, in the
  `Authorization: Bearer` header, next to `X-Openfleet-Agent` and `X-Openfleet-Worktree` (which
  is URI-encoded). agentd will sign the same way, and its tests will check the vector these do.
- `src/tools.ts`: the tools, against a `PageHost` that owns the tabs and decides what each agent
  may see (in the app, `apps/desktop/src/main/previews.ts`).
- `src/cdp.ts`: a page's DevTools protocol (`Cdp`), its console and dialog (`PageState`), the
  accessibility outline and how an element is found.

| tool | what it does |
|---|---|
| `list_pages` | the pages the agent may use: those it opened, and those shared with it |
| `open_page` | opens an http or https URL in a new page of the agent's worktree, in the background |
| `navigate_page` | loads a URL in a page and waits for it |
| `read_page` | URL, title and accessibility outline, with a `[ref=e12]` for each element |
| `screenshot_page` | a PNG of what the page shows |
| `click`, `hover` | by `ref` or CSS `selector` |
| `type` | text into an element; `clear` first, `submit` (Enter) after |
| `handle_dialog` | accepts or dismisses an alert, confirm or prompt |
| `read_console` | console messages, exceptions and log entries, the last 200 |

```sh
pnpm --filter @openfleet/browser-tools lint   # tsc
pnpm --filter @openfleet/browser-tools test   # Vitest, with a fake CDP and page host
```
