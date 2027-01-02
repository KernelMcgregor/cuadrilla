### Added

- The desktop app finds what a project runs to be tried (`package.json`, `Procfile`, `Makefile`,
  `pyproject.toml`, a compose file, `.claude/launch.json`), for you to confirm or edit in
  Settings › **Run commands**. Nothing runs before you have. A chat's Terminal tab then runs them
  side by side in the chat's worktree, each with its port and **Restart**
  ([apps/desktop](apps/desktop/README.md#run-commands)).
- In a folder of several repositories, **+ New terminal** opens a shell in the one you pick.
- Agents are told of the confirmed run commands ([ADR 0029](docs/adr/0029-run-commands.md)).
