# ADR 0014: Any agent, any model, one history

**Status:** accepted, 2026-12-21

## Context

openfleet runs Claude Code, Codex and OpenCode behind one provider interface
(`providers/base.py`, docs/providers.md). The owner wants to pick any program and model for a
chat, Cursor and Gemini included, and to see every past chat whatever ran it. The programs keep
their own session files, each in its own folder and format, and not for long: Claude Code deletes
session files older than 30 days by default (its `cleanupPeriodDays` setting).

## Decision

- **More programs through the same interface.** Cursor's `agent` CLI and Google's `gemini` CLI
  become providers: both have a headless mode with streamed JSON events and resume by session.
  Cursor's can be turned off by a team admin; the provider reports that.
- **Antigravity CLI for personal Google accounts** (amended 2026-12-22, #390). Since 18 June 2026
  Gemini CLI serves only Gemini Code Assist licences and paid Gemini API and Vertex AI keys; free,
  Google AI Pro and Ultra accounts use Antigravity CLI, `agy`. It becomes a provider beside
  `gemini`: its headless mode streams JSON events in and out (`--input-format stream-json
  --output-format stream-json`) and resumes by conversation (`--conversation <id>`). It takes MCP
  servers only from the user's or the worktree's files, so its agents run without the `orch`
  server until a way to give it one per turn is found: they answer their task but cannot message
  other agents or start sub-agents.
- **Grok Build beside Cursor** (added 2026-12-22, #377). Cursor became Grok Build on
  2026-11-30, and its new CLI, `grok`, runs Cursor's agent harness with other options;
  `cursor-agent update --channel grok` replaces Cursor's CLI with it. `grok` becomes a provider
  of its own beside `cursor`, as Cursor's successor. `cursor` stays while Cursor's CLI still
  ships. Grok Build takes MCP servers only from its `config.toml`, so each Grok agent gets a
  Grok home of its own (`GROK_HOME`) whose `config.toml` adds the `orch` server to the user's,
  with links to the rest of the user's home (login, sessions).
- **Models from OpenCode.** DeepSeek, Grok and the other providers OpenCode reaches (through
  models.dev), local models too, are used through the OpenCode provider. The service lists the
  models connected there.
- **A model per chat and per agent.** The composer picks program, model and effort; the folder's
  defaults live in Settings, and only installed, signed-in programs are offered.
- **Cleaning up a merged task keeps its chat** (added 2026-12-23, #387). The cleanup removes the
  task's worktrees, its branches and the workers, and archives the lead instead of deleting it, so
  the chat stays in the archived list, searchable, and a message reopens it. Its open questions and
  a workflow run that has not ended are closed; memory cards stay. Deleting a chat is a separate
  action. *Option weighed:* deleting the lead too, as the cleanup did at first, which took the
  record with it.
- **openfleet keeps the record.** Every message, reply, tool use and team message is stored in
  openfleet's own database in one shape for every program, kept until you delete it, and
  searchable. Reopening a chat resumes the program's session when it still exists; otherwise a new
  session starts from a summary of the chat's record.

## Consequences

- History no longer depends on any program's retention.
- A provider that cannot resume still works: every turn after the first starts from the summary.
- The record can hold secrets. It keeps what a tool was given (up to 20,000 characters) and what
  it returned (up to 4,000) until the chat is deleted, search finds it, and backups of the
  database have it too. Tokens of well-known formats (Anthropic, OpenAI, GitHub, AWS, Slack and
  Google keys, JWTs, private keys) are replaced by `[redacted]` in both before they are written
  (`redact.py`), and in the short tool lines of the agent's log. This lowers the risk and does
  not remove it:
  - Anything else stays as it is: a password, a token of another format, the contents of a
    `.env` file. Guessing from names (`password = …`) was ruled out: it would garble the code
    and commands the record is there to keep.
  - Messages and replies are kept whole, as they were said, and so is the error of a failed
    turn, which can quote what the CLI printed.
  - The CLIs' raw output in `logs/run-<id>/` is not redacted, nor is an entry written before
    this was built.
- The record grows the database; archiving (M7's work on state) covers its size.
