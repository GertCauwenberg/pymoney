"""Throttling the authentication endpoints.

Every one of them is a lever for someone who is not logged in: ``/login`` runs
a deliberately slow password hash per attempt, so it is both a brute-force
target and a cheap CPU/memory amplifier; ``/register``, ``/forgot-password`` and
``/resend-activation`` each send an email to whatever address is in the body.
None of that needs to be fast, so none of it may be unlimited.

The limiter is a sliding window per key, in process memory. That is the right
size for this server: it runs as a single worker (see the README on one writer
per book), so there is no second process to share a counter with, and a
restart forgetting the counters costs an attacker nothing worth having. Three
keys are checked for every attempt:

* the **client address**, so one machine cannot hammer many accounts;
* the **address in the request** (an email, casefolded), so many machines
  cannot hammer one account, and nobody can flood one mailbox;
* a **server-wide** counter per kind of attempt, so a campaign that rotates
  both of the keys above -- a botnet, or a forged header -- still cannot run
  without bound.

On top of the counters, consecutive *failures* against one account put that
account's next attempt on a growing wait (:class:`FailureBackoff`): a
patient attacker's trickle gets slower the longer it runs, while a typo
costs nothing. A refused request is a 429 with ``Retry-After``; every
refusal is an alert on the audit log (see :mod:`pymoney.api.audit`), because
the whole point of a throttle is to make guessing visible. The limits are
settings (``PYMONEY_AUTH_RATE_*``, ``PYMONEY_AUTH_BACKOFF_*``); zero turns
one off, for a test that needs to log in five hundred times.

Behind a reverse proxy every client shares the proxy's address, which would
throttle the whole household as one user. ``PYMONEY_CLIENT_IP_HEADER`` names
the header the proxy sets (``X-Forwarded-For``) and ``PYMONEY_TRUSTED_PROXIES``
names the proxies allowed to set it. The header is believed only when the
socket's peer is one of those proxies, and then only from the right-hand end:
every proxy appends the address of the peer it served, so the rightmost
entries were written by the proxies and everything further left arrived in
the request -- a client can write that header too, and taking its leftmost
entry would let a client pick its own bucket and change it on every request
to escape the limit entirely.
"""

from __future__ import annotations

import ipaddress
import threading
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from functools import cache
from math import ceil
from time import monotonic
from typing import Annotated, Any

from fastapi import Depends, HTTPException, Request, status

from . import audit
from .settings import Settings

__all__ = [
    "THROTTLED_RESPONSE",
    "AuthThrottle",
    "FailureBackoff",
    "RateLimiter",
    "client_address",
    "get_throttle",
]

_GLOBAL_KEY = "all"
"""The one key of the server-wide limiters: there is nobody to distinguish."""

THROTTLED_RESPONSE: dict[int | str, dict[str, Any]] = {
    429: {
        "description": (
            "Too many attempts from this client, against this address, or in "
            "total; `Retry-After` says when to try again."
        )
    },
}
"""For a route's ``responses=``: the documented shape of a refusal."""


@dataclass
class RateLimiter:
    """At most ``limit`` hits per key in any window of ``seconds``."""

    limit: int
    seconds: float
    now: Callable[[], float] = monotonic
    _hits: dict[str, deque[float]] = field(default_factory=dict, repr=False)
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    @property
    def enabled(self) -> bool:
        return self.limit > 0

    def retry_after(self, key: str) -> float:
        """Seconds until ``key`` may try again; 0 when it may right now.

        Does not record a hit: a refused attempt must not extend the penalty,
        or an attacker could lock the genuine user out for good by retrying.
        """
        if not self.enabled:
            return 0.0
        with self._lock:
            window = self._window(key)
            if len(window) < self.limit:
                return 0.0
            return max(0.0, window[0] + self.seconds - self.now())

    def hit(self, key: str) -> None:
        """Record an attempt for ``key``."""
        if not self.enabled:
            return
        with self._lock:
            self._window(key).append(self.now())

    def _window(self, key: str) -> deque[float]:
        cutoff = self.now() - self.seconds
        if len(self._hits) > 10_000:
            # Keep the table from growing with every address ever seen.
            for stale in [k for k, w in self._hits.items() if not w or w[-1] <= cutoff]:
                del self._hits[stale]
        window = self._hits.setdefault(key, deque())
        while window and window[0] <= cutoff:
            window.popleft()
        return window


@dataclass
class FailureBackoff:
    """A growing wait for whoever keeps getting the password wrong.

    ``threshold`` failures against one account put the *next* attempt on a
    wait of ``base`` seconds; every further failure doubles the wait, up to
    ``cap``. The count starts over after a quiet hour or at the first
    successful login, so a typo costs a second and guessing costs minutes.

    Deliberately not a lockout. Anything keyed on an account is also a lever
    a stranger can pull, so the worst a prober manages here is that the real
    owner waits ``cap`` seconds between tries -- never a closed ledger that
    only an emailed link can open.
    """

    threshold: int = 5
    base: float = 2.0
    cap: float = 120.0
    quiet: float = 3600.0
    now: Callable[[], float] = monotonic
    _state: dict[str, tuple[int, float]] = field(default_factory=dict, repr=False)
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    @property
    def enabled(self) -> bool:
        return self.threshold > 0

    def wait(self, key: str) -> float:
        """Seconds until ``key`` may try again; 0 when it may right now.

        Like :meth:`RateLimiter.retry_after` this records nothing: a refused
        attempt must not extend the penalty.
        """
        if not self.enabled:
            return 0.0
        with self._lock:
            streak, last = self._state.get(key, (0, 0.0))
            if streak < self.threshold or self.now() - last > self.quiet:
                return 0.0
            return max(0.0, last + self._delay(streak) - self.now())

    def failed(self, key: str) -> None:
        """One more wrong password for ``key``."""
        if not self.enabled:
            return
        with self._lock:
            if len(self._state) > 10_000:
                cutoff = self.now() - self.quiet
                for stale in [k for k, w in self._state.items() if w[1] <= cutoff]:
                    del self._state[stale]
            streak, last = self._state.get(key, (0, 0.0))
            if self.now() - last > self.quiet:
                streak = 0
            self._state[key] = (streak + 1, self.now())

    def succeeded(self, key: str) -> None:
        """The password was right: nothing is being guessed here (any more)."""
        with self._lock:
            self._state.pop(key, None)

    def _delay(self, streak: int) -> float:
        return min(self.cap, self.base * 2 ** (streak - self.threshold))


class AuthThrottle:
    """The limiters the auth router consults, built once per application."""

    def __init__(self, settings: Settings, *, now: Callable[[], float] = monotonic):
        minute = 60.0
        self.login_by_client = RateLimiter(
            settings.auth_rate_login_per_client, minute, now
        )
        self.login_by_account = RateLimiter(
            settings.auth_rate_login_per_account, minute, now
        )
        self.login_everywhere = RateLimiter(settings.auth_rate_login_global, minute, now)
        self.mail_by_client = RateLimiter(settings.auth_rate_mail_per_client, minute, now)
        self.mail_by_address = RateLimiter(
            settings.auth_rate_mail_per_address, minute, now
        )
        self.mail_everywhere = RateLimiter(settings.auth_rate_mail_global, minute, now)
        self.backoff = FailureBackoff(
            threshold=settings.auth_backoff_after,
            cap=float(settings.auth_backoff_max_seconds),
            now=now,
        )

    def login_failed(self, who: str) -> None:
        """A wrong password was submitted for ``who``: grow its backoff."""
        self.backoff.failed(who.strip().casefold())

    def login_succeeded(self, who: str) -> None:
        """The password was right: this account is not being guessed at."""
        self.backoff.succeeded(who.strip().casefold())

    def check(
        self, request: Request, settings: Settings, *, login: bool, who: str
    ) -> None:
        """Refuse with 429 if any bucket is full; otherwise count the attempt.

        Counted *before* the work, not after a failure: the cost we are
        protecting -- a password hash, an email -- is paid whether or not the
        attempt succeeds, and so is the information it would leak.
        """
        by_client = self.login_by_client if login else self.mail_by_client
        by_subject = self.login_by_account if login else self.mail_by_address
        everywhere = self.login_everywhere if login else self.mail_everywhere
        client = client_address(request, settings)
        subject = who.strip().casefold()
        wait = max(
            by_client.retry_after(client),
            by_subject.retry_after(subject),
            everywhere.retry_after(_GLOBAL_KEY),
        )
        if login:
            wait = max(wait, self.backoff.wait(subject))
        if wait > 0:
            seconds = max(1, ceil(wait))
            audit.alert(
                "auth.throttled",
                client=client,
                subject=subject,
                login=login,
                retry_after=seconds,
            )
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"too many attempts; try again in {seconds} second(s)",
                headers={"Retry-After": str(seconds)},
            )
        by_client.hit(client)
        by_subject.hit(subject)
        everywhere.hit(_GLOBAL_KEY)


def client_address(request: Request, settings: Settings) -> str:
    """Who is asking, as far as we can tell.

    The socket's peer address -- unless that peer is one of the
    ``trusted_proxies`` and ``client_ip_header`` names a header it set. The
    proxies write that header by appending the address of the peer they
    served, one entry per hop, so walking the chain from the right past the
    trusted hops finds the address the outermost proxy saw. Everything further
    left arrived in the request and is the client's to choose, so it is never
    believed: a client that writes the header itself must not get to pick its
    own bucket.
    """
    peer = _address(request.client.host if request.client else "unknown")
    header = settings.client_ip_header
    if not header or not _is_trusted(peer, settings.trusted_proxies):
        return peer
    chain = [
        entry
        for entry in (part.strip() for part in request.headers.get(header, "").split(","))
        if entry
    ]
    for entry in reversed(chain):
        if not _is_trusted(entry, settings.trusted_proxies):
            return _address(entry)
    return _address(chain[0]) if chain else peer


def get_throttle(request: Request) -> AuthThrottle:
    return request.app.state.throttle


def _address(value: str) -> str:
    """``value`` as a bucket key: one canonical spelling per actual address.

    The same client can otherwise show up in several spellings -- an IPv4
    address seen on a dual-stack socket, or an entry carrying its port -- and
    each spelling would get a bucket of its own.
    """
    try:
        ip = _parse_ip(value)
    except ValueError:
        return value
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        return str(ip.ipv4_mapped)
    return str(ip)


def _is_trusted(address: str, trusted_proxies: list[str]) -> bool:
    """Is ``address`` one of the configured proxies (anything else is not)?"""
    try:
        ip = _parse_ip(address)
    except ValueError:
        return False
    candidates: list[ipaddress.IPv4Address | ipaddress.IPv6Address] = [ip]
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        candidates.append(ip.ipv4_mapped)
    return any(
        candidate.version == network.version and candidate in network
        for candidate in candidates
        for network in _networks(tuple(trusted_proxies))
    )


def _parse_ip(value: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address:
    """An address as a header may carry it: ``192.0.2.1:443``, ``[2001:db8::1]``."""
    value = value.strip()
    if value.startswith("["):
        value = value[1:].split("]")[0]
    elif value.count(":") == 1:
        value = value.split(":")[0]
    return ipaddress.ip_address(value)


@cache
def _networks(
    entries: tuple[str, ...],
) -> tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...]:
    """The trusted proxies as networks. Settings validates the spelling; the
    cache keeps the parse off the per-request path."""
    return tuple(ipaddress.ip_network(entry, strict=False) for entry in entries)


Throttle = Annotated[AuthThrottle, Depends(get_throttle)]
