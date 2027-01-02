# Research: codebase-memory-mcp as the agents' code graph

Spike for #787, 2026-12-30. It decides whether to build the Code graph capability (#792) that
[ADR 0035](../adr/0035-codebase-agent.md) leaves open.

## Recommendation: no-go for #792 as it is written

The graph is quick to build, stays out of the repositories, and answers "who calls this" well. It
doesn't yet do what M13 wants it for:

- **It doesn't connect repositories reliably.** A call through a wrapper function, or a route behind a
  router prefix, isn't linked. The links it does find are gone after the next re-index.
- **It doesn't see the agents' work.** An agent works in a worktree, and each worktree is a project of
  its own, to be indexed again.
- **It doesn't save over the six tasks.** Time and price came out about the same, with more tokens read.
  It saves clearly on two of them, callers and impact.
- **It can't be kept to one project, or beside a copy of your own.** One store and one process serve the
  whole account.

If the owner agrees, #792 is not built and the Code graph capability of ADR 0035 is dropped for now, which
that ADR allows for. The rest of M13 doesn't depend on it: the project map (#791) then works from what the
lead read.
[When to look again](#when-to-look-again) lists what would change the answer.

## What was tried

[codebase-memory-mcp](https://github.com/DeusData/codebase-memory-mcp) 0.13.0 (MIT), the macOS arm64
binary, with Claude Code 2.1.330 on an Apple silicon Mac. Everything ran in a temporary folder, with
its own `HOME`, `CBM_CACHE_DIR` and `ORCH_HOME`. Its installer was not run.

| Repository | Files | Index | Time | Size |
|---|---|---|---|---|
| a clean clone of this one | about 1,400 | 23,485 nodes, 129,090 edges | 6.4 s | 127 MB |
| `shop-web`, made up (React) | 10 | 30 nodes, 49 edges | 1.3 s | 3 MB |
| `shop-api`, made up (FastAPI) | 15 | 65 nodes, 189 edges | 1.3 s | 3 MB |

## Six tasks, with and without it

The issue's five tasks, with the trace done twice: once in this repository, and once across the two
made-up ones. Each ran twice each way, in a new headless Claude Code session (Sonnet) with `Read`,
`Grep`, `Glob` and `ToolSearch`. The graph's runs also had its read-only tools, and a line in the prompt
that said to prefer them for structural questions. The figures are means of two runs; input tokens
include cached ones.

| Task | Input tokens: without → with | Output tokens | Seconds | Answers |
|---|---|---|---|---|
| Callers of a function (12) | 27,278 → 20,363 (−25%) | 2,164 → 857 | 14.5 → 8 | All correct |
| Impact of a change, two levels (7) | 44,648 → 26,517 (−41%) | 2,149 → 1,016 | 16 → 9 | All found; one graph run swapped two line numbers |
| Unused functions in two files (5) | 167,725 → 308,962 (+84%) | 6,845 → 6,669 | 52 → 58.5 | Without: 4 of 5, twice. With: 5 of 5, twice |
| Where a setting is read | 36,503 → 50,730 (+39%) | 1,004 → 1,159 | 9 → 9.5 | All correct |
| Trace, frontend to backend, one repository | 73,939 → 120,766 (+63%) | 2,776 → 3,535 | 22 → 23.5 | All correct |
| Trace across the two repositories | 30,037 → 32,202 (+7%) | 1,702 → 1,806 | 12.5 → 13 | All correct |
| **Sum** | **380,129 → 559,539 (+47%)** | **16,639 → 15,040** | **126 → 121.5** | |

- **Callers and impact are where it helps.** One `trace_path` call replaced most of the searches.
- **Unused functions: a better answer, for more.** `page_fresh` in `desktop.py` is also the name of a
  method, so text search took it for used. The graph told them apart. But its own list can't be trusted
  as it is: a function that is passed as a value has no caller there, and one that only a test calls has
  one. The agents checked each with `Grep`. The two graph runs were far apart: 100,837 and 517,087
  tokens.
- **The traces got nothing from it.** The hops are an IPC channel, a class attribute and a router
  prefix. The agents read the files either way.
- **The sum is mostly two tasks.** Unused functions and the trace in one repository make up nearly all of
  the +47%, and one long run a good part of it; without the unused functions it is +18%. Most of these
  tokens are cached ones, which are cheap: the price Claude Code reported for the six was $0.43 with the
  graph and $0.44 without.

The project's [own study](https://arxiv.org/html/2603.27277v1#S4.SS1) reports ten times fewer tokens, over
31 repositories. This was not seen here.

**How far to trust this:** two runs of each, one model, one real repository that is easy to search, and
a tiny made-up pair. The large differences are worth acting on, the small ones are not. Agents in
cuadrilla also have a shell, which these runs did not.

## Across repositories

Links between repositories are a separate step, `index_repository` with the mode
`cross-repo-intelligence`. The same request, written in the ways that are common:

| Client \ Route | Path in full on the route | `APIRouter(prefix=…)` | `include_router(…, prefix=…)` |
|---|---|---|---|
| `fetch` with a literal path | linked | no | no |
| `fetch` with a base URL in front | linked | no | no |
| An axios instance | linked | no | no |
| A wrapper, `request(path)` | no | no | no |

- **In the made-up pair, one call of four was linked,** the health check. `listOrders`, `cancelOrder`
  and `archiveOrder` go through a wrapper, and the orders routes are behind a prefix.
- **The links don't last.** They are in the project's own index, and an edit that made the watcher
  re-index it set them back to `never_run`. Linking again takes milliseconds, but nothing does it.
- **`trace_path` didn't show the other side** of a pair that was linked, in either direction. A query for
  `CROSS_HTTP_CALLS` did.
- **Indexing the parent folder** as one project linked no call to a route.
- **`public_paths`,** its setting for a proxy that removes a prefix, didn't link the prefixed routes in
  the one form tried. It is a file in the repository, which we don't want to add anyway.

## How it runs

**Good:**

- **The release can be checked.** The archive matched `checksums.txt`, and `gh attestation verify` passed
  against its build workflow. The binary is 353 MB unpacked, with an ad hoc signature (no Apple
  developer identity).
- **The index stays out of the repositories.** After indexing, `git status` was clean in all three, and
  nothing was written to `HOME`. It writes into a repository only when asked to
  (`persistence: true`).
- **It follows changes.** While an MCP session is open, an uncommitted edit, a new file and a branch
  switch were each in the graph within 5 to 9 seconds.
- **It makes no network request of its own,** its documentation says. The only network socket seen was its own
  web page on this machine.

**To work around:**

- **Worktrees.** An agent that cuadrilla started got the tools, and found that its own directory was not
  indexed. The nearest project was the main checkout, without the agent's changes. A worktree of this
  repository takes another 7 seconds and 130 MB, and has to be deleted with the worktree.
- **One store for the account.** Every process must use the same version and the same `CBM_CACHE_DIR`: a
  second location is refused while one is in use. If you run a copy of your own, either it or
  cuadrilla's fails to start.
- **No walls between projects.** The probe's agent listed all 11 indexed projects, with their paths. An
  agent of one project could query another's.
- **Its tools can write.** Of the 17, `delete_project`, `index_repository`, `manage_adr` and
  `ingest_traces` change the store. cuadrilla has no list of allowed tools for each server yet
  ([mcp.md](../mcp.md#limits-of-phase-1)).
- **A web page is on by default,** at `127.0.0.1:9749`, and shows the graph to anything on the machine.
  `config set ui_enabled false` turns it off.
- **Its installer changes other programs' settings:** it adds skills, hooks and MCP entries to each agent
  it finds. We would take the binary only.

**On our side:**

- `cuadrilla mcp add` refuses a literal `--env CBM_CACHE_DIR=…`, and the background service passes on few
  variables. Running it through `/usr/bin/env CBM_CACHE_DIR=… <binary>` works.
- Only Claude Code's agents get MCP servers that are added (mcp.md, phase 8), so "for every agent" is not
  possible yet.

## Beside memory and the map

They answer different questions, and the graph replaces neither.

| | Answers | Kept in | Written by |
|---|---|---|---|
| Memory, `.knowledge/` | Why it is so, what to avoid | The repository | Agents and you |
| The map, `.knowledge/map.md` and later #791 | What the parts are, and where | The repository, or the folder | The lead |
| A code graph | What calls what, at this moment | Outside, for each checkout | A parser |

- **The map can't be drawn from this graph alone.** The links between repositories are the point of
  #791, and the graph misses the common ones. The lead has to read them.
- **`manage_adr` is not for us.** It keeps decisions in its own store, where neither Git nor the other
  agents see them. Ours are in `docs/adr/` and `.knowledge/`.

## When to look again

Any one of the first two would be a reason to repeat the tasks:

1. Links between repositories follow wrappers and router prefixes, and survive a re-index.
2. A project is large enough for text search to be slow or too long. This repository is not.

And before it is built, whatever the reason:

3. A store for cuadrilla that runs beside your own copy, and a server that sees one project only.
4. An index for each worktree that is made and deleted with it, or a query that lays a worktree's changes
   over the main checkout's index.
5. In cuadrilla: allowed tools for each server (mcp.md, phase 5) and the other programs (phase 8).

Until then, anyone who wants the graph for callers and impact in one repository can add it with
[`cuadrilla mcp add`](../mcp.md#adding-a-server), with the limits above.
