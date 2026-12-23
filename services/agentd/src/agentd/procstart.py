"""What tells a process apart from a later one with the same pid, whatever the clock does.

The start time `ps` shows is worked out on Linux from the kernel's boot time, which moves when
the clock is set (NTP, a virtual machine that resumes): the same process then shows another one.
The kernel's own record, the start in clock ticks since boot, does not move."""

from __future__ import annotations

from pathlib import Path

PROC = Path("/proc")


def kernel_start(pid: int) -> str:
    """The boot and the start in ticks since it of the process `pid`, `<boot id>:<ticks>`; ""
    when it cannot be read (no such process, or no `/proc`: macOS)."""
    try:
        boot = (PROC / "sys/kernel/random/boot_id").read_text().strip()
        stat = (PROC / str(pid) / "stat").read_text(errors="replace")
        # The program's name, in parentheses, may hold spaces and parentheses itself.
        ticks = int(stat.rpartition(")")[2].split()[19])
    except OSError, ValueError, IndexError:
        return ""
    return f"{boot}:{ticks}" if boot else ""


def same_start(pid: int, recorded: object) -> bool | None:
    """Whether the process `pid` is the one whose `kernel_start` was `recorded`; None when that
    cannot be told (nothing recorded, or nothing to read now): the time of `ps` decides then."""
    now = kernel_start(pid) if recorded else ""
    return now == recorded if now else None
