"""A hung test shows where it hangs, also in an xdist worker (pyproject.toml's pytest settings)."""

from __future__ import annotations

import os
import subprocess
import sys
import textwrap
import tomllib
from pathlib import Path

PYPROJECT = Path(__file__).parent.parent / "pyproject.toml"


def test_the_stacks_are_dumped_before_the_timeout_ends_the_worker():
    settings = tomllib.loads(PYPROJECT.read_text())["tool"]["pytest"]["ini_options"]
    assert 0 < settings["faulthandler_timeout"] < settings["timeout"]


def test_a_hung_test_shows_its_stack_under_xdist(tmp_path: Path):
    hung = tmp_path / "test_hung.py"
    hung.write_text(
        textwrap.dedent("""
            import time

            def stuck_here():
                time.sleep(60)

            def test_hangs():
                stuck_here()
        """)
    )
    # The project's settings, with both times shortened.
    command = [sys.executable, "-m", "pytest", "-c", str(PYPROJECT), "-n", "2"]
    command += ["-p", "no:cacheprovider", "-o", "faulthandler_timeout=1", "-o", "timeout=4"]
    command += [f"--basetemp={tmp_path / 'basetemp'}", str(hung)]
    env = {k: v for k, v in os.environ.items() if not k.startswith("PYTEST_")}
    run = subprocess.run(
        command, cwd=tmp_path, env=env, capture_output=True, text=True, timeout=120
    )
    output = run.stdout + run.stderr
    assert run.returncode == 1, output
    assert "crashed while running" in output  # pytest-timeout ended the worker
    assert "in stuck_here" in output
    assert "in test_hangs" in output
