"""A process's start by the kernel's record (`/proc`), which a clock step does not move."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

from agentd import procstart


@pytest.fixture
def proc(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A `/proc` with one process, 7, whose program's name holds spaces and parentheses."""
    (tmp_path / "sys/kernel/random").mkdir(parents=True)
    (tmp_path / "sys/kernel/random/boot_id").write_text("my-boot\n")
    (tmp_path / "7").mkdir()
    fields = ["S", *map(str, range(4, 22)), "2406", "23", "24"]  # from field 3; the start is 22
    (tmp_path / "7/stat").write_text(f"7 (a) b (c) {' '.join(fields)}\n")
    monkeypatch.setattr(procstart, "PROC", tmp_path)
    return tmp_path


def test_the_start_is_the_boot_and_the_ticks(proc: Path) -> None:
    assert procstart.kernel_start(7) == "my-boot:2406"


def test_what_cannot_be_read_is_unknown(proc: Path) -> None:
    assert procstart.kernel_start(8) == ""
    (proc / "7/stat").write_text("7 (cut")
    assert procstart.kernel_start(7) == ""


def test_no_proc_means_unknown(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(procstart, "PROC", tmp_path / "none")
    assert procstart.kernel_start(os.getpid()) == ""


def test_the_same_start_or_not_or_unknown(proc: Path) -> None:
    assert procstart.same_start(7, "my-boot:2406") is True
    assert procstart.same_start(7, "my-boot:2407") is False
    assert procstart.same_start(7, "other-boot:2406") is False
    assert procstart.same_start(7, "") is None and procstart.same_start(7, None) is None
    assert procstart.same_start(8, "my-boot:2406") is None


@pytest.mark.skipif(not Path("/proc/self/stat").exists(), reason="reads /proc")
def test_a_real_process_keeps_its_start() -> None:
    child = subprocess.Popen([sys.executable, "-c", "input()"], stdin=subprocess.PIPE)
    try:
        start = procstart.kernel_start(child.pid)
        assert start and procstart.same_start(child.pid, start)
    finally:
        child.communicate()
