"""A minimal MCP client over stdio for the fake CLIs: a server of the CLI's MCP configuration,
started at its first tool call and kept for the turn, as a real CLI keeps its servers for a
session.

Standard library only (see __init__): newline-delimited JSON-RPC, the initialize handshake,
`tools/call`. The server gets the CLI's environment with the entry's `env` on top, as
Claude Code gives it.
"""

from __future__ import annotations

import json
import os
import subprocess
from typing import Any

PROTOCOL = "2025-06-18"


class Server:
    def __init__(self, entry: dict) -> None:
        self.entry = entry  # {"command", "args", "env"}
        self.process: subprocess.Popen | None = None
        self.last_id = 0

    def call_tool(self, name: str, arguments: dict) -> dict:
        """{"text": the reply's text}, with "error": True when the tool refused or failed."""
        self.start()
        result = self._request("tools/call", {"name": name, "arguments": arguments})
        text = "".join(part.get("text", "") for part in result.get("content", []))
        return {"text": text, "error": True} if result.get("isError") else {"text": text}

    def tools(self) -> list[dict]:
        self.start()
        return self._request("tools/list", {})["tools"]

    def start(self) -> None:
        if self.process is None:
            self.process = subprocess.Popen(
                [self.entry["command"], *self.entry.get("args", [])],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                env={**os.environ, **self.entry.get("env", {})},
                text=True,
            )
            client = {"name": "fake-cli", "version": "0"}
            self._request(
                "initialize",
                {"protocolVersion": PROTOCOL, "capabilities": {}, "clientInfo": client},
            )
            self._send({"jsonrpc": "2.0", "method": "notifications/initialized"})

    def close(self) -> None:
        if self.process is None:
            return
        self.process.stdin.close()
        try:
            self.process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()

    def _send(self, message: dict) -> None:
        self.process.stdin.write(json.dumps(message) + "\n")
        self.process.stdin.flush()

    def _request(self, method: str, params: dict) -> Any:
        self.last_id += 1
        self._send({"jsonrpc": "2.0", "id": self.last_id, "method": method, "params": params})
        for line in self.process.stdout:  # skips the server's notifications
            message = json.loads(line)
            if message.get("id") == self.last_id:
                if "error" in message:
                    raise RuntimeError(f"{method}: {message['error']}")
                return message["result"]
        raise RuntimeError(f"{method}: the MCP server closed without a reply")
