"""The desktop app's own files in the demo's home (apps/desktop/src/main: layouts.ts, folders.ts,
trackers.ts): the theme of the shot, the recent folders of the welcome screen, and OpenTicker's
issue trackers, with Linear's team OT on and the design's board columns. And the programs on
the demo's PATH: the agents' CLIs, which answer the availability check and run any turn
through the fake CLI, a `pnpm` whose `dev`
serves the demo's page on the chat's port (screens 6 and 7), a `python` that waits, and a `gh` that
knows the chats' pull requests.
"""

from __future__ import annotations

import hashlib
import json
import shutil
import sys
from collections.abc import Iterable
from datetime import datetime
from pathlib import Path

from agentd import diagrams

from . import forge

FAKECLI = Path(__file__).resolve().parents[1] / "fakecli" / "engine.py"

COLUMNS = ["Backlog", "Ready", "In progress", "In review", "Blocked on design", "Done"]
# Each source's statuses in those columns (trackers.ts `scopeOf`), as screen 18's map shows them.
STATUS_COLUMNS = {
    "github": {
        "Triage": "Backlog",
        "Ready": "Ready",
        "In progress": "In progress",
        "In review": "In review",
        "Done": "Done",
    },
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


# The issues whose chat works on them (screen 17).
LINKS = [
    {"source": source, "key": key, "url": None, "chat": chat}
    for source, key, chat in (
        ("linear", "OT-42", "team-logos"),
        ("github", "62", "interrupt-queue"),
        ("github", "61", "docs-typo"),
    )
]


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
            "github": {
                "status": {"projectId": forge.PROJECT, "fieldId": forge.STATUS},
                "agentsWrite": True,
            },
            "linear": {"on": linear, "team": "OT", "agentsWrite": True},
            "columns": COLUMNS,
            "statusColumns": STATUS_COLUMNS,
        },
    )
    store(home, "issue-links", str(openticker), LINKS if linear else [])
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

# What `pnpm dev` prints (screen 6), on the chat's own port, in the design's colours.
VITE = """\
\\033[90m> openticker@0.3.0 dev
> vite\\033[0m

\\033[32mVITE v7.1.2\\033[0m ready in 412 ms

➜ Local: \\033[4mhttp://localhost:%s/\\033[0m
\\033[90m➜ Network: use --host to expose

14:31:02 [vite] hmr update /src/NumberRoll.ts
14:31:40 [vite] hmr update /src/Ticker.ts\\033[0m
"""

# The same in Ethera's repositories (screen 33), by the name of the folder it runs in.
RUNS = {
    "backend": """\
\\033[90m> api@2.4.0 dev
> tsx watch src/server.ts\\033[0m

\\033[32mListening on http://localhost:%s\\033[0m
\\033[90mGET /invoices 200 18ms
GET /invoices/export.csv 200 41ms\\033[0m
""",
    "frontend": """\
\\033[90m> web@2.4.0 dev
> vite\\033[0m

\\033[32mVITE v7.1.2 ready in 380 ms\\033[0m
➜ Local: http://localhost:%s/
\\033[90m14:02:11 [vite] hmr update /src/InvoiceList.tsx\\033[0m
""",
}


# The shell of the Terminal tab (screen 6): bash, with the design's prompt and nothing to set
# up on its first start.
BASHRC = "PS1='\\[\\e[90m\\]\\w \\[\\e[35m\\](chat/number-roll)\\[\\e[0m\\] $ '\n"

# The page the Preview tab shows (screen 7), served by the demo's `pnpm dev`. Its prices name the
# component and the line that made them, as a React app with packages/source-tags does.
ROWS = (("BOS", "104–99", "NYK"), ("LAL", "88–91", "DEN"), ("AAPL", "231.08", "+1.2%"),
        ("BTC", "98,412.50", "−0.4%"))  # fmt: skip
TICKER_PAGE = (
    """\
<!doctype html>
<html><head><meta charset="utf-8"><title>OpenTicker</title>
<link rel="icon" href="data:,">
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f1f1f3;
         font: 13px Inter, system-ui, sans-serif; }
  .ticker { width: 560px; background: #131315; color: #fafafa; border-radius: 10px;
            box-shadow: 0 12px 32px rgba(0, 0, 0, .25); overflow: hidden; }
  header { height: 38px; line-height: 38px; padding: 0 18px; color: #a1a1aa; font-size: 12px; }
  .row { display: flex; align-items: center; height: 56px; padding: 0 18px;
         border-top: 1px solid #25252a; }
  .id { width: 74px; font-weight: 600; }
  .value { margin-right: 14px; font: 600 22px ui-monospace, monospace; }
  .note { color: #a1a1aa; }
</style></head>
<body><div class="ticker"><header>OpenTicker · Live</header>
"""
    + "".join(
        f'<div class="row"><span class="id">{name}</span><span class="value"'
        f' data-source="packages/core/src/Ticker.ts:92">{value}</span>'
        f'<span class="note">{note}</span></div>\n'
        for name, value, note in ROWS
    )
    + """\
</div>
<script>
  function NumberRoll() {}
  for (const each of document.querySelectorAll(".value")) {
    each.__reactFiber$demo = { type: NumberRoll, return: null };
  }
</script></body></html>
"""
)


# The page of Ethera's front end (screen 32), whose button names its component and its line too.
INVOICES = (("INV-1042 · Northwind", "Dec 22", "$4,200.00", "Paid"),
            ("INV-1041 · Acme Labs", "Dec 20", "$1,180.00", "Due"),
            ("INV-1040 · Globex", "Dec 18", "$860.00", "Paid"),
            ("INV-1039 · Initech", "Dec 15", "$2,450.00", "Overdue"))  # fmt: skip
INVOICES_PAGE = (
    """\
<!doctype html>
<html><head><meta charset="utf-8"><title>Ethera</title>
<link rel="icon" href="data:,">
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f1f1f3;
         color: #18181b; font: 13px Inter, system-ui, sans-serif; }
  .card { width: 540px; background: #fff; border-radius: 10px; overflow: hidden;
          box-shadow: 0 12px 32px rgba(0, 0, 0, .15); }
  header { display: flex; align-items: center; justify-content: space-between; height: 55px;
           padding: 0 16px; font-weight: 600; }
  button { height: 30px; padding: 0 11px; border: 1px solid #e1e1e6; border-radius: 7px;
           background: #fff; font: inherit; font-weight: 400; }
  .row { display: grid; grid-template-columns: 204px 90px 122px 1fr; align-items: center;
         height: 41px; padding: 0 16px; border-top: 1px solid #ececf0; }
  .day { color: #71717a; }
  .sum { text-align: right; font-family: ui-monospace, monospace; }
  .state { justify-self: end; padding: 1px 8px; border-radius: 9px; font-size: 12px; }
  .Paid { background: #dcfce7; color: #166534; }
  .Due { background: #fef3c7; color: #92400e; }
  .Overdue { background: #fee2e2; color: #991b1b; }
</style></head>
<body><div class="card"><header>Invoices
<button data-source="src/InvoiceList.tsx:58">Export CSV</button></header>
"""
    + "".join(
        f'<div class="row"><span>{name}</span><span class="day">{day}</span>'
        f'<span class="sum">{amount}</span><span class="state {state}">{state}</span></div>\n'
        for name, day, amount, state in INVOICES
    )
    + """\
</div>
<script>
  function ExportButton() {}
  document.querySelector("button").__reactFiber$demo = { type: ExportButton, return: null };
</script></body></html>
"""
)

# What Ethera's `pnpm dev` runs: the front end gives its page under /invoices, the back end no page.
ETHERA_SERVER = """\
import pathlib, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

port, page = int(sys.argv[1]), sys.argv[2] and pathlib.Path(sys.argv[2]).read_bytes()


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if page and self.path == "/":
            self.send_response(302)
            self.send_header("Location", "/invoices")
            self.end_headers()
            return
        self.send_response(200 if page else 404)
        kind = "text/html; charset=utf-8" if page else "application/json"
        self.send_header("Content-Type", kind)
        self.end_headers()
        self.wfile.write(page or b"{}")


ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
"""


def shell(user: Path) -> None:
    (user / ".bashrc").write_text(BASHRC)
    (user / ".bash_profile").write_text(". ~/.bashrc\n")


def site(root: Path) -> Path:
    root.mkdir(parents=True)
    (root / "index.html").write_text(TICKER_PAGE)
    # Beside it, not in it: the site's server gives all it holds.
    (root.parent / "invoices.html").write_text(INVOICES_PAGE)
    (root.parent / "ethera_server.py").write_text(ETHERA_SERVER)
    return root


# The pull request that the quick model drafts (screen 53).
DRAFT = """\
Release 2.5: invoice CSV export, trial banner fix

**Added**
- Export the invoice list to CSV, with its filters

**Fixed**
- The trial banner wraps on small screens
"""


def programs(bin_: Path, page: Path) -> None:
    bin_.mkdir(parents=True)
    said = {"type": "result", "subtype": "success", "is_error": False, "result": DRAFT}
    models = (
        'case "$*" in *"--model haiku"*) cat >/dev/null\n'
        f"cat <<'OUT'\n{json.dumps(said)}\nOUT\n  exit 0;; esac\n"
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
    # The dev server is a real one on the chat's port, so that the app finds it.
    said = "\n".join(f"  {name}) printf '{text}' \"$PORT\";;" for name, text in RUNS.items())
    ethera = f'"{sys.executable}" -I "{page.parent / "ethera_server.py"}" "$PORT"'
    pnpm = f"""\
#!/bin/sh
if [ "$1" != "dev" ]; then echo "pnpm: only dev in the demo"; exit 1; fi
case "$(basename "$PWD")" in
  backend) {ethera} "" >/dev/null 2>&1 & ;;
  frontend) {ethera} "{page.parent / "invoices.html"}" >/dev/null 2>&1 & ;;
  *) "{sys.executable}" -m http.server "$PORT" --bind 127.0.0.1 --directory "{page}" \\
       >/dev/null 2>&1 & ;;
esac
case "$(basename "$PWD")" in
{said}
  *) printf '{VITE}' "$PORT";;
esac
wait
"""
    # What the design's third terminal runs.
    python = "#!/bin/sh\nprintf '>>> '\nsleep 86400\n"
    # The design's Node, by what it says; anything else runs the real one.
    real = shutil.which("node") or "false"
    node = f'#!/bin/sh\n[ "$1" = "--version" ] && echo v22.11.0 && exit 0\nexec "{real}" "$@"\n'
    for name, script in (("pnpm", pnpm), ("python", python), ("node", node)):
        (bin_ / name).write_text(script)
        (bin_ / name).chmod(0o755)


def capabilities(home: Path) -> None:
    """The Diagrams capability's program in place, though off: turning it on downloads nothing."""
    program = home / "capabilities" / diagrams.NAME / diagrams.VERSION / diagrams.PROGRAM
    program.parent.mkdir(parents=True)
    program.write_text("// the demo draws nothing\n")


# Ethera's draft pull requests (screen 46), by the name of the repository each is asked in.
DRAFTS = {"backend": 214, "frontend": 87}


def gh(bin_: Path, pulls: Iterable[str], *, drafts: bool = False) -> None:
    """What the service asks GitHub itself (hosts.py): the pull request of a branch, and whether
    one is protected. `pulls`: the chats that have one (forge.PULLS); `drafts`: Invoice export to
    CSV has DRAFTS."""
    known = ""
    for number, _, branch, _ in (forge.PULLS[key] for key in pulls):
        found = [{"url": f"{forge.WEB}/pull/{number}", "isDraft": False, "state": "OPEN"}]
        known += f"  {branch}) echo '{json.dumps(found)}';;\n"
    places = ""
    for name, number in DRAFTS.items() if drafts else ():
        url = f"https://github.com/ethera/{name}/pull/{number}"
        found = [{"url": url, "isDraft": True, "state": "OPEN", "baseRefName": "main"}]
        places += f"  {name}/orch/invoice-export) echo '{json.dumps(found)}'; exit 0;;\n"
    (bin_ / "gh").write_text(
        "#!/bin/sh\n"
        'if [ "$1" = api ]; then echo false; exit 0; fi\n'
        f'case "$(basename "$PWD")/$4" in\n{places}  -) ;;\nesac\n'
        'if [ "$1 $2 $3" != "pr list --head" ]; then echo "gh: only pr list here" >&2; exit 1; fi\n'
        f'case "$4" in\n{known}  *) echo "[]";;\nesac\n'
    )
    (bin_ / "gh").chmod(0o755)
