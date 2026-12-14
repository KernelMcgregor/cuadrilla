<!-- Base branch: the task branch (task/<slug>) for an issue, main for a task branch or a small fix. See docs/branching.md. -->

Closes #<issue>. Part of #<epic>.

## What and why

## Checks

In `services/agentd/` (or `pnpm lint` and `pnpm test` from the root):


- [ ] `uv run pytest -n auto`
- [ ] `uv run ruff check` and `uv run ruff format --check`
- [ ] `spec-reviewer` run, blockers fixed
- [ ] `CHANGELOG.md` updated if users notice the change
