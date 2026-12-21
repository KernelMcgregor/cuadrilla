# ADR 0003: One Forge interface for Git hosts, GitHub first, GitLab second

**Status:** accepted, 2026-12-14

## Context

Git is built into the IDE (spec 8): issues assigned to agents in one click, PRs with their checks,
and review comments, CodeRabbit's included, sent to the agent that owns the code. The product is
not tied to one Git host (spec principle 9): GitHub first, GitLab next.

Without a shared interface, GitHub's API shapes would spread through the graph, the issues panel,
the PR view and the messages sent to agents, and GitLab would mean a second copy of each.

## Options

1. **Call GitHub directly now, abstract later.** Fastest for GitHub; GitLab then needs a refactor
   of every screen that touched GitHub's shapes.
2. **Use an existing multi-forge library.** The one found, `agntn/forges`, is young, requires
   Node 26 or later and states no license.
3. **Write a thin `Forge` interface ourselves**, with one adapter per host.

## Decision

Option 3. A `Forge` interface in TypeScript, in Electron's main process (ADR 0002), covering:

- **Issues:** list, get, comments, labels, assignees, create.
- **Pull or merge requests:** list, get, diff, create, review requests.
- **Review threads:** list, reply, resolve.
- **Checks:** status and logs per commit.

Adapters, in order:

1. **GitHub**, with Octokit: issues, `pulls/{n}/comments` for review comments, `pulls/{n}/reviews`,
   check runs and statuses per commit, and GraphQL `reviewThreads` for whether a thread is
   resolved.
2. **GitLab**, over its REST API through a small `fetch` client: `merge_requests/:iid/discussions`
   for threads, diff positions from the base, head and start SHAs of the MR's `/versions`
   endpoint, and resolving with `PUT …/discussions/:id?resolved=true`.

   *Amended 2026-12-14 (#89):* this first named "a GitLab client library". The adapter needs
   a handful of endpoints, and `@gitbeaker/rest`, the main one, requires Node 24.16 or later and
   does not easily take the injected `fetch` that recorded-response tests need.

Authentication reuses the user's CLI sign-ins (`gh auth token`, `glab`).

*Amended 2026-12-20 (#24):* **Linear**, optionally, as a read-only source of issues for Assign
to agent, not a `Forge` adapter. Linear issues belong to a team, not a repository, and are named
by identifiers such as `ENG-123`. Linear has no pull requests, review threads or checks, and
openfleet only reads from it. So it gets its own `LinearIssueSource`: it lists, gets and lists
blockers, and returns the host-neutral issue shape with `identifier` in place of `number`. It
uses GraphQL through a small `fetch` client, like GitLab. Linear has no CLI sign-in, so the key
is a personal API key from `LINEAR_API_KEY`. Linear's agent mode needs a public webhook and
stays out of scope. In the desktop app (#299), a project picks a Linear team as its issue
source; an issue's key is then its identifier, and Assign to agent skips the label and comment
it writes on a repo host's issue.

## Consequences

- Screens and agent messages use the interface's types, never a host's. A third host is one more
  adapter.
- Tokens never go into agent prompts or logs.
- Issue, PR and review text reaches agents marked as untrusted data, never as instructions
  (spec principle 11).
- Bots such as CodeRabbit are recognised by account (on GitHub, `coderabbitai[bot]` with user
  type `Bot`; on GitLab, a configured username), not by the text of their comments.
- Adapters are tested against recorded API responses; tests never call live APIs.
- Where the hosts differ (GitHub's resolved state needs GraphQL, GitLab's positions need the
  versions endpoint), the adapter hides it; a feature one host lacks is reported by the adapter,
  not assumed.
