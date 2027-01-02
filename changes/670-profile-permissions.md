### Added

- What agents may do without asking follows the project's automation profile in every agent
  program: read and edit files, also run safe commands, or everything but a deny list
  ([providers](docs/providers.md#permissions)).
- When Claude Code, OpenCode or Gemini CLI needs your approval, the turn stops and the Inbox asks.
  What you allow stays allowed in that chat.

### Changed

- Agents can no longer use `sudo`, force a push, delete a repository or publish a package, in the
  programs that take a deny list ([the list](docs/providers.md#the-deny-list)).
