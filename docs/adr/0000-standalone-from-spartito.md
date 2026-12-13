# ADR 0000: Start from Spartito's code as a standalone repo

**Status:** accepted, 2026-12-12

## Context

openfleet needs an orchestrator that runs Claude Code agents headless in git worktrees, with state,
roles, MCP tools and a dashboard. Spartito (MIT) has all of these and a large test suite.

## Decision

Copy Spartito's code with its full history into a new repository, not a GitHub fork. Keep its
LICENSE text and copyright notice and credit it in `NOTICE`. Don't track or merge from Spartito;
the code is renamed and changed freely from here. Its later fixes may be read and applied by hand.

## Consequences

- The repository is not in Spartito's fork network and has its own issues and pull requests.
- No upstream merges, so renames and restructuring carry no merge cost.
- Spartito's release workflow (PyPI publishing under its name) is removed.
