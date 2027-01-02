"""The keys of the connections, in the system's own store of secrets: the login keychain on a Mac
(`security`), the Secret Service on Linux where `secret-tool` is there (libsecret). One value per
connection and variable, under the project's name. mcp_keys.py says which ones there are.

A value goes to those programs on their stdin, never on a command line, which every process can
see. What they say when they fail is never passed on: `security` repeats what it could not read, a
part of the key with it.

A guard against a key lying around in a file or a log, not against the owner's own programs: what
runs as the owner can ask the keychain for it, as `security` itself does.
"""

from __future__ import annotations

import hashlib
import os
import shutil
import subprocess
import sys
from pathlib import Path

from . import config

# `off`: no keychain (the tests). A path: that program in place of `security`.
ENV = "ORCH_KEYCHAIN"
SECURITY = "/usr/bin/security"  # by its path: one on PATH could be anyone's
SECRET_TOOL = "secret-tool"
SECONDS = 60  # the keychain may be asking the owner for its password
# `security -i` reads at most 4096 bytes a line, and takes what is over as its next command.
LINE_LIMIT = 4000
SHORTEST = 8  # a shorter value would hide ordinary words of a log (redact.hide)
NOT_FOUND = 44  # `security`'s exit code for errSecItemNotFound


class KeychainError(Exception):
    """A plain sentence, never with the value or what the program said."""


class NoKeychain(KeychainError):
    """This machine has none that can be used."""


def check(value: object) -> str:
    """`value` as a key to keep, without the spaces around it; KeychainError says what is wrong."""
    text = value.strip() if isinstance(value, str) else ""
    if not text:
        raise KeychainError("the key is empty")
    if not (text.isascii() and text.isprintable()):  # `security` gives others back as hex
        raise KeychainError("a key is one line of plain letters, digits and signs")
    if len(text) < SHORTEST:
        raise KeychainError(f"a key has at least {SHORTEST} characters")
    if "${" in text:  # Claude Code would put a variable's value there
        raise KeychainError("a key cannot hold `${`")
    return text


def save(connection: str, variable: str, value: str) -> None:
    """Keep `value`, in place of the one before. KeychainError: it was not kept."""
    text = check(value)
    label = f"{config.PROJECT_NAME}: {connection} ({variable})"
    if tool := _security():
        words = ["-U", "-s", _service(), "-a", _account(connection, variable), "-l", label]
        line = " ".join(["add-generic-password", *map(_quoted, [*words, "-w", text])])
        if len(line) >= LINE_LIMIT:
            raise KeychainError("the key is too long for the keychain")
        done = _run([tool, "-i"], line + "\n")
    else:
        attributes = _attributes(connection, variable)
        done = _run([_secret_tool(), "store", f"--label={label}", *attributes], text)
    if done.returncode or read(connection, variable) != text:
        raise KeychainError("the keychain did not take the key: is it locked?")


def read(connection: str, variable: str) -> str | None:
    """The value; None when there is none. KeychainError: the keychain is locked or refused."""
    if tool := _security():
        found = ["-s", _service(), "-a", _account(connection, variable)]
        done = _run([tool, "find-generic-password", *found, "-w"])
        missing = done.returncode == NOT_FOUND
    else:
        done = _run([_secret_tool(), "lookup", *_attributes(connection, variable)])
        missing = bool(done.returncode) and not done.stderr.strip()
    if missing:
        return None
    if done.returncode:
        raise KeychainError("the keychain is locked, or refused it")
    return done.stdout.removesuffix("\n") or None


def remove(connection: str, variable: str) -> None:
    """Remove the value; none there is fine. KeychainError: it may still be there."""
    if tool := _security():
        found = ["-s", _service(), "-a", _account(connection, variable)]
        done = _run([tool, "delete-generic-password", *found])
        failed = done.returncode not in (0, NOT_FOUND)
    else:
        done = _run([_secret_tool(), "clear", *_attributes(connection, variable)])
        failed = bool(done.returncode) and bool(done.stderr.strip())
    if failed:
        raise KeychainError("the keychain did not remove the key: is it locked?")


def _security() -> str | None:
    """The Mac's program, or the one in its place; None where `secret-tool` is used."""
    chosen = os.environ.get(ENV, "").strip()
    if chosen.lower() == "off":
        raise NoKeychain(f"the keychain is turned off ({ENV}=off)")
    return chosen or (SECURITY if sys.platform == "darwin" else None)


def _secret_tool() -> str:
    found = shutil.which(SECRET_TOOL)
    if found is None:
        raise NoKeychain(
            f"this machine has no keychain: `{SECRET_TOOL}` (libsecret) is not installed"
        )
    return found


def _service() -> str:
    """config.KEYCHAIN_SERVICE, and for a home other than the usual one a mark of it: another instance's
    connection of the same name has a key of its own."""
    home = config.home().resolve()
    if home == Path("~/.orchestrator").expanduser().resolve():
        return config.KEYCHAIN_SERVICE
    return f"{config.KEYCHAIN_SERVICE} {hashlib.sha256(str(home).encode()).hexdigest()[:12]}"


def _account(connection: str, variable: str) -> str:
    return f"{connection}/{variable}"  # neither holds a `/` (mcp.NAME, mcp.ENV_NAME)


def _attributes(connection: str, variable: str) -> list[str]:
    return ["service", _service(), "account", _account(connection, variable)]


def _quoted(word: str) -> str:
    """A word of a line for `security -i`."""
    return '"' + word.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _run(argv: list[str], given: str = "") -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(
            argv, input=given, capture_output=True, text=True, errors="replace", timeout=SECONDS
        )
    except subprocess.TimeoutExpired:
        raise KeychainError("the keychain did not answer: is it asking for its password?") from None
    except OSError:
        raise NoKeychain("the keychain's program could not be started") from None
