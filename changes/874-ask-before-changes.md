### Added

- An agent asks you before it changes something in a service it reaches through an MCP server. A card
  in the chat and the Inbox shows the service, whether it is production, the value now and after, and the exact
  call. What you confirm is what runs, once. It holds in every permission mode, and overnight mode refuses
  ([docs](docs/mcp.md#what-agents-may-do-with-a-server)).

### Changed

- Every call to an MCP server you added asks first until you have looked at the server's tools. Before,
  the agent's permission mode decided.
- Claude Code's turns with an MCP server you added run no hooks but cuadrilla's, your own included: a hook could
  confirm a change in your place.
