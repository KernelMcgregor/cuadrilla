### Added

- Connections, over the service's API: connect a service for a folder's leads (WorkOS, Azure, Vercel,
  Supabase, Sentry, or any MCP server by its address or command), for test or for production, sign in to
  it, see whether it is connected, and disconnect it. Claude Code runs the sign-in and keeps it;
  cuadrilla stores no token ([docs/mcp.md](docs/mcp.md#connections)).
- `cuadrilla mcp login NAME` signs in to a remote MCP server, and `cuadrilla mcp --refresh` checks the
  status of every server now ([docs/usage.md](docs/usage.md#mcp-servers)).
- A sign-in that runs out while an agent works says so in its turn and waits in the Inbox; once you have
  signed in again, the agent goes on ([docs/mcp.md](docs/mcp.md#a-sign-in-that-runs-out)).

### Changed

- `cuadrilla mcp remove` also signs out of a server that `cuadrilla mcp login` added to your Claude Code
  configuration, and takes it out there ([docs/usage.md](docs/usage.md#mcp-servers)).
