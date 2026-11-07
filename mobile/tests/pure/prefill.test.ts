/**
 * The E3.1 payee prefill rule (`src/ledger/prefill.ts`): web's two blanks —
 * the category from the payee's default account, the amount from its last
 * transaction — generalised to "the leg carrying that account" so they fire on
 * a form that starts with two blank legs. The invariant that matters is the
 * one web guards: **only blank fields are written** (a half-filled form is
 * never overwritten), and an amount may only travel between legs posting to
 * the same account (money in is positive, out negative — a cross-account fill
 * would flip the sign).
 */
import { describe, expect, it } from "vitest";

import type { Amount, LegDraft, Split, Transaction, TransactionDraft } from "@pymoney/core";

import { prefillAmount, prefillCategory } from "../../src/ledger/prefill";

function amt(minor: number, commodity_id = "eur"): Amount {
  return { commodity_id, commodity: commodity_id === "eur" ? "EUR" : "USD", minor, scale: 100, text: "" };
}

function leg(patch: { key?: string; account_id?: string; value?: string } = {}): LegDraft {
  return {
    key: patch.key ?? "leg-1",
    account_id: patch.account_id ?? "",
    value: patch.value ?? "",
    quantity: "",
    memo: "",
    tag_ids: [],
    new_tag_names: [],
    keep: { reconcile_state: "NOT_RECONCILED", reconcile_date: null, action: "", number: "", payee_id: null },
  };
}

function draft(legs: LegDraft[], patch: Partial<TransactionDraft> = {}): TransactionDraft {
  return { date: "2026-01-15", payee_id: null, memo: "", number: "", legs, ...patch };
}

function split(account_id: string, value: Amount, id = account_id): Split {
  return {
    id,
    account_id,
    value,
    quantity: value,
    action: "",
    memo: "",
    number: "",
    payee_id: null,
    reconcile_date: null,
    reconcile_state: "NOT_RECONCILED",
    tag_ids: [],
  };
}

function previous(splits: Split[]): Transaction {
  return {
    id: "tx-1",
    date: "2026-01-10",
    payee_id: "pay-1",
    memo: "",
    splits,
    currency: "EUR",
    currency_id: "eur",
    entered_at: null,
    imported_id: null,
    is_stock_split: false,
    locked: false,
    number: "",
    reconcile_state: "NOT_RECONCILED",
    revision: 1,
    rounding: "HALF_EVEN",
  };
}

describe("prefillCategory", () => {
  const known = new Set(["chk", "food", "cash"]);

  it("fills the first blank leg after the first with the payee's default account", () => {
    const next = prefillCategory(
      draft([leg({ key: "a", account_id: "chk" }), leg({ key: "b" }), leg({ key: "c" })]),
      "food",
      known,
    );
    expect(next.legs.map((l) => l.account_id)).toEqual(["chk", "food", ""]);
  });

  it("never writes the first leg, and never overwrites a chosen account", () => {
    const next = prefillCategory(
      draft([leg({ key: "a" }), leg({ key: "b", account_id: "cash" }), leg({ key: "c" })]),
      "food",
      known,
    );
    expect(next.legs.map((l) => l.account_id)).toEqual(["", "cash", "food"]);
  });

  it("is a no-op without a default account, without a blank leg, or for an account the book no longer has", () => {
    const two = draft([leg({ key: "a", account_id: "chk" }), leg({ key: "b", account_id: "cash" })]);
    expect(prefillCategory(two, "food", known)).toBe(two);
    expect(prefillCategory(two, null, known)).toBe(two);
    // A stale default_account_id must not become "Unknown account." for ever.
    const blank = draft([leg({ key: "a", account_id: "chk" }), leg({ key: "b" })]);
    expect(prefillCategory(blank, "gone", known)).toBe(blank);
  });
});

describe("prefillAmount", () => {
  // The last transaction with this payee: paid from Checking into Food.
  const last = previous([split("chk", amt(-8_420)), split("food", amt(8_420))]);

  it("writes the split's exact decimal onto the leg carrying that account", () => {
    const next = prefillAmount(
      draft([leg({ key: "a", account_id: "chk" }), leg({ key: "b", account_id: "food" })]),
      last,
      "food",
      "eur",
    );
    expect(next.legs.map((l) => l.value)).toEqual(["", "84.20"]);
  });

  it("picks the split of the payee's default account, so the sign follows the account", () => {
    const next = prefillAmount(
      draft([leg({ key: "a", account_id: "food" }), leg({ key: "b", account_id: "chk" })]),
      last,
      "food",
      "eur",
    );
    // The Food split is +84.20: it lands on the Food leg, never on Checking.
    expect(next.legs.map((l) => l.value)).toEqual(["84.20", ""]);
  });

  it("falls back to the first split when no split carries the default account", () => {
    const next = prefillAmount(
      draft([leg({ key: "a", account_id: "chk" }), leg({ key: "b", account_id: "food" })]),
      last,
      null,
      "eur",
    );
    expect(next.legs.map((l) => l.value)).toEqual(["-84.20", ""]);
  });

  it("never overwrites an amount the user typed", () => {
    const next = prefillAmount(
      draft([leg({ key: "a", account_id: "chk", value: "1.00" }), leg({ key: "b", account_id: "food" })]),
      last,
      "food",
      "eur",
    );
    expect(next.legs.map((l) => l.value)).toEqual(["1.00", "84.20"]);
  });

  it("is a no-op when the split is in another currency or no leg carries its account", () => {
    const foreign = previous([split("wallet", amt(10_850, "usd"))]);
    const two = draft([leg({ key: "a", account_id: "chk" }), leg({ key: "b", account_id: "food" })]);
    expect(prefillAmount(two, foreign, null, "eur")).toBe(two);
    const unmatched = previous([split("other", amt(100))]);
    expect(prefillAmount(two, unmatched, null, "eur")).toBe(two);
  });

  it("round-trips the stored minor units exactly", () => {
    const odd = previous([split("chk", amt(-1))]);
    const next = prefillAmount(draft([leg({ key: "a", account_id: "chk" }), leg({ key: "b" })]), odd, null, "eur");
    expect(next.legs[0]!.value).toBe("-0.01");
  });
});
