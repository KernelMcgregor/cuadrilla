# packages/forge

One interface for the Git hosts openfleet works with: issues, pull or merge requests, review
threads and checks ([ADR 0003](../../docs/adr/0003-git-host-interface.md)). It runs in the desktop
app's main process.

- `src/types.ts`: the host-neutral shapes screens and agent messages use.
- `src/forge.ts`: the `Forge` interface each host's adapter implements, and
  `ForgeUnsupportedError` for a feature a host lacks.
- `src/auth.ts`: the token from the user's CLI sign-in (`gh auth token`, or glab's stored token).
  It is never logged or put in an error.
- `src/untrusted.ts`: `asUntrusted` marks host text as data before it reaches an agent.

The GitHub and GitLab adapters follow. Their tests run against recorded responses and never call
a live API.

```sh
pnpm install
pnpm --filter @openfleet/forge run lint   # tsc
pnpm --filter @openfleet/forge run test   # vitest
```
