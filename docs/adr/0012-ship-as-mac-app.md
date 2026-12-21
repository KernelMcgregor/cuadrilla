# ADR 0012: Ship as a Mac application on GitHub Releases

**Status:** accepted, 2026-12-21

## Context

openfleet's code came with Spartito's way of shipping: a Python package on PyPI, upgraded with
`uv tool upgrade` or `pip install --upgrade`, and checked with `openfleet version --check`
against PyPI's JSON API. ADR 0000 removed the publishing workflow, and the distribution's name,
`agentd`, is not this project's on PyPI (ADR 0004). A check or an upgrade command that names
that index would offer whatever someone else publishes under the name.

openfleet is now an IDE: an Electron app (ADR 0002) that supervises the Python service. Users
of an IDE expect to download an app and open it, not to install a Python tool.

## Options

1. **PyPI under a name the project owns.** Keeps the command-line install. But the app would
   still have to be shipped some other way, and users would need Python and uv first.
2. **A Mac application, attached to a GitHub Release.** `openfleet.app` bundles the service's
   source and a pinned `uv`, which sets up Python and the service's environment on first launch.
   The repository's Releases are the one place versions are published.
3. **A git install only.** Simple, but no app, and nobody learns of a new version.

## Decision

Option 2 (the owner's decision on #83).

- `openfleet version --check` asks GitHub's API for the repository's latest release
  (`/repos/<owner>/<repo>/releases/latest`), with the rules the PyPI check had: a fixed
  `User-Agent`, no redirect, a timeout and a read limit. `openfleet upgrade` names no index.
- The desktop app compares its version, which is the service's (`services/agentd/pyproject.toml`),
  with the same latest release, and shows a link to the release when it is newer. It asks once
  at launch, in the packaged app only, unless `OPENFLEET_UPDATE_CHECK=off`, and whenever
  **Check for Updates…** in the app menu is chosen. The command line still never asks on its
  own.
- The app links only to pages of the project's Releases, in the user's browser. It downloads
  and installs nothing: automatic updates wait for signing (#68).
- The build is unsigned until #68; the first open is right-click › Open.

## Consequences

- The app makes one request on its own, to `api.github.com`, at launch. It carries no version,
  platform, path, home or token. This is the one exception to "no request on its own", and the
  variable turns it off.
- GitHub's API allows 60 unauthenticated requests an hour per address. One check per launch
  stays far below that; a refusal (HTTP 403) is shown only when the check was asked for.
- Releases are cut by hand for now (`docs/releasing.md`): a tag and `gh release create`, with
  the app attached once `pnpm package` builds it (#340).
- The version is kept in two files, `services/agentd/pyproject.toml` and
  `apps/desktop/package.json`; a test fails when they differ.
