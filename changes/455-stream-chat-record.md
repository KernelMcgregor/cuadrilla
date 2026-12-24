### Added

- `GET /api/live?chat=<chat id>` also pushes the chat's record, `event: record`: its latest
  entries, then the ones that are new or changed ([usage.md](docs/usage.md)).

### Changed

- The desktop app's Chat tab shows what agents do within about a second, pushed by the service,
  instead of reading the whole conversation again every few seconds
  ([apps/desktop](apps/desktop/README.md#the-chat-tab)).
