### Added

- Parallel steps work in a folder without Git. Each step works on a copy of the chat's copy, and
  their changes are joined into the chat's copy when they are done. Two steps that changed the
  same lines leave both versions marked in the chat's copy for you to settle
  ([workflows.md](docs/workflows.md#parallel-steps)).
