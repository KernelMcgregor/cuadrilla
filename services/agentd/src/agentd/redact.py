"""Tokens of well-known formats, and their removal from what a tool was given and returned.

Only formats that name themselves are here (a prefix, a key's header). A guess such as
`password = …` would garble ordinary code, so other secrets stay (ADR 0014). Redact before
cutting a text: half a token matches no format.
"""

from __future__ import annotations

import re
from typing import Any

REDACTED = "[redacted]"

# A token begins at a word, or after an escaped line break or tab (JSON, a shell's string).
_START = r"(?:\b|(?<=\\[nrt]))"
KEY_HEADER = r"-----BEGIN [A-Z ]*PRIVATE KEY-----"
TOKENS = (
    _START + r"sk-[A-Za-z0-9_-]{20,}",  # Anthropic (sk-ant-…) and OpenAI keys
    _START + r"gh[pousr]_[A-Za-z0-9]{30,}",
    _START + r"github_pat_[A-Za-z0-9_]{20,}",
    # GitLab's: personal, deploy, trigger, runner, job, feed, SCIM, agent, mail, OAuth and flags.
    _START + r"gl(?:pat|dt|ptt|rtr?|cbt|ft|soat|agent|imt|oas|ffct)-[A-Za-z0-9_.=-]{20,}",
    _START + r"(?:AKIA|ASIA)[0-9A-Z]{16}\b",
    _START + r"xox[abprs]-[A-Za-z0-9-]{10,}",
    _START + r"AIza[0-9A-Za-z_-]{35}",
    _START + r"eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}",  # a JWT
)
# A private key to its end, or, where the end is missing (`head`), its lines of base64.
_KEY = (
    KEY_HEADER + r"(?:(?s:.{0,10000}?)-----END [A-Z ]*PRIVATE KEY-----"
    r"|(?:(?:\s|\\[nr])+[A-Za-z0-9+/=]{40,})*)"
)
_KNOWN = re.compile("|".join((_KEY, *TOKENS)))


def redact(value: Any) -> Any:
    """`value` (a text, or JSON data with texts in it) with REDACTED for each known token."""
    if isinstance(value, str):
        return _KNOWN.sub(REDACTED, value)
    if isinstance(value, dict):
        return {redact(key): redact(item) for key, item in value.items()}
    if isinstance(value, list):
        return [redact(item) for item in value]
    return value


def redact_diff(diff: str) -> str:
    """`redact` for a unified diff: a token over several lines (a private key) keeps their number
    and each one's `+`, `-` or space, so that the hunks still add up."""

    def lines(match: re.Match[str]) -> str:
        _, *more = match.group().split("\n")
        return "\n".join([REDACTED, *(line[:1] + REDACTED for line in more)])

    return _KNOWN.sub(lines, diff)
