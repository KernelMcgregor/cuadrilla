"""The owner's secret (#694, ADR 0028): what tells the owner's answer from an agent's.

Agents run as the owner, so an agent that may run any command can call the service on the
loopback, and unset ORCH_TURN first. The desktop app makes a random secret at start and passes it
to the service it starts only (ENV), as it does the browser tools' (preview.py); its main process
sends it in HEADER on its calls. The service takes it out of its environment when it starts
serving (`take`), so no runner, turn or command it starts inherits it.

A service that holds it refuses, without it, an answer for a workflow's step, to a request for
approval or to one to sign in, a change of a project's run commands, and everything about its
connections (core/connections.py) and their keys. A service that doesn't hold it (one started without the app)
can't tell. `cuadrilla decide` writes the state itself, so it asks the running service whether it
holds the secret (/api/ping) and then refuses those answers too; without such a service it refuses
inside a turn only. An agent can still write the state's files, as any program of the owner's can.
"""

from __future__ import annotations

import hmac
import os

# Internal names: they keep the project's former name through a rename (docs/adr/0004).
ENV = "OPENFLEET_OWNER_SECRET"
HEADER = "X-Openfleet-Owner"

IN_THE_APP = "answer it in the app"

_taken: str | None = None  # the secret, once `take` has moved it out of os.environ


def take() -> None:
    """Moves the secret out of this process's environment and keeps it here, so nothing this
    process starts inherits it: the service calls it before it serves."""
    global _taken
    secret = os.environ.pop(ENV, None)
    if secret:
        _taken = secret


def held() -> str | None:
    """The secret, when this process was given one."""
    return os.environ.get(ENV) or _taken or None


def confirmed(proof: str | None) -> bool:
    """Whether a call that gave `proof` may act for the owner: always without a secret (this
    process can't tell), else only with the secret itself."""
    secret = held()
    if secret is None:
        return True
    return proof is not None and hmac.compare_digest(proof.encode(), secret.encode())
