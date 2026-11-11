#!/usr/bin/env python3
"""Seed the e2e API with a known user, book, accounts and transactions (E9.1).

Runs against the API booted by ``e2e/run.sh`` — frontend/e2e's boot pattern:
fresh SQLite, registration open, activation link delivered to a file mailbox.
The Maestro flows under ``e2e/*.yaml`` assume exactly these fixtures; if you
change a name or an amount here, update the flows' assertions too.

Standard library only on purpose: the seeder must not depend on the venv.

Fixture figures (en locale formatting):
    Checking balance = -45.50 - 60.00 - 23.75 + 2000.00 = 1870.75 -> "1,870.75"
    Food spend (30 days) = 45.50 + 23.75 = 69.25 across 2 transactions.
"""

from __future__ import annotations

import json
import re
import sys
import urllib.error
import urllib.request
from datetime import date, timedelta

EMAIL = "e2e@example.com"
PASSWORD = "correct horse battery staple"
DISPLAY_NAME = "E2E"
BOOK_NAME = "E2E Book"

CHECKING = "Checking"
FOOD = "Food"
GAS = "Gas"
SALARY = "Salary"


def call(method: str, url: str, body: dict | None = None, token: str | None = None) -> dict | None:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    if token is not None:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req) as response:
            raw = response.read()
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as error:
        detail = error.read().decode(errors="replace")
        raise SystemExit(f"{method} {url} -> {error.code}: {detail}") from None


def activation_token(mailbox: str, email: str) -> str:
    """The token from the emailed link — the body's URL fragment carries it."""
    with open(mailbox, encoding="utf-8") as handle:
        for line in handle:
            if not line.strip():
                continue
            message = json.loads(line)
            if message.get("to") != email:
                continue
            match = re.search(r"#token=(\S+)", message.get("body", ""))
            if match:
                return match.group(1)
    raise SystemExit(f"no activation mail for {email} in {mailbox}")


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: seed.py <api-base-url> <mailbox-path>")
    base = sys.argv[1].rstrip("/")
    mailbox = sys.argv[2]

    # -- account: register, activate through the emailed link, keep the bearer
    call("POST", f"{base}/auth/register", {"email": EMAIL, "password": PASSWORD, "display_name": DISPLAY_NAME})
    token = activation_token(mailbox, EMAIL)
    session = call("POST", f"{base}/auth/activate", {"token": token})
    assert session is not None and session.get("token"), session
    auth = session["token"]

    # -- one book, base currency EUR
    book = call("POST", f"{base}/books", {"name": BOOK_NAME, "base_currency_code": "EUR", "base_currency_name": "Euro", "base_currency_scale": 2}, auth)
    assert book is not None
    book_id = book["id"]

    # -- flat accounts: Home shows depth-0 rows, so no placeholder parents
    def account(name: str, kind: str) -> str:
        row = call("POST", f"{base}/books/{book_id}/accounts", {"name": name, "type": kind, "placeholder": False}, auth)
        assert row is not None
        return row["id"]

    checking = account(CHECKING, "CHECKING")
    food = account(FOOD, "EXPENSE")
    gas = account(GAS, "EXPENSE")
    salary = account(SALARY, "INCOME")

    def payee(name: str) -> str:
        row = call("POST", f"{base}/books/{book_id}/payees", {"name": name}, auth)
        assert row is not None
        return row["id"]

    grocery_store = payee("Grocery Store")
    gas_station = payee("Gas Station")
    employer = payee("Employer")

    def transaction(when: date, memo: str, payee_id: str, legs: list[tuple[str, str]]) -> None:
        call(
            "POST",
            f"{base}/books/{book_id}/transactions",
            {
                "date": when.isoformat(),
                "memo": memo,
                "payee_id": payee_id,
                # Money into an account is positive, money out of it negative.
                "legs": [{"account_id": account_id, "value": value} for account_id, value in legs],
                "rounding": "HALF_EVEN",
            },
            auth,
        )

    today = date.today()
    transaction(today - timedelta(days=3), "Weekly groceries", grocery_store, [(food, "45.50"), (checking, "-45.50")])
    transaction(today - timedelta(days=7), "Fuel", gas_station, [(gas, "60.00"), (checking, "-60.00")])
    transaction(today - timedelta(days=10), "More groceries", grocery_store, [(food, "23.75"), (checking, "-23.75")])
    transaction(today - timedelta(days=15), "Salary", employer, [(checking, "2000.00"), (salary, "-2000.00")])

    print(f"seeded user {EMAIL} book {BOOK_NAME!r} ({book_id})")
    print("flow expectations: Checking shows 1,870.75; Food drill-down lists 2 transactions")


if __name__ == "__main__":
    main()
