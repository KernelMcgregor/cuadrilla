"""`python -m tests.demo <dir> --scene <scene> --theme <light|dark>`, from services/agentd: makes the
demo in the empty folder `dir` and prints, as JSON, what the shots need to launch the app on it
(see build). The service's and the user's homes are the demo's own before anything is built,
so nothing here sees the real ones (agentd reads them when it needs them, config.py)."""

import argparse
import json
import os
from pathlib import Path

from . import SCENES, build

parser = argparse.ArgumentParser(prog="python -m tests.demo")
parser.add_argument("dir", type=Path)
parser.add_argument("--scene", choices=SCENES, default="main")
parser.add_argument("--theme", choices=("light", "dark", "system"), default="light")
args = parser.parse_args()
root = args.dir.resolve()
os.environ["ORCH_HOME"] = str(root / "home")
os.environ["ORCH_AGENTS_HOME"] = str(root / "user" / ".agents")
print(json.dumps(build(root, args.scene, args.theme)))
