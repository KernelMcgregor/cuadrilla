"""The dependencies a manifest or a lockfile names, for the `no_new_dependencies` rule
(docs/workflows.md#rules): the files are known by their name, wherever they are in the
repository, and each gives the set of the names it depends on. Versions do not count, so an
upgrade adds nothing; a name that was not there before does.

A known file that cannot be read as its format raises DependencyError: the rule cannot be
checked, so it fails.
"""

from __future__ import annotations

import json
import re
import tomllib
from collections.abc import Callable, Iterable
from pathlib import PurePosixPath
from typing import Any

import yaml

# A name at the start of a requirement (PEP 508), and at the start of a Gemfile's `gem` line.
REQUIREMENT = re.compile(r"\s*([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)")
GEM = re.compile(r"""^\s*gem\s*\(?\s*["']([^"']+)["']""", re.MULTILINE)
LOCKED_GEM = re.compile(r"^    ([^\s(]+) \(", re.MULTILINE)  # Gemfile.lock's specs
GO_REQUIRE = re.compile(r"^\s*(?:require\s+)?([^\s()]+)\s+v\S+", re.MULTILINE)
NODE_SECTIONS = ("dependencies", "devDependencies", "peerDependencies", "optionalDependencies")
CARGO_SECTIONS = ("dependencies", "dev-dependencies", "build-dependencies")


class DependencyError(ValueError):
    """A known file that cannot be read; the message says which and why."""


def known(path: str) -> bool:
    """Whether the file at `path` (from the repository's top) is a manifest or a lockfile."""
    return _reader(path) is not None


def names(path: str, text: str) -> set[str]:
    """The dependencies the file at `path` names. Raises DependencyError."""
    read = _reader(path)
    if read is None:
        return set()
    try:
        return set(read(text))
    except (ValueError, TypeError, AttributeError, KeyError, yaml.YAMLError) as exc:
        raise DependencyError(f"{path} cannot be read ({_why(exc)})") from None


def _why(exc: Exception) -> str:
    return str(exc).splitlines()[0] if str(exc) else type(exc).__name__


def _reader(path: str) -> Callable[[str], Iterable[str]] | None:
    name = PurePosixPath(path).name
    if name in READERS:
        return READERS[name]
    if name.startswith("requirements") and name.endswith((".txt", ".in")):
        return _requirements
    return None


def _python(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def _requirement(line: str) -> str | None:
    found = REQUIREMENT.match(line)
    return _python(found.group(1)) if found else None


def _requirements(text: str) -> Iterable[str]:
    for line in text.splitlines():
        line = line.split(" #", 1)[0].strip()
        if line and not line.startswith(("#", "-")) and (name := _requirement(line)):
            yield name


def _package_json(text: str) -> Iterable[str]:
    data = json.loads(text)
    for section in NODE_SECTIONS:
        yield from (data.get(section) or {}).keys()


def _package_lock(text: str) -> Iterable[str]:
    data = json.loads(text)
    for key in data.get("packages") or {}:
        if key:  # "": the project itself
            yield key.rpartition("node_modules/")[2]
    yield from (data.get("dependencies") or {}).keys()  # lockfile version 1


def _pnpm_name(key: str) -> str:
    key = key.lstrip("/").split("(", 1)[0]
    head, at, _ = key.rpartition("@")
    return head if at and head else key


def _pnpm_lock(text: str) -> Iterable[str]:
    data = yaml.safe_load(text) or {}
    for section in ("packages", "snapshots"):
        yield from (_pnpm_name(str(key)) for key in (data.get(section) or {}))
    for importer in (data.get("importers") or {}).values():
        for section in NODE_SECTIONS:
            yield from (importer.get(section) or {}).keys()


def _yarn_lock(text: str) -> Iterable[str]:
    for line in text.splitlines():
        if not line or line[0] in " #" or not line.endswith(":"):
            continue
        for spec in line[:-1].split(","):
            spec = spec.strip().strip('"')
            head, at, _ = spec.rpartition("@")
            if spec != "__metadata":
                yield head if at and head else spec


def _pyproject(text: str) -> Iterable[str]:
    data = tomllib.loads(text)
    project = data.get("project") or {}
    found = list(project.get("dependencies") or [])
    for group in (project.get("optional-dependencies") or {}).values():
        found += group
    for group in (data.get("dependency-groups") or {}).values():
        found += [each for each in group if isinstance(each, str)]  # not {include-group}
    found += (data.get("tool", {}).get("uv") or {}).get("dev-dependencies") or []
    yield from (name for each in found if (name := _requirement(each)))
    poetry = data.get("tool", {}).get("poetry") or {}
    tables = [poetry.get("dependencies"), poetry.get("dev-dependencies")]
    tables += [group.get("dependencies") for group in (poetry.get("group") or {}).values()]
    for table in tables:
        yield from (_python(key) for key in (table or {}) if key != "python")


def _packages(text: str) -> Iterable[str]:
    """uv.lock, poetry.lock and Cargo.lock: a `[[package]]` table each."""
    yield from (str(package["name"]) for package in tomllib.loads(text).get("package") or [])


def _locked_python(text: str) -> Iterable[str]:
    yield from (_python(name) for name in _packages(text))


def _cargo(text: str) -> Iterable[str]:
    data = tomllib.loads(text)
    tables: list[Any] = [data.get(section) for section in CARGO_SECTIONS]
    tables += [(data.get("workspace") or {}).get("dependencies")]
    for target in (data.get("target") or {}).values():
        tables += [target.get(section) for section in CARGO_SECTIONS]
    for table in tables:
        yield from (table or {}).keys()


def _go_mod(text: str) -> Iterable[str]:
    inside = False
    for line in text.splitlines():
        line = line.split("//", 1)[0].strip()
        if line.startswith("require ("):
            inside = True
        elif inside and line == ")":
            inside = False
        elif (inside or line.startswith("require ")) and (found := GO_REQUIRE.match(line)):
            yield found.group(1)


def _go_sum(text: str) -> Iterable[str]:
    yield from (line.split()[0] for line in text.splitlines() if line.strip())


def _gemfile(text: str) -> Iterable[str]:
    yield from GEM.findall(text)


def _gemfile_lock(text: str) -> Iterable[str]:
    yield from LOCKED_GEM.findall(text)


READERS: dict[str, Callable[[str], Iterable[str]]] = {
    "package.json": _package_json,
    "package-lock.json": _package_lock,
    "npm-shrinkwrap.json": _package_lock,
    "pnpm-lock.yaml": _pnpm_lock,
    "yarn.lock": _yarn_lock,
    "pyproject.toml": _pyproject,
    "uv.lock": _locked_python,
    "poetry.lock": _locked_python,
    "Cargo.toml": _cargo,
    "Cargo.lock": _packages,
    "go.mod": _go_mod,
    "go.sum": _go_sum,
    "Gemfile": _gemfile,
    "Gemfile.lock": _gemfile_lock,
}
