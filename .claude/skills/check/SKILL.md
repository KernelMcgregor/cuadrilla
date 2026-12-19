---
name: check
description: Runs the checks for a change (the affected tests with two workers, ruff, dashboard scripts) and reads the result; CI runs the whole suite. Use before committing a change or when asked whether the branch is green.
---

Run each command from `services/agentd/` (the Python service), with a temporary `ORCH_HOME`, so that nothing
touches the real `~/.orchestrator`, and with `ORCH_DESKTOP_NOTIFICATIONS=off`, so that a manual
run in that home shows no desktop notification (pytest fakes them anyway):

```sh
export ORCH_HOME="$(mktemp -d)"
export ORCH_DESKTOP_NOTIFICATIONS=off
uv run pytest -n 2 tests/test_<area>.py …   # only the test files of what you changed
uv run ruff check
uv run ruff format --check
for f in src/agentd/web/static/*.js; do node --check "$f"; done
rm -rf "$ORCH_HOME"
```

Then read the result:

1. pytest ends with `N passed, M skipped`. For the whole suite (CI), the usual skips are platform-bound. On macOS:
   `systemd only on Linux` (2) and, without the `app` extra, `could not import
   'UserNotifications'` (1). On Linux: `runners decide by the platform` (3),
   `could not import 'UserNotifications'` (1), and `no systemd-analyze` (2) where it is
   missing. As root, also `running as a user who can read anything` (1). Any other skip or
   failure needs a look. Rerun a single failing test with `uv run pytest tests/<file>.py -k <name>`.
2. `ruff check` must say `All checks passed!`. For `ruff format --check` failures, run
   `uv run ruff format` and review the diff.
3. `node --check` prints nothing for a valid script.
4. For a change to docs only, `uv run pytest -n 2 tests/test_docs_links.py tests/test_command_name.py`.
5. **Never run the whole suite or `-n auto` locally:** several agents share the machine, and a
   full run per agent swamps the CPU, slowing every agent down and making timing tests fail.
   CI runs the whole suite on every push; whether the branch is green is CI's answer
   (`gh api repos/KernelMcgregor/openfleet/commits/<sha>/check-runs`). To reproduce a CI
   failure, run only the failing tests.

Report the counts and every failure as it appears, without rewording it.
