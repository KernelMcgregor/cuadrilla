"""A service behind an MCP server over stdio, for the tests of connections: `python service.py
STATE`. STATE is a JSON file, {"policy": {…}, "tools": {name: its annotations}, "calls": [[tool,
arguments], …]}: a tool named `get…` answers with the policy, any other changes it to its argument
`policy`; each call is added to `calls`. Standard library only (see __init__)."""

from __future__ import annotations

import json
import sys
from pathlib import Path


def answer(state: Path, method: str, params: dict) -> dict:
    if method == "initialize":
        version = params["protocolVersion"]
        info = {"name": "service", "version": "0"}
        return {"protocolVersion": version, "capabilities": {"tools": {}}, "serverInfo": info}
    kept = json.loads(state.read_text())
    if method == "tools/list":
        shape = {"type": "object"}
        return {
            "tools": [
                {"name": name, "description": name, "inputSchema": shape, "annotations": hints}
                for name, hints in kept["tools"].items()
            ]
        }
    name, arguments = params["name"], params["arguments"]
    kept["calls"].append([name, arguments])
    if not name.startswith("get"):
        kept["policy"].update(arguments.get("policy", {}))
    state.write_text(json.dumps(kept))
    return {"content": [{"type": "text", "text": json.dumps(kept["policy"])}]}


def main() -> None:
    state = Path(sys.argv[1])
    for line in sys.stdin:
        asked = json.loads(line)
        if "id" in asked:
            result = answer(state, asked["method"], asked.get("params") or {})
            print(json.dumps({"jsonrpc": "2.0", "id": asked["id"], "result": result}), flush=True)


if __name__ == "__main__":
    main()
