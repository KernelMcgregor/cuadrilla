### Added

- cuadrilla checks itself whether work is done, as the automation profile's *Done means* says: the
  project's `checks`, the Preview without console errors, a review agent that reads the diff
  against what you asked, and your OK. What fails goes back to the agent, up to the profile's
  tries; then the chat asks you. The checks show in the chat's Progress
  ([ADR 0026](docs/adr/0026-automation-profiles.md#done-means-675)).
- A workflow's step can add checks or leave some out with `done_means`
  ([docs/workflows.md](docs/workflows.md#done-means)).

### Changed

- A step of a workflow, and a chat's commit, now wait until the work passes those checks. On
  Review, the default, that includes a review agent's turn after each change.
- Autopilot merges into a listed branch once the review has passed too, on the very files that are
  merged.
