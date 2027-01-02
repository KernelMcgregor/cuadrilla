"""Tokens of well-known formats, and their removal from what a tool was given and returned.
And the keys a turn's connections were given (`hide`), whatever their format.

Only formats that name themselves are here (a prefix, a key's header). A guess such as
`password = …` would garble ordinary code, so other secrets stay (ADR 0014). Redact before
cutting a text: half a token matches no format.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable
from typing import Any
from urllib.parse import quote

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
_TOKENS = "|".join((_KEY, *TOKENS))
# What `redact` removes: the tokens, and before them the values of `hide`, which `conceal` alone
# removes too. None: nothing is hidden.
_hidden: re.Pattern[str] | None = None
_known = re.compile(_TOKENS)
_SCHEME = re.compile(r"(?:Bearer|Basic|Token|ApiKey)\s+(?=\S{8})", re.IGNORECASE)


def hide(values: Iterable[str]) -> None:
    """From now on `redact` and `conceal` remove these values too, in this process (a runner has
    one turn), and no others: each as it is, as it stands in JSON (also JSON within JSON) and in
    a URL, and an `Authorization` value without its scheme as well."""
    global _hidden, _known
    found = _forms(values)
    _hidden = re.compile(found) if found else None
    _known = re.compile(f"{found}|{_TOKENS}" if found else _TOKENS)


def without(values: Iterable[str], value: Any) -> Any:
    """`value` as `redact` gives it, and without `values` in the forms of `hide`, this once: for a
    process that handles more than one turn's."""
    found = _forms(values)
    return _without(re.compile(f"{found}|{_TOKENS}" if found else _TOKENS), value)


def _forms(values: Iterable[str]) -> str:
    """The pattern of the values, in each form they may have; empty for none."""
    forms: set[str] = set()
    for value in filter(None, values):
        for text in {value, _SCHEME.sub("", value, count=1)}:
            once = json.dumps(text)[1:-1]
            forms |= {text, once, json.dumps(once)[1:-1], quote(text, safe="")}
    # The longest first: a form may begin with another.
    return "|".join(re.escape(form) for form in sorted(forms, key=lambda form: (-len(form), form)))


def conceal(value: Any) -> Any:
    """`value` (as `redact` takes it) without the values of `hide`; tokens stay. For what is
    otherwise kept as it was: a CLI's raw output, an agent's answer."""
    return value if _hidden is None else _without(_hidden, value)


def redact(value: Any) -> Any:
    """`value` (a text, or JSON data with texts in it) with REDACTED for each known token."""
    return _without(_known, value)


def _without(pattern: re.Pattern[str], value: Any) -> Any:
    if isinstance(value, str):
        return pattern.sub(REDACTED, value)
    if isinstance(value, dict):
        return {_without(pattern, key): _without(pattern, item) for key, item in value.items()}
    if isinstance(value, list):
        return [_without(pattern, item) for item in value]
    return value


def redact_diff(diff: str) -> str:
    """`redact` for a unified diff: a token over several lines (a private key) keeps their number
    and each one's `+`, `-` or space, so that the hunks still add up."""

    def lines(match: re.Match[str]) -> str:
        _, *more = match.group().split("\n")
        return "\n".join([REDACTED, *(line[:1] + REDACTED for line in more)])

    return _known.sub(lines, diff)
