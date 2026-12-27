### Added

- When a skill of the project says otherwise than its automation profile on commits, pushes, pull
  requests, merges or permissions, the skill wins and Settings › **Automation** shows it: *Set by
  skill*, the skill's line, and a **Profile wins** switch for the project. Skills and tools warns of
  it too. The deny list and the branches to merge into never move
  ([ADR 0026](docs/adr/0026-automation-profiles.md#when-a-skill-says-otherwise-679)).
