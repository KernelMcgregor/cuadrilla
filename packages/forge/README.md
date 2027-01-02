# packages/forge

One interface for the Git hosts cuadrilla works with: issues, pull or merge requests, review
threads and checks ([ADR 0003](../../docs/adr/0003-git-host-interface.md)). It runs in the desktop
app's main process.

- `src/types.ts`: the host-neutral shapes screens and agent messages use.
- `src/forge.ts`: the `Forge` interface each host's adapter implements, and
  `ForgeUnsupportedError` for a feature a host lacks.
- `src/rateLimit.ts`: how much of a host's rate limit is left (`Forge.rateLimit()`, GitHub only),
  and `ForgeRateLimitError`, which says when to ask again.
- `src/auth.ts`: the token from the user's CLI sign-in (`gh auth token`, or glab's stored token).
  It is never logged or put in an error.
- `src/untrusted.ts`: `asUntrusted` marks host text as data before it reaches an agent.

- `src/github/`: `GitHubForge`, on Octokit. REST for issues, pull requests, diffs, review
  requests, plain comments and checks; GraphQL for review threads, whose resolved state REST
  lacks. Given a `ResponseCache`, each GET carries the last answer's ETag, and an unchanged one
  doesn't count against the rate limit.
  `GitHubForge.fromCli()` signs in with `gh`.

- `src/gitlab/`: `GitLabForge`, over REST v4 through a small `fetch` client. Merge requests
  stand for pull requests, resolvable discussions for review threads, and the jobs of a commit's
  latest pipeline for its checks (or, when the commit has none, of the latest pipeline of the
  open merge request it heads, which finds merged-results and merge-train pipelines). GitLab
  marks no bots in these APIs, so bots are the `botUsernames` it is given.
  `GitLabForge.fromCli()` signs in with `glab`.

- `src/linear/`: `LinearIssueSource`, a read-only source of issues for Assign to agent, over
  Linear's GraphQL API through a small `fetch` client. It is not a `Forge`: Linear issues belong
  to a team, not a repository, and are named by identifiers such as `ENG-123`. It lists a team's
  issues, gets one, lists its open blockers, and reads the key's user (`currentUser`), named as
  assignees are. Linear marks integrations as apps, and those are its bots.
  `LinearIssueSource.fromEnv()` reads a personal API key from `LINEAR_API_KEY`.

- `src/issues/`: `IssueTracker`, one interface for everything that holds a project's issues
  ([ADR 0015](../../docs/adr/0015-reviewed-design.md)): list, read, create, comment, set the
  status, sub-issues. A tracker says which statuses there are and what is left of its rate limit,
  and its errors tell an unreachable host, a used-up limit and a refusal apart, without the host's
  own text.
  - `GitHubIssueTracker`: REST with ETags, so asking again for unchanged issues costs nothing of
    the limit. The status is open or closed, or the value of a single-select field of a linked
    Project (GraphQL; `projectFields()` lists them), which needs `gh`'s `project` scope.
  - `LinearIssueTracker`: one Linear team's issues over GraphQL, with a personal API key. The
    status is the issue's workflow state; `states()` lists the team's in Linear's order with
    their types. Linear has no conditional requests: a read asks for the open issues 50 at a
    time, the closed ones changed last, and the states. What is left of the limit comes from its
    `x-ratelimit-requests-*` headers. An issue's `links` are the GitHub issues it is linked to.
  - `LocalIssueTracker`: cuadrilla's own issues, one Markdown file each in `.agents/issues/`.
    `T-12-fix-login.md` is issue T-12: `title`, `status`, `labels`, `assignees`, `milestone`,
    `parent`, `blocked_by`, `created` and `updated` in YAML front matter, then the body, then the comments. The
    statuses are the board's columns, and an issue in the last one is closed. Fields cuadrilla
    doesn't know and the text around them are kept, and links are never followed.
- **`IssueWriter`**: what a chat's lead needs to file and change issues (ADR 0043): `about()` (who can read
  them, whether they are on, the labels), `update()`, `addSubIssue()` and `addBlocker()`. Every tracker is one,
  and `GitLabIssues`, which is no tracker of the board.

Adapter tests answer every request from recordings in
`test/fixtures/` (`test/fake-fetch.ts`) and fail on any other request, so they never call a live
API.

```sh
pnpm install
pnpm --filter @openfleet/forge run lint   # tsc
pnpm --filter @openfleet/forge run test   # vitest
```
