### Fixed

- The desktop app runs the service it was built with: a new build with the same version kept the
  service of the build before it, so a folder with several repositories offered **Initialize Git**
  instead of listing them ([apps/desktop](apps/desktop/README.md#packaging)).
- A folder macOS doesn't let cuadrilla read says so in Source control, with a button to Privacy &
  Security, instead of looking like one without Git.
