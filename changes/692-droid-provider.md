### Added

- Factory Droid as a provider, `droid`: agents run `droid exec` headless at the autonomy level
  their profile sets (`--auto low` for Hands-on, `medium` from Review on). The deny list goes in
  as Droid's block rules. When Droid stops at an action above its level, the Inbox asks you about
  it. Each agent gets a Factory home of its own with the `orch` MCP server added, linked to
  yours. Written from Factory's documentation and the published CLI; it hasn't run with a
  signed-in CLI yet, which #719 follows
  up ([docs/providers.md](docs/providers.md#factory-droid-droid)).
