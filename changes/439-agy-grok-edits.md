### Added

- A chat's record shows the edits of Antigravity CLI and Grok Build agents with their files,
  counts and diffs, as it does for the other providers
  ([docs/providers.md](docs/providers.md#antigravity-cli-agy)).

### Fixed

- Consecutive shell commands of an Antigravity CLI agent are one entry in the chat's record, and
  a Grok Build agent's command is no longer shown as passed whatever its exit code.
