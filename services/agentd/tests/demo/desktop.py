"""The desktop app's own files in the demo's home (apps/desktop/src/main: layouts.ts, folders.ts,
trackers.ts): the theme of the shot, the recent folders of the welcome screen, and OpenTicker's
issue trackers, with Linear's team OT on and the design's board columns. And the programs on
the demo's PATH: the agents' CLIs, which answer the availability check and run any turn
through the fake CLI, and a `pnpm` whose `dev` prints a dev server's start (screen 6).
"""

from __future__ import annotations

import hashlib
import json
import sys
from datetime import datetime
from pathlib import Path

FAKECLI = Path(__file__).resolve().parents[1] / "fakecli" / "engine.py"

COLUMNS = ["Backlog", "Ready", "In progress", "In review", "Blocked on design", "Done"]
# Each source's statuses in those columns (trackers.ts `scopeOf`), as screen 18's map shows them.
STATUS_COLUMNS = {
    "github": {"Open": "Ready", "Closed": "Done"},
    "linear:OT": {
        "Triage": "Backlog",
        "Backlog": "Backlog",
        "Unstarted": "Ready",
        "Needs design": "Blocked on design",
        "Started": "In progress",
        "Interviewed": "In progress",
        "In QA": "In review",
        "Completed": "Done",
        "Canceled": "Done",
    },
}


def digest(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()[:16]


def store(home: Path, folder: str, key: str, value: object) -> None:
    target = home / "desktop" / folder / f"{digest(key)}.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(value))


def files(
    home: Path, theme: str, recent: dict[Path, datetime], openticker: Path, *, linear: bool
) -> None:
    store(home, "appearance", "user", {"theme": theme})
    store(
        home,
        "issue-trackers",
        str(openticker),
        {
            "linear": {"on": linear, "team": "OT"},
            "columns": COLUMNS,
            "statusColumns": STATUS_COLUMNS,
        },
    )
    opened = [{"path": str(p), "at": int(at.timestamp() * 1000)} for p, at in recent.items()]
    (home / "desktop" / "recent-folders.json").write_text(json.dumps(opened))


VERSIONS = {"claude": "2.1.0 (Claude Code)", "codex": "codex-cli 0.80.0", "opencode": "2.2.3"}

# What the demo's Claude Code answers to the service's question for its models (providers/claude.py).
MODELS = {
    "type": "control_response",
    "response": {
        "subtype": "success",
        "request_id": "orch-models",
        "response": {
            "models": [
                {"value": "opus", "displayName": "Opus 5.5"},
                {"value": "claude-opus-5-5", "displayName": "Opus 5.5"},
                {"value": "sonnet", "displayName": "Sonnet 5.5"},
                {"value": "haiku", "displayName": "Haiku 5.5"},
            ]
        },
    },
}

VITE = """\
> openticker@0.3.0 dev
> vite

  VITE v7.1.2  ready in 412 ms

  ➜  Local:   http://localhost:5174/
  ➜  Network: use --host to expose

14:31:02 [vite] hmr update /src/NumberRoll.ts
14:31:40 [vite] hmr update /src/Ticker.ts
"""


# The shell of the Terminal tab (screen 6): bash, with the design's prompt and nothing to set
# up on its first start.
BASHRC = "PS1='\\w \\[\\e[35m\\](chat/number-roll)\\[\\e[0m\\] $ '\n"

# The page the Preview tab shows (screen 7), served by the shots.
TICKER_PAGE = """\
<!doctype html>
<html><head><meta charset="utf-8"><title>OpenTicker</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f4f4f5;
         font: 15px system-ui, sans-serif; }
  .ticker { width: 560px; background: #18181b; color: #fafafa; border-radius: 10px;
            box-shadow: 0 12px 32px rgba(0, 0, 0, .25); overflow: hidden; }
  header { padding: 12px 18px; color: #a1a1aa; font-size: 13px; border-bottom: 1px solid #27272a; }
  .row { display: flex; align-items: baseline; gap: 18px; padding: 14px 18px;
         border-bottom: 1px solid #27272a; }
  .row:last-child { border: 0; }
  .id { width: 56px; font-weight: 600; font-size: 13px; }
  .value { font: 600 22px ui-monospace, monospace; }
  .note { color: #a1a1aa; font-size: 13px; }
</style></head>
<body><div class="ticker"><header>OpenTicker · Live</header>
<div class="row"><span class="id">BOS</span><span class="value">104–99</span><span class="note">NYK</span></div>
<div class="row"><span class="id">LAL</span><span class="value">88–91</span><span class="note">DEN</span></div>
<div class="row"><span class="id">AAPL</span><span class="value">231.08</span><span class="note">+1.2%</span></div>
<div class="row"><span class="id">BTC</span><span class="value">98,412.50</span><span class="note">−0.4%</span></div>
</div></body></html>
"""


def shell(user: Path) -> None:
    (user / ".bashrc").write_text(BASHRC)
    (user / ".bash_profile").write_text(". ~/.bashrc\n")


def site(root: Path) -> Path:
    root.mkdir(parents=True)
    (root / "index.html").write_text(TICKER_PAGE)
    return root


def programs(bin_: Path) -> None:
    bin_.mkdir(parents=True)
    models = (
        'case "$*" in *--no-session-persistence*) cat >/dev/null\n'
        f"cat <<'OUT'\n{json.dumps(MODELS)}\nOUT\n  exit 0;; esac\n"
    )
    for name, version in VERSIONS.items():
        script = (
            "#!/bin/sh\n"
            f'if [ "$1" = "--version" ] || [ "$1" = "-v" ]; then echo "{version}"; exit 0; fi\n'
            f"{models if name == 'claude' else ''}"
            f'exec "{sys.executable}" "{FAKECLI}" {name} "$@"\n'
        )
        (bin_ / name).write_text(script)
        (bin_ / name).chmod(0o755)
    pnpm = (
        "#!/bin/sh\n"
        'if [ "$1" = "dev" ]; then cat <<\'OUT\'\n' + VITE + "OUT\n  exec sleep 86400\nfi\n"
        'echo "pnpm: only dev in the demo"\n'
    )
    (bin_ / "pnpm").write_text(pnpm)
    (bin_ / "pnpm").chmod(0o755)
