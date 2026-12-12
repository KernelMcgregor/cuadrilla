@AGENTS.md

## Claude Code

- Project skills, in `.claude/skills/`: `work-an-issue` (issues, branches, PRs, the board),
  `check`, `schema-change`, `cli-command` and `pre-push-scan`.
- Agent: `spec-reviewer`, in `.claude/agents/`. Run it before every PR.
- Plugins enabled for everyone in `.claude/settings.json`: `superpowers` (brainstorming, plans,
  TDD, debugging, verification, subagent-driven development), `skill-creator`, `frontend-design`,
  `playwright`, `pyright-lsp`, `typescript-lsp`. Use superpowers' skills for planning and
  verification; this repo's rules win where they differ.
