# ADR 0007: Vendored agent definitions are roles

**Status:** accepted, 2026-12-17

## Context

The build plan's adoption of Everything Claude Code (ECC) names its language reviewer agents,
`agents/python-reviewer.md` and `agents/typescript-reviewer.md`, among the parts to take. They
are Claude Code agent definitions, not skills, so the skill registry does not list them and #31
left them out (issue #137). Since #46, a lead gives work to a sub-agent with `spawn_agent` and a
role; the role prompts forbid Claude Code's built-in subagents (the Agent tool), so an agent
file in `.claude/agents/` would reach no openfleet agent.

## Decision

- **Where:** `.agents/agents/vendor/<set>/<name>.md`, beside the vendored skills
  (`.agents/skills/vendor/`), with the same `vendor.toml` (`upstream`, `commit`, `license`,
  `reviewed`) and the upstream licence in the folder and in `NOTICE`.
- **What they are:** roles. `roles.load` looks them up after the project's, the user's and the
  task's roles and before the packaged ones, in `services/agentd/src/agentd/roles.py`.
- **Review:** only the names in `reviewed` are roles; nothing else in the folder is loaded.
- **Upstream files stay as they are:** a Claude Code agent's `description`, `tools` and
  `model` are role keys already; the keys only openfleet reads (`worktree`, `provider`, the
  loadout, `skills`) go in a `[role.<name>]` table of `vendor.toml`, as `[claude.<skill>]`
  does for skills. Keys only Claude Code reads are dropped.
- **This repository:** ECC's two reviewers, from the commit its skill set pins, with the packaged
  `reviewer`'s read-only loadout and their language's patterns skill.

## Options not taken

- **`.claude/agents/`:** Claude Code's own subagents run inside one session, which openfleet's
  roles rule out, and every Claude session in the repo would see them.
- **Copy them into `.orch/roles/` with role frontmatter:** the files would no longer match
  upstream, and an update would be a merge by hand.
- **Packaged roles:** they would ship to every project, while vendoring is the choice of one.

## Consequences

- Any project can vendor agent definitions the same way; `list_roles` lists the reviewed ones.
- The ECC reviewers answer in prose (their own format), not the `reviewer` schema; a lead that
  needs the schema passes `output_schema`.
- `openfleet roles` has no project option, so it does not list them, as for `.orch/roles/`.
