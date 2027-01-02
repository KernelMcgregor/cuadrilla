"""The program behind the Diagrams capability (capabilities.py; ADR 0035): its pinned release,
installed when the capability is turned on and removed when it is off, and the drawing of one
description, or the comparison of two, with it (docs/capabilities.md#diagrams-diagrams).

It is installed once, in this home, not per harness or project: a chat's worktree has no untracked
folder of the checkout, and a harness that reads no skills draws too. An agent only writes the
description; this process runs the program, with its update check off and nothing else of the
caller's environment than the PATH.
What the agent is told is in lead_skills/diagrams, what it calls in core/diagrams.py.

A new version is a change of VERSION and SHA256 here, after the sample diagrams of
docs/research/archify.md were drawn again.
"""

from __future__ import annotations

import contextlib
import fcntl
import hashlib
import http.client
import json
import os
import re
import shutil
import subprocess
import tempfile
import urllib.request
import zipfile
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from . import config
from .providers import locate

NAME = "diagrams"
SKILL = "diagrams"  # the built-in skill of a lead that has it (skill_routing.py)
VERSION = "3.5.0"
URL = f"https://github.com/tt-a1i/archify/releases/download/v{VERSION}/archify.zip"
SHA256 = "beaf5f36a6d929fcc8bde223c71ead1480236e4d7345e633d905bf366fa7d1cc"
PROGRAM = Path("archify") / "bin" / "archify.mjs"  # in the unpacked release

NODE_MAJOR = 18
NEEDS_NODE = f"Node {NODE_MAJOR} or later on the PATH"
TYPES = (
    *("architecture", "workflow", "sequence", "dataflow", "lifecycle"),
    *("erd", "tree", "class", "timeline", "waterfall"),
)
DOWNLOAD_LIMIT = 50_000_000
DOWNLOAD_SECONDS = 60  # without a byte
NODE_SECONDS = 5
DRAW_SECONDS = 60
# What a page may do wherever it is opened, also in your browser: run its own scripts and show what
# it holds. It reaches no network. The desktop app's frame adds a sandbox (src/main/diagrams.ts).
POLICY = (
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline';"
    " img-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'"
)
# Fields of a part that are ours, which the program does not know: the files it stands for
# (core/diagram_delta.py).
FILES = "files"
PROBLEMS = 12  # told of one description
PROBLEM_CHARS = 400


class DiagramsError(Exception):
    """It can't be installed, or a description can't be drawn; the message says why."""


# -- what it needs ----------------------------------------------------------------------------


@dataclass(frozen=True)
class Node:
    path: str | None
    version: str | None  # "22.11.0"; None: it did not say
    problem: str | None  # why it can't be used; None: it can


def node() -> Node:
    """The Node on the PATH (or in the usual install locations), and whether it will do."""
    path = locate.find("node")[0]
    if path is None:
        return Node(None, None, f"needs {NEEDS_NODE}")
    try:
        changed = path.stat().st_mtime_ns
    except OSError:
        changed = 0
    if (str(path), changed) not in _versions:
        _versions[str(path), changed] = _node_version(str(path))
    version = _versions[str(path), changed]
    return _judged(str(path), version)


# What each Node said, by its path and when it last changed.
_versions: dict[tuple[str, int], str | None] = {}


def _judged(path: str, version: str | None) -> Node:
    if version is None:
        return Node(path, None, f"needs {NEEDS_NODE}: `node --version` said no version")
    if int(version.split(".")[0]) < NODE_MAJOR:
        return Node(path, version, f"needs {NEEDS_NODE}: found {version}")
    return Node(path, version, None)


def _node_version(path: str) -> str | None:
    try:
        said = subprocess.run(
            [path, "--version"],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=NODE_SECONDS,
            env={**os.environ, "PATH": locate.search_path()},
        )
    except OSError, ValueError, subprocess.TimeoutExpired:
        return None
    found = re.match(r"v?(\d+(?:\.\d+)*)", said.stdout.strip())
    return found[1] if found and said.returncode == 0 else None


def check() -> tuple[str, str]:
    """The capability's status, from what is on the disk; it runs nothing, so a Node that is too
    old counts once `node` has asked it."""
    path = locate.find("node")[0]
    if path is None:
        return "unavailable", f"needs {NEEDS_NODE}"
    with contextlib.suppress(OSError):
        asked = (str(path), path.stat().st_mtime_ns)
        if asked in _versions and (problem := _judged(asked[0], _versions[asked]).problem):
            return "unavailable", problem
    if installed():
        return "available", "installed"
    return "unknown", "installed when you turn it on"


# -- installing -------------------------------------------------------------------------------


def folder() -> Path:
    """Everything it installs, in this home. The path only."""
    return config.home() / "capabilities" / NAME


def program() -> Path:
    return folder() / VERSION / PROGRAM


def installed() -> bool:
    return program().is_file()


@contextlib.contextmanager
def _locked(how: int = fcntl.LOCK_EX) -> Iterator[None]:
    """Alone with the installed release, in any process of this home; LOCK_SH: beside others that
    only use it."""
    with (config.runtime_dir() / "diagrams.lock").open("a") as file:
        fcntl.flock(file, how)  # let go as the file closes
        yield


def install() -> None:
    """Download the pinned release, check its sum and unpack it; nothing to do when it is there.
    Another version's folder is removed. Raises DiagramsError, leaving nothing behind."""
    if problem := node().problem:
        raise DiagramsError(problem)
    if installed():
        return
    with _locked():
        if not installed():  # else another process was first
            _install()


def _install() -> None:
    try:
        folder().mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=folder(), prefix=".new-") as made:
            package, unpacked = Path(made) / "release.zip", Path(made) / "release"
            _download(package)
            with zipfile.ZipFile(package) as archive:
                archive.extractall(unpacked)
            if not (unpacked / PROGRAM).is_file():
                raise DiagramsError("could not install Diagrams: the download lacks its program")
            for old in folder().iterdir():
                if old != Path(made):  # another version, or what a killed install left
                    shutil.rmtree(old, ignore_errors=True)
            unpacked.rename(folder() / VERSION)
    except DiagramsError:
        _remove_empty()
        raise
    except (OSError, http.client.HTTPException, zipfile.BadZipFile) as exc:
        _remove_empty()
        reason = getattr(exc, "reason", None) or exc
        raise DiagramsError(f"could not install Diagrams: {reason}") from None


def _download(target: Path) -> None:
    request = urllib.request.Request(URL, headers={"User-Agent": config.PROJECT_NAME})
    digest, size = hashlib.sha256(), 0
    with (
        urllib.request.urlopen(request, timeout=DOWNLOAD_SECONDS) as answer,
        target.open("wb") as file,
    ):
        while chunk := answer.read(1 << 16):
            size += len(chunk)
            if size > DOWNLOAD_LIMIT:
                raise DiagramsError("could not install Diagrams: the download is too large")
            digest.update(chunk)
            file.write(chunk)
    if digest.hexdigest() != SHA256:
        raise DiagramsError(
            "could not install Diagrams: the download is not the release it should be"
            " (its checksum differs)"
        )


def _remove_empty() -> None:
    with contextlib.suppress(OSError):  # it holds something, or is gone
        folder().rmdir()


def remove() -> None:
    """Remove everything `install` put in this home. Raises DiagramsError."""
    try:
        with _locked(), contextlib.suppress(FileNotFoundError):
            shutil.rmtree(folder())
    except OSError as exc:
        raise DiagramsError(f"could not remove what Diagrams installed: {exc}") from None


# -- drawing ----------------------------------------------------------------------------------


def draw(description: dict[str, Any], page: Path) -> None:
    """Draw `description` as the self-contained HTML `page`, installing the program first where
    it is missing. Raises DiagramsError with what to change in the description."""
    kind = description.get("diagram_type")
    source = _source(description)
    install()
    page.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=page.parent, prefix=".new-") as made:
        (Path(made) / "description.json").write_text(source, encoding="utf-8")
        args = ("deliver", kind, "description.json", "page.html", "--json", "--no-update-notice")
        said = _asked([*args, "--quality", "standard"], Path(made))
        drawn = Path(made) / "page.html"
        if said.get("ok") is not True or not drawn.is_file():
            raise DiagramsError(_problems(said))
        drawn.write_text(_confined(drawn.read_text(encoding="utf-8")), encoding="utf-8")
        drawn.replace(page)


def compare(before: dict[str, Any], after: dict[str, Any]) -> dict[str, list[dict[str, Any]]]:
    """How the architecture `after` differs from `before`, by id: {components, connections,
    boundaries: [{id (a boundary: key), status}]}, only those that differ. The program's list, not
    its page, which draws what moved over what was there. Raises DiagramsError with what to change
    in either description."""
    for which, each in (("before", before), ("the diagram", after)):
        if each.get("diagram_type") != "architecture":
            raise DiagramsError(f"{which} must be an architecture description to be compared")
    sources = {"before.json": _source(before), "after.json": _source(after)}
    install()
    with tempfile.TemporaryDirectory(dir=config.runtime_dir(), prefix="compare-") as made:
        for name, source in sources.items():
            (Path(made) / name).write_text(source, encoding="utf-8")
        args = ["compare", "architecture", *sources, "page.html", "--no-embed-snapshots", "--json"]
        said = _asked([*args, "--quality", "standard"], Path(made))
    changes = said.get("changes")
    if said.get("ok") is not True or not isinstance(changes, dict):
        raise DiagramsError(_problems(said))
    return {
        name: [each for each in changes.get(name) or [] if isinstance(each, dict)]
        for name in ("components", "connections", "boundaries")
    }


def _source(description: dict[str, Any]) -> str:
    """The description as the program takes it. Raises DiagramsError."""
    if description.get("diagram_type") not in TYPES:
        raise DiagramsError(f"diagram_type must be one of: {', '.join(TYPES)}")
    meta = description.get("meta")
    if not isinstance(meta, dict):
        raise DiagramsError("meta must be an object with a title")
    # The page's own links go to the program's site: the app names no other project.
    ours = {"output": "page.html", "feedback_links": False, "quality_profile": "standard"}
    said = {**description, "meta": {**meta, **ours}}
    if isinstance(parts := said.get("components"), list):
        said["components"] = [
            {key: value for key, value in part.items() if key != FILES}
            if isinstance(part, dict)
            else part
            for part in parts
        ]
    return json.dumps(said)


def _asked(args: list[str], cwd: Path) -> dict[str, Any]:
    with _locked(fcntl.LOCK_SH):
        if not installed():
            raise DiagramsError("Diagrams was turned off")
        return _run(args, cwd)


def _confined(html: str) -> str:
    """The page with POLICY in it, before anything that it could hold back."""
    policy = f'<meta http-equiv="Content-Security-Policy" content="{POLICY}">'
    head = re.search(r"<head(\s[^>]*)?>", html, re.IGNORECASE)
    at = head.end() if head else 0
    return html[:at] + policy + html[at:]


def _run(args: list[str], cwd: Path) -> dict[str, Any]:
    found = node()
    if found.path is None or found.problem:
        raise DiagramsError(found.problem or f"needs {NEEDS_NODE}")
    env = {
        "PATH": locate.search_path(),
        "HOME": str(cwd),
        "ARCHIFY_UPDATE_CHECK_DISABLED": "1",  # it asks its site for a newer version otherwise
    }
    try:
        done = subprocess.run(
            [found.path, str(program()), *args],
            cwd=cwd,
            env=env,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=DRAW_SECONDS,
        )
    except subprocess.TimeoutExpired:
        raise DiagramsError(f"drawing took more than {DRAW_SECONDS} seconds") from None
    except OSError as exc:
        raise DiagramsError(f"the diagram can't be drawn: {exc}") from None
    try:
        said = json.loads(done.stdout)
    except ValueError:
        said = None
    if not isinstance(said, dict):
        raise DiagramsError(f"the diagram can't be drawn: exit code {done.returncode}")
    return said


def _problems(said: dict[str, Any]) -> str:
    """What is wrong with the description, a line each, with the first fix it names."""
    listed = said.get("diagnostics")
    lines = []
    for each in listed if isinstance(listed, list) else []:
        if not isinstance(each, dict) or not each.get("message"):
            continue
        fixes = each.get("supportedFixes")
        fix = f" Fix: {fixes[0]}." if isinstance(fixes, list) and fixes else ""
        lines.append(f"- {each['message']}{fix}"[:PROBLEM_CHARS])
    more = len(lines) - PROBLEMS
    lines = [*lines[:PROBLEMS], *([f"- and {more} more"] if more > 0 else [])]
    if not lines:
        lines = [f"- {said.get('error') or 'no reason given'}"[:PROBLEM_CHARS]]
    return "\n".join(["the diagram wasn't drawn:", *lines])
