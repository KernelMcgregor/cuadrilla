"""Provider registry."""

from __future__ import annotations

import importlib
import os

from .agy import AgyProvider
from .base import Invocation, McpServer, Provider, RunContext
from .claude import ClaudeProvider
from .codex import CodexProvider
from .cursor import CursorProvider
from .droid import DroidProvider
from .gemini import GeminiProvider
from .grok import GrokProvider
from .opencode import OpencodeProvider

# The supported harnesses, in the order "the first available one" goes by.
BUILTIN = (
    ClaudeProvider,
    CodexProvider,
    OpencodeProvider,
    CursorProvider,
    GeminiProvider,
    AgyProvider,
    GrokProvider,
    DroidProvider,
)
PROVIDERS: dict[str, Provider] = {cls.name: cls() for cls in BUILTIN}


def _load_plugins() -> None:
    """ORCH_PROVIDERS="name=package.module:Class,..." registers extra providers."""
    for spec in filter(None, os.environ.get("ORCH_PROVIDERS", "").split(",")):
        name, _, target = spec.partition("=")
        module, _, attribute = target.partition(":")
        PROVIDERS[name.strip()] = getattr(importlib.import_module(module), attribute)()


_load_plugins()


def no_effort(name: str, effort: str) -> str:
    """The refusal of an `effort` that provider `name` does not take."""
    levels = ", ".join(get(name).efforts)
    return f"{name} has no effort '{effort}' ({f'use: {levels}' if levels else 'it takes none'})"


def builtin_labels() -> str:
    """The supported harnesses as people read them: `Claude Code, Codex, ... and Antigravity CLI`."""
    labels = [getattr(cls, "label", None) or cls.name for cls in BUILTIN]
    return " and ".join([", ".join(labels[:-1]), labels[-1]] if len(labels) > 1 else labels)


def get(name: str) -> Provider:
    try:
        return PROVIDERS[name]
    except KeyError:
        raise KeyError(f"unknown provider '{name}' (available: {', '.join(PROVIDERS)})") from None


__all__ = ["BUILTIN", "PROVIDERS", "Invocation", "McpServer", "Provider", "RunContext", "get"]
