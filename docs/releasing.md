# Releasing

cuadrilla ships as a Mac application, `cuadrilla.app`, attached to a
[GitHub Release](https://github.com/KernelMcgregor/cuadrilla/releases) of this repository
([#83](https://github.com/KernelMcgregor/cuadrilla/issues/83)). It is not published on PyPI
or any other package index: the distribution's name, `agentd`, is not this project's there.
`pnpm package` builds the app ([apps/desktop](../apps/desktop/README.md#packaging)).

- [The version](#the-version)
- [Cutting a release](#cutting-a-release)
- [How installs learn of a release](#how-installs-learn-of-a-release)

## The version

The version lives in one place, `version` in `services/agentd/pyproject.toml`. The package reads it from the
installed metadata (`agentd.__version__`, which `cuadrilla --version`, the dashboard's
settings, `/api/ping` and the launcher report).
Bump it, in `services/agentd/`, with:

```sh
uv version 0.2.0          # or: uv version --bump minor
```

This also updates `uv.lock`. An environment that installed the checkout before the bump
reports the old version until it is installed again (`uv sync`, or the `uv tool install` line
you used).

The desktop app reports the same version: set `version` in `apps/desktop/package.json` to it
too. A test (`apps/desktop/tests/release.test.ts`) fails while the two differ, and the app
compares this version with the latest release ([apps/desktop](../apps/desktop/README.md#updates)).

**The versioning rule.** While the version is 0.x, a release that brings new features or any
change of behaviour, of the commands, of the API or of the database schema raises the minor
version (0.2.0 → 0.3.0); a release with fixes only raises the patch version (0.2.0 → 0.2.1).
Schema changes stay additive in every release, so an older version keeps opening a database
a newer one has used. A released version number is never used again, not even after a
release is deleted. `cuadrilla version --check` compares versions as PEP 440 orders them, by
their release numbers first, so 0.10.0 is newer than 0.9.1.

What changed in each release is in [CHANGELOG.md](../CHANGELOG.md): a pull request with a
change users notice adds a change note to [changes/](../changes/README.md), the release folds
the notes under `## [Unreleased]`, and then moves those lines under its own version.

## Cutting a release

1. **The suite on a Mac.** CI's macOS job is optional, since hosted macOS runners often never
   start it, so run the suite once on your own Mac, from `services/agentd/` in a checkout of
   `main` (the suite uses a temporary home, never your own):

   ```sh
   uv sync --locked --extra app --extra menubar
   uv run pytest -n 4
   ```

   Then `uv sync` puts the checkout back without the extras, if you want.
2. **The release pull request**, on a branch from `main`:
   - fold the change notes into `## [Unreleased]`: from the repository's root,
     `python3 services/agentd/scripts/changelog_fold.py`, which also deletes them;
   - in [CHANGELOG.md](../CHANGELOG.md), move the lines under `## [Unreleased]` under a new
     heading `## [<version>] - <date>`, with the date of the release (YYYY-MM-DD), and leave
     `## [Unreleased]` empty above it;
   - update the link references at the end of the file: `[Unreleased]` compares
     `v<version>...HEAD`, and a new `[<version>]` compares the previous tag with `v<version>`;
   - bump the version with `uv version <new>` ([The version](#the-version));
   - set the same version in `apps/desktop/package.json`;
   - commit `CHANGELOG.md`, the deleted notes in `changes/`, `services/agentd/pyproject.toml`,
     `services/agentd/uv.lock` and `apps/desktop/package.json`, and open the pull request.

   Like every change, it reaches `main` once its CI run is green
   ([CONTRIBUTING.md](../CONTRIBUTING.md#git-and-pull-requests)). The tests check that
   `CHANGELOG.md` has a non-empty section for the version in `pyproject.toml`, so a bump
   without one fails there. If the tag is not pushed on the date written in the changelog,
   correct the date in the release pull request before it is merged, or in a follow-up pull
   request before tagging.
3. **Tag** the merged commit of `main` and push the tag. The tag is `v` plus the version:

   ```sh
   git fetch origin
   git log -1 origin/main          # the merged release commit
   git tag -a v0.2.0 -m v0.2.0 origin/main
   git push origin v0.2.0
   ```

4. **The app.** In a clean checkout of the tag, build it for each architecture you release,
   on a Mac of that architecture ([apps/desktop](../apps/desktop/README.md#packaging)):

   ```sh
   git switch --detach v0.2.0
   pnpm install --frozen-lockfile
   pnpm package                    # apps/desktop/dist/cuadrilla-0.2.0-arm64.dmg
   ```

5. **The GitHub Release**, titled `cuadrilla <version>`, with the changelog's section as its
   notes (`services/agentd/scripts/changelog_section.py` prints it, and fails when the
   section is missing or empty), and the `.dmg` files attached:

   ```sh
   python3 services/agentd/scripts/changelog_section.py 0.2.0 > notes.md
   gh release create v0.2.0 --verify-tag --title "cuadrilla 0.2.0" --notes-file notes.md \
       apps/desktop/dist/cuadrilla-0.2.0-*.dmg
   ```

   Publish it as a full release, not a draft or a pre-release: the release check only sees
   the latest full release.
6. **Verify** on the repository's Releases page. In a checkout of the tag, with a temporary
   `ORCH_HOME`, `uv run cuadrilla --version` prints the new version and
   `uv run cuadrilla version --check` says it is up to date.

## How installs learn of a release

`cuadrilla version --check` asks GitHub for the repository's latest release
(`GET https://api.github.com/repos/KernelMcgregor/cuadrilla/releases/latest`) and compares its
tag with the installed version; the details are in [usage.md](usage.md#version-and-upgrades).
The command line never asks on its own. `cuadrilla upgrade` prepares the upgrade of the
install it runs in ([upgrading](usage.md#upgrading)).
