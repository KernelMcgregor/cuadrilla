### Fixed

- `cuadrilla decide` refuses an answer for a workflow's step or to a request for approval while the
  desktop app's service runs, and says to answer in the app. An agent could get past the check
  before by unsetting a variable
  ([docs/providers.md](docs/providers.md#when-an-agent-needs-your-approval)).
