# cuadrilla: notes for coding agents

cuadrilla (a working name) is an agent-first IDE: teams of coding agents (Claude Code, Codex,
OpenCode and more) that message each other, with Git, terminals, a browser preview and memory
built around them. You open a folder; each chat is a task a team works on (ADR 0013). The code started from
Spartito (see `NOTICE`); the sections from "The codebase" down describe that code as it is today.

## Read before you plan

- `docs/spec.md`: what the product does and its principles. The source of truth for behaviour.
- `docs/build-plan.md`: the milestones. Work only on issues whose "Blocked by" issues are merged;
  the pinned **Work order** issue (#69) lists every issue by wave. Issues in the same wave can run
  in parallel, even across milestones.
- `docs/branching.md`: the branch and pull request flow. Follow it exactly.
- `docs/adr/`: decisions already made.

If a request conflicts with the spec, stop and ask. If a decision changes the spec, update
`docs/spec.md` in the same change and add an ADR in `docs/adr/`.

## How to work

1. **Plan first.** Use plan mode: write a short plan (files to touch, tests to add, risks) and get
   it approved before writing code.
2. **Tests first** for runtime logic. Never call a task done with failing tests, skipped checks
   or TODOs left in its path.
3. **Small changes.** One concern per PR, reviewable in about five minutes.
4. **Verify before claiming.** Run the checks below and show the output.
5. **Branches and PRs follow `docs/branching.md`:** each issue in its own worktree
   (`.claude/worktrees/issue-<N>/`), an issue branch from `next`, a PR back into `next`; `next`
   into `main` when the owner chooses. Never push to `main` directly.
6. **Review before opening the PR, then own the review loop.** Run the `spec-reviewer` agent on
   the diff and fix its blockers. Merge `next` into your branch before every push (a PR that
   conflicts runs no CI). The Claude review and CI run on every push: wait with
   `.claude/skills/work-an-issue/pr-wait.sh <PR>`, which returns at the first thing to act on,
   so fix a requested change at once instead of waiting for CI. Repeat until it says `READY`
   (step 5a of `work-an-issue`); don't push again for nits after `no blockers`. Then merge an
   issue PR into `next` yourself. Never merge into `main`.
7. **Track work on its issue** with the `work-an-issue` skill: plan when you start, decisions when
   the plan changes, a report when you open the PR. One finding outside your task, one issue.

## The codebase (started from Spartito)

The service, `services/agentd`, runs Claude Code, Codex, OpenCode, Cursor, Gemini CLI, Antigravity CLI, Grok Build and Factory Droid agents headless and in
parallel, each in its own git worktree, steered through one orchestrator agent from a web
dashboard or the command line. The command is `cuadrilla`, and the Python package is `agentd`
(Python 3.14, uv). The product's name is `config.PROJECT_NAME`; what a rename touches is in
`docs/adr/0004-working-name.md`.

## Where things are

A pnpm and Turborepo workspace. The Python service is `services/agentd/`, a uv project; the code
paths in this file and in `.claude/` are relative to it. `apps/desktop/` and `packages/protocol/`
are placeholders for now. `docs/`, `README.md` and `CHANGELOG.md` stay at the root.

- `src/agentd/`: `cli.py` (the command), `mcp_server.py`, `web/` (dashboard), `gui/`
  (`cuadrilla app`, menu bar), `service.py` (the `Orchestrator` facade), `core/` (operations
  behind it), `runner.py` (one turn per process), `store.py` (SQLite schema and queries),
  `providers/` (Claude, Codex, opencode, Cursor, Gemini CLI, Antigravity CLI, Grok Build, Factory Droid), `roles/` (packaged role prompts).
- Layers: interfaces > runner > core > domain > infra. The interfaces use only the facade
  and never the store. Details: `docs/architecture.md`.
- `tests/`: one `test_<area>.py` per area; `tests/fakeprovider.py` and `tests/fakecli/` stand
  in for the CLIs; `tests/conftest.py` gives every test a temporary `ORCH_HOME`.

## Checks

Several agents share one machine, so **locally run only the tests of what you changed, with two
workers; CI runs everything** on every push, and a PR merges only when CI is green. From
`services/agentd/`:

```sh
uv run pytest -n 2 tests/test_<area>.py …   # the test files of the code you changed
uv run ruff check
uv run ruff format --check
for f in src/agentd/web/static/*.js; do node --check "$f"; done
```

For a change in `apps/desktop/`: `pnpm --filter @openfleet/desktop lint` and its Vitest files
(`pnpm --filter @openfleet/desktop exec vitest run --maxWorkers 2 tests/<file>`; `test -- <file>`
runs them all); the Electron end-to-end tests run in CI. Never `pytest -n auto` and never the
whole suite locally. To reproduce a CI failure, run only the failing tests
(`gh run view <id> --log-failed` names them). Add the cheap guards when they apply:
`tests/test_architecture.py` for imports across layers, `tests/test_command_name.py` for help and
messages, `tests/test_docs_links.py` for docs.
Owners working alone may still run `pnpm lint` and `pnpm test` from the root.

## Rules

- Schema changes are additive only. Add tables with `CREATE TABLE IF NOT EXISTS` in
  `store.py`'s `SCHEMA`, and columns through the `*_ADDED` lists that `Store` adds with
  `ALTER TABLE … ADD COLUMN`. Older databases and older code must keep working
  (`tests/test_store.py`).
- A change users notice adds a change note, `changes/<issue>-<slug>.md`, and leaves
  `CHANGELOG.md` alone, so that pull requests never conflict there (`changes/README.md`; the
  release folds the notes in; the versioning rule: `docs/releasing.md#the-version`).
- `tests/test_architecture.py` enforces the layer rule. Its list of exceptions may only
  shrink.
- Texts that tell someone to run the command name it through `config.CLI_NAME`: `CLI` in
  `cli.py`, and `{cli}` in help docstrings. `tests/test_command_name.py` guards this. The
  internal names stay as they are: the `orch` MCP server and its `mcp__orch__` tools,
  `ORCH_*`, `~/.orchestrator`, `orch.db` and the `orch/` branches.
- Docs are in English, and every command and option they show must exist.
  `tests/test_docs_links.py` checks the links of `README.md` and `docs/*.md`.
- The owner is the only author of every commit and pull request. Add no AI attribution: no
  `Co-Authored-By` or `Claude-Session` trailers, and no "Generated with" line in a pull request.
  `.claude/settings.json` turns Claude Code's own off (`attribution`).
- This is a public repository. Code, tests, fixtures, docs and commit messages hold no real
  names, company names, email addresses, local user paths, hostnames, credentials or recorded
  session data. Use the placeholders of the docs (`my-app`, `~/src/my-app`, `fix-login-3f2a`).
- Never develop or test against the real `~/.orchestrator` or a running dashboard or
  service. Set a temporary `ORCH_HOME` for anything you run, and use a port other than 8787.
  A manual run in a temporary home must also set `ORCH_DESKTOP_NOTIFICATIONS=off`, so that no
  notice reaches the desktop (`docs/desktop.md`).
  The suite replaces an inherited `ORCH_HOME` with a temporary one and fails a test that
  reaches a real home (`tests/home_guard.py`); tests must not undo the suite's environment
  patches. Only children that inherit `os.environ` get the temporary home, and no child gets
  the refusal: a child given an environment of its own must be given `ORCH_HOME`.
  Run the checkout's code with `uv run cuadrilla …` or `uv run python -m agentd …`, not
  an installed `cuadrilla`.
- Nothing visible on the desktop while testing. Do not run `cuadrilla app`, `cuadrilla menubar`,
  `cuadrilla service install|uninstall` or `cuadrilla app install|uninstall` for real, and do
  not open a browser or post notifications. The tests fake all of these.

## Documents

- `CONTRIBUTING.md`: setup, checks, conventions, pull requests.
- `docs/architecture.md`: processes, state, code layout, layers, limitations.
- `docs/codebase-map.md`: where things are in the code, with lines, and where M1 and M2
  plug in. Agents' short version: `.knowledge/map.md`.
- `docs/concepts.md`: orchestrator, leads, roles, worktrees, turns.
- `docs/usage.md`: every command and option, the dashboard.
- `docs/configuration.md`: model and effort, settings, loadout, roles, providers, files.
- `docs/providers.md`: the supported harnesses, availability, choosing and moving a provider.
- `docs/agents.md`: MCP tools, dependencies, notifications, decisions, compaction.
- `docs/capabilities.md`: agent capabilities (Claude in Chrome), their levels and safety.
- `docs/mcp.md`: MCP servers as capabilities: what works today, and the design of later phases.
- `docs/research/`: what the spikes found: `code-graph.md` (a code graph for the agents: no-go for now).
- `docs/desktop.md`: background service, notifications, `cuadrilla app`, launcher, menu bar.
- `docs/board.md`: the task board.
- `docs/plans.md`: plan review: plan mode, the required sections, the answers.
- `docs/automation.md`: automation profiles: the presets, done means, the hands-on loop, skills.
- `docs/overnight.md`: overnight mode: what it skips, what still holds, the morning summary.
- `docs/workflows.md`: workflows: writing one, the presets, steps, roles, lookup, validation.
- `docs/state.md`: backup and restore of the state, moving a home.
- `docs/research/`: what spikes found, such as `archify.md` (diagrams) and
  `connections.md` (signing in to services).
- `docs/releasing.md`: the version, PyPI and the release workflow.
- `CHANGELOG.md`: what each release changed.
- `ROADMAP.md`: where the project is heading.
