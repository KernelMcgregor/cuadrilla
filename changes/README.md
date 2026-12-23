# Change notes

A pull request with a change users notice writes its changelog entry here, in a note of its
own, and leaves `CHANGELOG.md` alone. Pull requests that run side by side then never conflict
over the changelog. The release folds the notes into `CHANGELOG.md`
([releasing.md](../docs/releasing.md#cutting-a-release)).

A note is named after its issue: `changes/<issue>-<a-few-words>.md`, for example
`changes/412-step-runner.md`. It holds one or more of Keep a Changelog's headings (`Added`,
`Changed`, `Deprecated`, `Removed`, `Fixed`, `Security`), each with its list items, written
exactly as `CHANGELOG.md` will hold them:

```markdown
### Added

- The desktop app's Usage view shows this week's spend
  ([apps/desktop](apps/desktop/README.md#the-usage-view)).
```

Links are relative to the repository's root, as in `CHANGELOG.md`, not to this folder.
`tests/test_changelog_fold.py` checks that every note can be folded and that its links name
files that exist.
