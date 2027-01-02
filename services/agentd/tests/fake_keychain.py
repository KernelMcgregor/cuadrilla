"""A stand-in for the Mac's `security`, which keychain.py starts when ORCH_KEYCHAIN names it: the
commands it uses, over a JSON file beside it. `locked` beside it: every command fails, and says on
stderr what it was given, as the real one does. `calls`: each call's arguments, one line each.

Its exit codes and its way with a long line are those of macOS 15 (`security -i` takes what is over
4096 bytes as another command)."""

from __future__ import annotations

import json
import sys
from pathlib import Path

SCRIPT = r"""#!@PYTHON@
import json, pathlib, shlex, sys
here = pathlib.Path(__file__).parent
store = here / "items.json"
items = json.loads(store.read_text()) if store.exists() else {}
with open(here / "calls", "a") as calls:
    calls.write(json.dumps(sys.argv[1:]) + "\n")

def option(words, name):
    return words[words.index(name) + 1]

def command(words):
    if (here / "locked").exists():
        print("security: interaction is not allowed:", *words, file=sys.stderr)
        return 36
    if words[0] not in ("add-generic-password", "find-generic-password", "delete-generic-password"):
        print(f'security: unknown command "{words[0]}"', file=sys.stderr)
        return 1
    key = option(words, "-s") + "|" + option(words, "-a")
    if words[0] == "add-generic-password":
        items[key] = option(words, "-w")
    elif key not in items:
        print("security: The specified item could not be found in the keychain.", file=sys.stderr)
        return 44
    elif words[0] == "delete-generic-password":
        del items[key]
    else:
        print(items[key])
    store.write_text(json.dumps(items))
    return 0

if sys.argv[1] == "-i":
    code = 0
    for line in sys.stdin.read().splitlines():
        for part in (line[i:i + 4095] for i in range(0, len(line), 4095)):
            code = command(shlex.split(part) if len(line) < 4096 else [part])
    sys.exit(code)
sys.exit(command(sys.argv[1:]))
"""


class FakeKeychain:
    def __init__(self, folder: Path) -> None:
        self.folder = folder
        self.program = folder / "security"
        self.program.write_text(SCRIPT.replace("@PYTHON@", sys.executable))
        self.program.chmod(0o755)

    @property
    def items(self) -> dict[str, str]:
        """{"<service>|<connection>/<variable>": value}"""
        path = self.folder / "items.json"
        return json.loads(path.read_text()) if path.exists() else {}

    @property
    def calls(self) -> str:
        path = self.folder / "calls"
        return path.read_text() if path.exists() else ""

    def empty(self) -> None:
        (self.folder / "items.json").unlink()

    def lock(self, on: bool = True) -> None:
        path = self.folder / "locked"
        path.touch() if on else path.unlink()
