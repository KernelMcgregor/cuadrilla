<!-- Base branch: next for an issue, main for next or a small fix. See docs/branching.md. -->

Closes #<issue>. Part of #<epic>.

## What and why

## Checks

In `services/agentd/` (AGENTS.md "Checks"):


- [ ] `uv run pytest -n 2` on the test files of what changed; CI green on the latest commit
- [ ] `uv run ruff check` and `uv run ruff format --check`
- [ ] `spec-reviewer` run, blockers fixed
- [ ] A change note in `changes/` if users notice the change (not `CHANGELOG.md`)
