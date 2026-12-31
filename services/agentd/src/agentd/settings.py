"""Model and effort defaults per tier, set globally and overridable per project.

Three tiers: the top-level `orchestrator`, a project's `lead` (any role that may run
sub-agents) and `worker` (every other role). Settings are kept per provider because model
names and effort levels are provider-specific:

    {"worker": {"claude": {"model": "haiku", "effort": "low"}, "codex": {"model": "gpt-6-luna"}}}

Precedence for one turn, first hit wins:
    explicit value on the agent -> a task's workflow role -> the project's `role_models`
    -> the global `role_models` -> the role file's model or effort -> project setting
    -> global setting -> nothing (the CLI's own default)

`role_models` sets a role's model, effort and Claude's advisor per provider, without
copying the role file:

    {"explorer": {"claude": {"model": "haiku", "effort": "low", "advisor": "opus"}}}

The role's values (its file: project, home, packaged; roles.py) count only for agents of
the role's provider. The advisor comes from `role_models` and the role (resolve).

Values are resolved when a turn starts, so a changed setting applies to an existing
agent's next message.

One more key, `archive_after_hours`, is not a tier: after how many idle hours a finished
agent whose work is safe is archived automatically (0: never). A project's value overrides
the global one; without either it is ARCHIVE_AFTER_DEFAULT.

Likewise `done_after_days`: after how many idle days a chat in review counts as done
(core/chats.py: auto_done; 0: never); without a value it is DONE_AFTER_DEFAULT.

And `keep_awake`, global only: whether a turn keeps the machine from sleeping on idle
(keep_awake.py); on unless set to false. Likewise `desktop_notifications`, global only:
whether this machine shows desktop notifications (desktop.py). And `attribution`, global
only: whether agents add attribution lines to their commits and pull requests
(roles.attribution); off unless set to true, and while it is off the CLIs' own are turned off
too; read when a turn starts. And `bot_coauthor`, global only, for when `attribution` is on:
whether the attribution section of the agents' system prompts asks for the project bot's
Co-Authored-By trailer in every commit message (roles.attribution); off unless set to true, and
without a bot (config.BOT_NAME) on adds nothing; read when a turn starts.

And `compact_at_tokens`: when a turn ends with the agent's context above this many tokens,
an automatic compaction is queued (Orchestrator.auto_compact; 0: never). A project's value
overrides the global one; without either it is COMPACT_AT_DEFAULT.

And `capabilities` ({"chrome": true}) and `role_capabilities` ({"reviewer": {"chrome":
false}}), globally and per project: which capabilities agents get (capabilities.py, where
the precedence is).

And `weekly_limit_usd`, global only: the weekly spend in USD the token ledger measures the
week against (core/ledger.py); entered by hand, as no provider reports its plan's limit.
"""

from __future__ import annotations

import math
from typing import Any

from . import capabilities, providers
from .models import Agent
from .roles import Role
from .store import Store

TIERS = ("orchestrator", "lead", "worker")
GLOBAL = ""
FIELDS = ("model", "effort")
ROLE_MODELS = "role_models"
ROLE_FIELDS = (*FIELDS, "advisor")
ADVISOR_PROVIDER = "claude"  # the only CLI with an advisor tool (providers/claude.py)
WORKFLOW_PROVIDER = "claude"  # the provider whose models workflows name (workflows.py)
ARCHIVE_AFTER = "archive_after_hours"
ARCHIVE_AFTER_DEFAULT = 24.0
DONE_AFTER = "done_after_days"
DONE_AFTER_DEFAULT = 14.0
KEEP_AWAKE = "keep_awake"
COMPACT_AT = "compact_at_tokens"
COMPACT_AT_DEFAULT = 256_000
DESKTOP_NOTIFICATIONS = "desktop_notifications"
ATTRIBUTION = "attribution"
BOT_COAUTHOR = "bot_coauthor"
# The owner's consent to spend usage credits on Fable (a workflow with a Fable role needs it).
FABLE_CREDITS = "fable_usage_credits"
# Global on/off keys: on unless set to false, except those of OFF_SWITCHES, off unless set to
# true.
SWITCHES = (KEEP_AWAKE, DESKTOP_NOTIFICATIONS, ATTRIBUTION, BOT_COAUTHOR, FABLE_CREDITS)
OFF_SWITCHES = (ATTRIBUTION, BOT_COAUTHOR, FABLE_CREDITS)
WEEKLY_LIMIT = "weekly_limit_usd"
CAPABILITIES = capabilities.SETTING
ROLE_CAPABILITIES = capabilities.ROLE_SETTING


MODEL_MAX_CHARS = 200


def check_model(value: Any, what: str = "model") -> str:
    """A model name an agent may be set to: any name the provider might accept, but one
    safe as the single argument after `--model`/`-m` (or `--advisor`); `what` names it in
    the error. Raises ValueError."""
    if not isinstance(value, str):
        raise ValueError(f"{what} must be a string (or null to inherit)")
    shown = repr(value[:40] + ("…" if len(value) > 40 else ""))
    if not value:
        raise ValueError(f"{what} must not be empty; clear it to inherit the default instead")
    if len(value) > MODEL_MAX_CHARS:
        raise ValueError(f"{what} {shown} is too long (at most {MODEL_MAX_CHARS} characters)")
    if any(char.isspace() for char in value) or not value.isprintable():
        raise ValueError(f"{what} {shown} must be one word, without spaces or control characters")
    if value.startswith("-"):
        raise ValueError(f"{what} {shown} must not start with '-'")
    return value


def tier_of(agent: Agent, role: Role) -> str:
    if agent.project is None:
        return "orchestrator"
    return "lead" if role.lead else "worker"


def archive_hours(value: Any) -> float | None:
    """An `archive_after_hours` value (idle_time)."""
    return idle_time(value, ARCHIVE_AFTER, "hours")


def done_days(value: Any) -> float | None:
    """A `done_after_days` value (idle_time)."""
    return idle_time(value, DONE_AFTER, "days")


def idle_time(value: Any, key: str, unit: str) -> float | None:
    """A number of hours or days (`unit`) for the setting `key` (>= 0; 0 or "off": never),
    None for empty (inherit). Raises ValueError."""
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    if isinstance(value, str) and value.strip().lower() == "off":
        return 0.0
    try:
        amount = float(value)
    except TypeError, ValueError:
        raise ValueError(f"{key} must be a number of {unit} or 'off'") from None
    if not amount >= 0 or amount == float("inf") or isinstance(value, bool):
        raise ValueError(f"{key} must be 0 or more {unit} ('off' or 0: never)")
    return amount


def archive_after(store: Store, project: str | None) -> float:
    """Idle hours after which the project's agents are archived automatically; 0: never."""
    for scope in ([project] if project else []) + [GLOBAL]:
        value = store.get_settings(scope).get(ARCHIVE_AFTER)
        if value is not None:
            try:
                return archive_hours(value) or 0.0
            except ValueError:
                return 0.0  # unreadable: do not archive
    return ARCHIVE_AFTER_DEFAULT


def done_after(store: Store, project: str) -> float:
    """Idle days after which the project's chats in review count as done; 0: never."""
    for scope in (project, GLOBAL):
        value = store.get_settings(scope).get(DONE_AFTER)
        if value is not None:
            try:
                return done_days(value) or 0.0
            except ValueError:
                return 0.0  # unreadable: leave them in review
    return DONE_AFTER_DEFAULT


def on_off(value: Any, key: str = KEEP_AWAKE) -> bool | None:
    """A value of a switch (`key`): true/false (also on/off, yes/no, 1/0), None for empty
    (the default: on). Raises ValueError."""
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    if isinstance(value, bool):
        return value
    word = str(value).strip().lower()
    if word in ("on", "true", "yes", "1"):
        return True
    if word in ("off", "false", "no", "0"):
        return False
    raise ValueError(f"{key} must be on or off")


def keep_awake(store: Store) -> bool:
    """Whether turns keep the machine awake; an unreadable value counts as the default."""
    return switch(store, KEEP_AWAKE)


def desktop_notifications(store: Store) -> bool:
    """Whether desktop notifications are shown; an unreadable value counts as the default."""
    return switch(store, DESKTOP_NOTIFICATIONS)


def attribution(store: Store) -> bool:
    """Whether agents add attribution lines to commits and pull requests; off unless set to on,
    and an unreadable value counts as off."""
    return switch(store, ATTRIBUTION)


def bot_coauthor(store: Store) -> bool:
    """Whether agents add the project bot's commit trailer (with a bot: roles.bot_trailer);
    off unless set to on, and an unreadable value counts as off."""
    return switch(store, BOT_COAUTHOR)


def fable_usage_credits(store: Store) -> bool:
    """Whether the owner agreed to spend usage credits on Fable; off unless set to on, and an
    unreadable value counts as off."""
    return switch(store, FABLE_CREDITS)


def switch(store: Store, key: str) -> bool:
    """A global switch's value; empty or unreadable counts as its default (SWITCHES)."""
    data = store.get_settings(GLOBAL)
    try:
        value = on_off(data.get(key) if isinstance(data, dict) else None, key)
    except ValueError:
        value = None
    return value is True if key in OFF_SWITCHES else value is not False


def compact_tokens(value: Any) -> int | None:
    """A `compact_at_tokens` value: tokens (>= 0, also `256k` or `1M`; 0 or "off": never),
    None for empty (inherit). Raises ValueError."""
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    if isinstance(value, bool):
        raise ValueError(f"{COMPACT_AT} must be a number of tokens or 'off'")
    text = str(value).strip().lower().replace("_", "")
    if text == "off":
        return 0
    scale = {"k": 1000, "m": 1_000_000}.get(text[-1:], 1)
    try:
        tokens = float(text[:-1] if scale > 1 else text) * scale
    except ValueError:
        raise ValueError(f"{COMPACT_AT} must be a number of tokens or 'off'") from None
    if not 0 <= tokens < float("inf") or not tokens.is_integer():
        raise ValueError(f"{COMPACT_AT} must be a whole number of tokens, 0 or more ('off': never)")
    return int(tokens)


def usd_amount(value: Any, name: str) -> float | None:
    """A positive number of USD, None for empty; `name` words the refusal. Raises ValueError."""
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    if isinstance(value, bool):
        raise ValueError(f"{name} must be a positive number of USD")
    try:
        amount = float(value)
    except TypeError, ValueError:
        raise ValueError(f"{name} must be a positive number of USD") from None
    if not (math.isfinite(amount) and amount > 0):
        raise ValueError(f"{name} must be a positive number of USD")
    return int(amount) if amount.is_integer() else amount


def weekly_limit(value: Any) -> float | None:
    """A `weekly_limit_usd` value: a positive number of USD, None for empty (no limit).
    Raises ValueError."""
    return usd_amount(value, WEEKLY_LIMIT)


def compact_at(store: Store, project: str | None) -> int:
    """Context tokens above which a finished turn queues an automatic compaction; 0: never."""
    for scope in ([project] if project else []) + [GLOBAL]:
        value = store.get_settings(scope).get(COMPACT_AT)
        if value is not None:
            try:
                return compact_tokens(value) or 0
            except ValueError:
                return 0  # unreadable: do not compact
    return COMPACT_AT_DEFAULT


def clean(data: Any) -> dict[str, Any]:
    """Validate a settings document and drop empty values. Raises ValueError."""
    if not isinstance(data, dict):
        raise ValueError("settings must be an object")
    result: dict[str, Any] = {}
    for tier, per_provider in data.items():
        if tier == ARCHIVE_AFTER:
            hours = archive_hours(per_provider)
            if hours is not None:
                result[ARCHIVE_AFTER] = int(hours) if hours.is_integer() else hours
            continue
        if tier == DONE_AFTER:
            days = done_days(per_provider)
            if days is not None:
                result[DONE_AFTER] = int(days) if days.is_integer() else days
            continue
        if tier == COMPACT_AT:
            tokens = compact_tokens(per_provider)
            if tokens is not None:
                result[COMPACT_AT] = tokens
            continue
        if tier == WEEKLY_LIMIT:
            amount = weekly_limit(per_provider)
            if amount is not None:
                result[WEEKLY_LIMIT] = amount
            continue
        if tier == CAPABILITIES:
            if per_provider is not None and (flags := capabilities.clean(per_provider)):
                result[CAPABILITIES] = flags
            continue
        if tier == ROLE_CAPABILITIES:
            if per_provider is not None and (per_role := capabilities.clean_roles(per_provider)):
                result[ROLE_CAPABILITIES] = per_role
            continue
        if tier == ROLE_MODELS:
            if per_provider is not None and (per_role := clean_role_models(per_provider)):
                result[ROLE_MODELS] = per_role
            continue
        if tier in SWITCHES:
            on = on_off(per_provider, tier)
            if on is not None:
                result[tier] = on
            continue
        if tier not in TIERS:
            raise ValueError(f"unknown tier '{tier}' (use: {', '.join(TIERS)})")
        if kept := clean_providers(per_provider, tier, FIELDS):
            result[tier] = kept
    return result


def clean_providers(
    per_provider: Any, where: str, fields: tuple[str, ...]
) -> dict[str, dict[str, str]]:
    """{provider: {field: value}} with empty values dropped. Raises ValueError."""
    if per_provider is not None and not isinstance(per_provider, dict):
        raise ValueError(f"{where} must be an object of providers")
    result = {}
    for provider_name, values in (per_provider or {}).items():
        try:
            provider = providers.get(provider_name)
        except KeyError as exc:
            raise ValueError(exc.args[0]) from None
        kept = {
            key: str(values[key]).strip()
            for key in fields
            if str((values or {}).get(key) or "").strip()
        }
        place = f"{where}/{provider_name}"
        for key in ("model", "advisor"):
            if key in kept:
                try:
                    check_model(kept[key], key)
                except ValueError as exc:
                    raise ValueError(f"{place}: {exc}") from None
        effort = kept.get("effort")
        if effort and effort not in provider.efforts:
            raise ValueError(f"{place}: {providers.no_effort(provider_name, effort)}")
        if "advisor" in kept and provider_name != ADVISOR_PROVIDER:
            raise ValueError(f"{place}: only Claude has an advisor")
        if kept:
            result[provider_name] = kept
    return result


def clean_role_models(value: Any) -> dict[str, dict[str, dict[str, str]]]:
    """A `role_models` setting to store: {role: {provider: {model, effort, advisor}}}.
    Raises ValueError."""
    if not isinstance(value, dict):
        raise ValueError(f"{ROLE_MODELS} must be an object of role names")
    result = {}
    for role, per_provider in value.items():
        if not isinstance(role, str) or not role.strip():
            raise ValueError(f"{ROLE_MODELS}: role names must be non-empty strings")
        if kept := clean_providers(per_provider, f"{ROLE_MODELS}.{role}", ROLE_FIELDS):
            result[role] = kept
    return result


def role_entry(scope: dict[str, Any], role: str, provider: str) -> dict[str, str]:
    """A scope's `role_models` values for a role and provider; only the readable ones, so
    that a value another version stored fails no turn."""
    entry: Any = scope.get(ROLE_MODELS)
    for key in (role, provider):
        entry = entry.get(key) if isinstance(entry, dict) else None
    if not isinstance(entry, dict):
        return {}
    return {key: entry[key] for key in ROLE_FIELDS if isinstance(entry.get(key), str)}


def resolve(store: Store, agent: Agent, role: Role) -> dict[str, str | None]:
    """The model, effort and advisor an agent's next turn runs with. The `role_models`
    settings and then the role's values win over the tier settings; the role's only for
    agents of the role's provider (any agent when it names none): a model name means nothing
    to another provider's CLI. A role generated from a workflow (task_workflow.py) names
    Claude models, so its values are for Claude agents only; it was picked for this one
    task, so it also wins over `role_models`. The tiers name no advisor."""
    tier = tier_of(agent, role)
    scopes = [store.get_settings(agent.project)] if agent.project else []
    scopes.append(store.get_settings(GLOBAL))
    own_role = role.provider in (None, agent.provider) and (
        role.workflow is None or agent.provider == WORKFLOW_PROVIDER
    )
    from_role = {key: getattr(role, key) for key in ROLE_FIELDS} if own_role else {}
    layers: list[dict[str, Any]] = [{key: getattr(agent, key) for key in FIELDS}]
    if role.workflow is not None:
        layers.append(from_role)
    layers += [role_entry(scope, role.name, agent.provider) for scope in scopes]
    layers.append(from_role)
    layers += [scope.get(tier, {}).get(agent.provider, {}) for scope in scopes]
    return {
        key: next((layer[key] for layer in layers if layer.get(key)), None) for key in ROLE_FIELDS
    }
