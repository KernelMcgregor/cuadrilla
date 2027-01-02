### Added

- An MCP server that needs an API key works in every turn, also in those the background service starts:
  `cuadrilla mcp key NAME` keeps the key in the Mac's Keychain (on Linux, in the Secret Service), and only that
  server gets it ([docs/mcp.md](docs/mcp.md#keys)).
