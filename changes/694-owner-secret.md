### Security

- An agent can no longer answer its own request for approval, a workflow's step or change a
  project's run commands by calling the service: when the desktop app started the service, these
  need a secret that only the app holds
  ([docs/providers.md](docs/providers.md#when-an-agent-needs-your-approval)).
