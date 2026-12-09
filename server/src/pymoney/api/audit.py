"""Security events: who tried to authenticate, and what came of it.

One JSON object per line on the ``pymoney.security`` logger, so an operator
can grep it, ship it, or hang an alert on it without parsing prose. Every
line is self-describing: ``{"event": ..., ...}`` with the fields that matter
for the story -- the resolved client address, the address in the request,
what the outcome was. Passwords and tokens are never part of it.

Severity carries the meaning. Routine outcomes (a login, a wrong password
typed once) are INFO: the audit trail an operator reads after the fact.
Anything that shows someone is *guessing* -- an attempt refused by a
throttle or by the backoff -- is WARNING, so the usual "warnings from
pymoney" alerting picks up a brute-force campaign without paging anyone
over a typo.
"""

from __future__ import annotations

import json
import logging

__all__ = ["alert", "event", "log"]

log = logging.getLogger("pymoney.security")


def event(name: str, **fields: object) -> None:
    """Record a routine outcome (INFO)."""
    _write(logging.INFO, name, fields)


def alert(name: str, **fields: object) -> None:
    """Record something an operator should notice (WARNING): someone is
    guessing, and the server is saying no."""
    _write(logging.WARNING, name, fields)


def _write(level: int, name: str, fields: dict[str, object]) -> None:
    log.log(
        level, "%s", json.dumps({"event": name, **fields}, sort_keys=True, default=str)
    )
