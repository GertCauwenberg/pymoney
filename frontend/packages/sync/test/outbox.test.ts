/**
 * The outbox command registry (E5.3): what each queued write looks like on
 * the wire, and the optimistic mirror effect it has while it waits. Money is
 * exact throughout — the builders parse the wire's decimal strings into
 * integer minor units and the residual leg gets the negated sum.
 */
import type { BudgetMonthsIn, LegIn, TransactionIn, TransactionUpdateIn } from "@pymoney/core";

import {
  createTransactionCommand,
  deleteTransactionCommand,
  optimisticBudgetMonths,
  optimisticEffect,
  optimisticTransactionCreate,
  optimisticTransactionUpdate,
  patchBudgetCommand,
  updateTransactionCommand,
  type MirrorBudget,
  type MirrorTransaction,
  type OptimisticRefs,
  type OutboxEntry,
} from "../src";

const refs: OptimisticRefs = {
  baseCurrencyId: "eur",
  factors: new Map([
    ["eur", 100],
    ["usd", 100],
    ["jpy", 1],
  ]),
  accountCommodity: new Map([
    ["chk", "eur"],
    ["food", "eur"],
    ["wallet", "usd"],
    ["yen", "jpy"],
  ]),
};

let minted = 0;
const mint = () => `split-${++minted}`;

/** A leg as the wire carries it: the server-side defaults made explicit. */
function leg(over: Partial<LegIn> & { account_id: string }): LegIn {
  return {
    value: null,
    quantity: null,
    memo: "",
    number: "",
    action: "",
    payee_id: null,
    reconcile_state: "NOT_RECONCILED",
    reconcile_date: null,
    tag_ids: [],
    ...over,
  };
}

function entry(over: Partial<OutboxEntry> & Pick<OutboxEntry, "op" | "body" | "entityId">): OutboxEntry {
  return {
    seq: 1,
    bookId: "b1",
    method: "POST",
    path: "/books/b1/transactions",
    idempotencyKey: "mobile-k1",
    queuedAt: "2026-02-01T00:00:00Z",
    summary: "",
    state: "pending",
    error: null,
    ...over,
  };
}

const createBody: TransactionIn = {
  id: "tx-1",
  date: "2026-02-01",
  legs: [
    leg({ account_id: "food", value: "84.20", tag_ids: ["tag-fun"] }),
    leg({ account_id: "chk", memo: "card payment" }),
  ],
  currency_id: "eur",
  memo: "weekly shop",
  payee_id: "pay-gro",
  number: "INV-1",
  rounding: "HALF_EVEN",
};

describe("the command registry", () => {
  it("maps each write to one request, with the entity it writes", () => {
    const create = createTransactionCommand("b1", createBody);
    expect(create).toMatchObject({
      op: "create_transaction",
      method: "POST",
      path: "/books/b1/transactions",
      entityId: "tx-1",
    });
    // The summary names the write for the Sync Issues list.
    expect(create.summary).toBe("Post transaction 2026-02-01 weekly shop");

    const update = updateTransactionCommand("b1", "tx-1", { memo: "the big shop" });
    expect(update).toMatchObject({
      op: "update_transaction",
      method: "PATCH",
      path: "/books/b1/transactions/tx-1",
      entityId: "tx-1",
    });

    const remove = deleteTransactionCommand("b1", "tx-1", { date: "2026-02-01", memo: "weekly shop" });
    expect(remove).toMatchObject({
      op: "delete_transaction",
      method: "DELETE",
      path: "/books/b1/transactions/tx-1",
      body: null,
      entityId: "tx-1",
    });
    expect(remove.summary).toBe("Delete transaction 2026-02-01 weekly shop");

    const budget = patchBudgetCommand("b1", "acc-1", { months: { "2026-02": "45.00" } });
    expect(budget).toMatchObject({
      op: "patch_budget",
      method: "PATCH",
      path: "/books/b1/accounts/acc-1/budget",
      entityId: "acc-1",
    });
  });

  it("a create without a client-chosen id is a programming error", () => {
    expect(() => createTransactionCommand("b1", { ...createBody, id: null })).toThrow();
  });
});

describe("the optimistic effect of a queued create", () => {
  it("values every leg in exact minor units and balances the residual leg", () => {
    const tx = optimisticTransactionCreate(createBody, refs, mint, "2026-02-01T00:00:00Z");
    expect(tx).not.toBeNull();
    expect(tx!.splits.map((s) => ({ id: s.id, value: s.value, quantity: s.quantity, tag_ids: s.tag_ids }))).toEqual([
      {
        id: "split-1",
        value: { commodity_id: "eur", minor: 8_420, scale: 100 },
        // Same commodity: the quantity is the value.
        quantity: { commodity_id: "eur", minor: 8_420, scale: 100 },
        tag_ids: ["tag-fun"],
      },
      {
        id: "split-2",
        // The residual leg gets the negated sum — as the server books it.
        value: { commodity_id: "eur", minor: -8_420, scale: 100 },
        quantity: { commodity_id: "eur", minor: -8_420, scale: 100 },
        tag_ids: [],
      },
    ]);
    expect(tx!.splits[1]!.memo).toBe("card payment");
    // A create is not confirmed yet: no revision, not locked, no split marks.
    expect(tx!.revision).toBe(0);
    expect(tx!.locked).toBe(false);
    expect(tx!.payee_id).toBe("pay-gro");
  });

  it("keeps a foreign leg's quantity in the account's own commodity", () => {
    const body: TransactionIn = {
      ...createBody,
      legs: [
        leg({ account_id: "chk", value: "-100.00" }),
        leg({ account_id: "wallet", value: "100.00", quantity: "108.50" }),
      ],
    };
    const tx = optimisticTransactionCreate(body, refs, mint, "now");
    expect(tx!.splits.map((s) => s.quantity)).toEqual([
      { commodity_id: "eur", minor: -10_000, scale: 100 },
      { commodity_id: "usd", minor: 10_850, scale: 100 },
    ]);
  });

  it("parses what it can and refuses what it cannot — never a float", () => {
    // A commodity the mirror has not pulled: no invented figure.
    const unknown = optimisticTransactionCreate(
      { ...createBody, currency_id: "chf" },
      refs,
      mint,
      "now",
    );
    expect(unknown).toBeNull();
    // An unparseable amount: the whole build fails, not half of it.
    const bad = optimisticTransactionCreate(
      { ...createBody, legs: [leg({ account_id: "food", value: "84,20x" })] },
      refs,
      mint,
      "now",
    );
    expect(bad).toBeNull();
    // Two blank legs cannot balance.
    const twoBlanks = optimisticTransactionCreate(
      {
        ...createBody,
        legs: [leg({ account_id: "food" }), leg({ account_id: "chk" })],
      },
      refs,
      mint,
      "now",
    );
    expect(twoBlanks).toBeNull();
  });
});

describe("the optimistic effect of queued edit and delete", () => {
  const base = (): MirrorTransaction =>
    optimisticTransactionCreate(createBody, refs, () => "base-split", "2026-02-01T00:00:00Z")!;

  it("an edit carries the body's facts over the stored row", () => {
    const body: TransactionUpdateIn = { memo: "the big shop" };
    const next = optimisticTransactionUpdate(base(), body, refs, mint);
    expect(next!.memo).toBe("the big shop");
    // Everything else — including the splits — is untouched.
    expect(next!.date).toBe("2026-02-01");
    expect(next!.splits).toEqual(base().splits);
  });

  it("an edit with legs replaces the whole leg set, never merges", () => {
    const body: TransactionUpdateIn = {
      legs: [leg({ account_id: "chk", value: "-1.00" })],
    };
    const next = optimisticTransactionUpdate(base(), body, refs, mint);
    expect(next!.splits).toHaveLength(1);
    expect(next!.splits[0]!.value).toEqual({ commodity_id: "eur", minor: -100, scale: 100 });
  });

  it("a delete removes the row", () => {
    const out = optimisticEffect(
      entry({ op: "delete_transaction", method: "DELETE", body: null, entityId: "tx-1" }),
      { transaction: base(), budget: null },
      refs,
      mint,
      "now",
    );
    expect(out).toEqual({ kind: "effect", effect: { entityKind: "TRANSACTION", action: "remove", id: "tx-1" } });
  });

  it("an edit or delete of a transaction that is gone refuses too — desktop's cascade", () => {
    for (const op of ["update_transaction", "delete_transaction"] as const) {
      const out = optimisticEffect(
        entry({ op, body: op === "delete_transaction" ? null : { memo: "x" }, entityId: "tx-1" }),
        { transaction: null, budget: null },
        refs,
        mint,
        "now",
      );
      expect(out).toEqual({ kind: "gone" });
    }
  });
});

describe("the optimistic effect of a queued budget month patch", () => {
  const base: MirrorBudget = {
    id: "bud-1",
    account_id: "acc-1",
    currency_id: "eur",
    months: { "2026-01": { commodity_id: "eur", minor: 4_000, scale: 100 } },
    revision: 3,
  };

  it("patches the months on screen in exact minor units and clears a null", () => {
    const next = optimisticBudgetMonths(base, { months: { "2026-01": null, "2026-02": "45.00" } }, refs);
    expect(next!.months).toEqual({
      "2026-02": { commodity_id: "eur", minor: 4_500, scale: 100 },
    });
    // Months the patch does not name keep what they had.
    const untouched = optimisticBudgetMonths(base, { months: { "2026-03": "1.00" } }, refs);
    expect(untouched!.months["2026-01"]).toEqual({ commodity_id: "eur", minor: 4_000, scale: 100 });
  });

  it("a plan the mirror does not have waits for the pull — the server owns the id", () => {
    const out = optimisticEffect(
      entry({ op: "patch_budget", method: "PATCH", body: { months: {} }, entityId: "acc-1" }),
      { transaction: null, budget: null },
      refs,
      mint,
      "now",
    );
    expect(out).toEqual({ kind: "effect", effect: null });
  });
});
