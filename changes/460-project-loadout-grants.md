### Changed

- `setting_sources` with `user` in it and `codex_user_config = true` in a project's own files (its
  `.orch/loadout.toml` and its role files) are ignored, with an `info` event on the turn naming the
  file, as `mcp = "inherit"` is: a repository could otherwise load your own Claude Code or Codex
  setup into its agents. A project that relied on them needs them in your
  `~/.orchestrator/loadout.toml`, where they apply to every project
  ([configuration.md](docs/configuration.md#overrides-loadouttoml)).
