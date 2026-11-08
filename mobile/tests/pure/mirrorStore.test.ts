/**
 * SQLite mirror semantics beyond the fixtures: the denormalisations and
 * cleanups the read model (E5.2) depends on, over real SQL via `node:sqlite`.
 */
import type { MirrorBudget, MirrorSplit, MirrorStateOf } from "@pymoney/sync";

import { SqliteReplicaStore } from "../../src/offline/db";
import { MIRROR_DDL, type SqliteDb } from "../../src/offline/mirror";
import { nodeSqliteDb } from "./nodeSqlite";

function split(id: string, over: Partial<MirrorSplit> = {}): MirrorSplit {
  return {
    id,
    account_id: "a1",
    action: "",
    memo: "",
    number: "",
    payee_id: null,
    reconcile_date: null,
    reconcile_state: "NOT_RECONCILED",
    price: null,
    implied_price: null,
    quantity: { commodity_id: "c-eur", minor: 100, scale: 100 },
    value: { commodity_id: "c-eur", minor: 100, scale: 100 },
    tag_ids: [],
    ...over,
  };
}

function tx(id: string, date: string, splits: MirrorSplit[]): MirrorStateOf<"TRANSACTION"> {
  return {
    id,
    date,
    memo: "",
    number: "",
    payee_id: null,
    currency_id: "c-eur",
    rounding: "HALF_EVEN",
    entered_at: null,
    imported_id: null,
    reconcile_state: "NOT_RECONCILED",
    locked: false,
    is_stock_split: false,
    revision: 1,
    splits,
  } as MirrorStateOf<"TRANSACTION">;
}

function budget(id: string, months: MirrorBudget["months"]): MirrorStateOf<"BUDGET"> {
  return { id, account_id: "a1", currency_id: "c-eur", months, revision: 1 };
}

async function fresh(): Promise<{ db: SqliteDb; store: SqliteReplicaStore }> {
  const db = nodeSqliteDb();
  await db.execAsync(MIRROR_DDL);
  return { db, store: new SqliteReplicaStore(db) };
}

describe("SqliteReplicaStore", () => {
  it("denormalises the transaction date onto every split as post_date", async () => {
    const { db, store } = await fresh();
    await store.upsert("b1", "TRANSACTION", tx("tx1", "2026-03-05", [split("s1"), split("s2")]));
    const rows = await db.getAllAsync<{ id: string; post_date: string }>(
      "SELECT id, post_date FROM mirror_split ORDER BY id",
    );
    expect(rows).toEqual([
      { id: "s1", post_date: "2026-03-05" },
      { id: "s2", post_date: "2026-03-05" },
    ]);
  });

  it("rewrites splits and their tags wholesale with the transaction", async () => {
    const { db, store } = await fresh();
    await store.upsert(
      "b1",
      "TRANSACTION",
      tx("tx1", "2026-01-01", [split("s1", { tag_ids: ["t1", "t2"] }), split("s2")]),
    );
    await store.upsert("b1", "TRANSACTION", tx("tx1", "2026-01-02", [split("s9")]));
    const state = await store.snapshot("b1");
    expect(state.transactions[0]?.splits.map((s) => s.id)).toEqual(["s9"]);
    const tags = await db.getAllAsync("SELECT * FROM mirror_split_tag");
    expect(tags).toEqual([]);
  });

  it("keeps split tag order for an exact round-trip", async () => {
    const { store } = await fresh();
    await store.upsert("b1", "TRANSACTION", tx("tx1", "2026-01-01", [split("s1", { tag_ids: ["t2", "t1"] })]));
    const state = await store.snapshot("b1");
    expect(state.transactions[0]?.splits[0]?.tag_ids).toEqual(["t2", "t1"]);
  });

  it("takes splits and budget months with their parents on delete", async () => {
    const { db, store } = await fresh();
    await store.upsert("b1", "TRANSACTION", tx("tx1", "2026-01-01", [split("s1", { tag_ids: ["t1"] })]));
    await store.upsert("b1", "BUDGET", budget("bud1", { "2026-01": { commodity_id: "c-eur", minor: 1, scale: 100 } }));

    await store.remove("b1", "TRANSACTION", "tx1");
    await store.remove("b1", "BUDGET", "bud1");

    expect(await db.getAllAsync("SELECT * FROM mirror_split")).toEqual([]);
    expect(await db.getAllAsync("SELECT * FROM mirror_split_tag")).toEqual([]);
    expect(await db.getAllAsync("SELECT * FROM mirror_budget_month")).toEqual([]);
  });

  it("scopes rows to a book", async () => {
    // Entity ids are global UUIDv7s (the row's PK is the id alone, as in
    // desktop's replica); book_id scopes reads and deletes.
    const { store } = await fresh();
    await store.upsert("b1", "TAG", { id: "t1", name: "one", colour: "", notes: "", closed: false, revision: 1 });
    await store.upsert("b2", "TAG", { id: "t2", name: "two", colour: "", notes: "", closed: false, revision: 1 });
    expect((await store.snapshot("b1")).tags.map((t) => t.id)).toEqual(["t1"]);
    expect((await store.snapshot("b2")).tags.map((t) => t.id)).toEqual(["t2"]);
    await store.remove("b1", "TAG", "t1");
    expect((await store.snapshot("b1")).tags).toEqual([]);
    expect((await store.snapshot("b2")).tags).toHaveLength(1);
  });

  it("round-trips the watermark through a reopen and clears it on wipe", async () => {
    const { db, store } = await fresh();
    expect(await store.getWatermark("b1")).toBeNull();
    await store.setWatermark("b1", 41, "2026-02-01T00:00:00.000Z");

    const reopened = new SqliteReplicaStore(db);
    expect(await reopened.getWatermark("b1")).toBe(41);

    await reopened.wipe();
    expect(await reopened.getWatermark("b1")).toBeNull();
  });

  it("rolls back a failing transaction completely", async () => {
    const { store } = await fresh();
    await store.upsert("b1", "TAG", { id: "t1", name: "before", colour: "", notes: "", closed: false, revision: 1 });
    await expect(
      store.transaction(async () => {
        await store.upsert("b1", "TAG", { id: "t1", name: "after", colour: "", notes: "", closed: false, revision: 2 });
        // NOT NULL violation mid-batch.
        await store.upsert("b1", "TAG", { id: "t2", name: null as never, colour: "", notes: "", closed: false, revision: 1 });
      }),
    ).rejects.toThrow();
    const state = await store.snapshot("b1");
    expect(state.tags).toHaveLength(1);
    expect(state.tags[0]?.name).toBe("before");
    expect(state.tags[0]?.revision).toBe(1);
  });

  it("round-trips nullable columns as null, not absent", async () => {
    const { store } = await fresh();
    await store.upsert("b1", "TRANSACTION", tx("tx1", "2026-01-01", [split("s1", { price: { num: 3, den: 2 } })]));
    const state = await store.snapshot("b1");
    const s = state.transactions[0]?.splits[0];
    expect(s?.price).toEqual({ num: 3, den: 2 });
    expect(s?.implied_price).toBeNull();
    expect(state.transactions[0]?.payee_id).toBeNull();
    expect(state.transactions[0]?.entered_at).toBeNull();
    expect(state.book).toBeNull();
  });

  it("keeps the wire's nullable strings null (no 'null' text corruption)", async () => {
    const { store } = await fresh();
    await store.upsert("b1", "COMMODITY", {
      id: "c1",
      code: "ACME",
      name: "Acme",
      symbol: null,
      kind: "STOCK",
      display_precision: 0,
      minor_unit_factor: 1,
      isin: null,
      quote_source: null,
      revision: 1,
    });
    await store.upsert("b1", "TAG", { id: "t1", name: "plain", colour: null, notes: "", closed: false, revision: 1 });
    const state = await store.snapshot("b1");
    expect(state.commodities[0]).toMatchObject({ symbol: null, isin: null, quote_source: null });
    expect(state.tags[0]?.colour).toBeNull();
  });

  it("round-trips an amount at the exact integer precision limit", async () => {
    const { store } = await fresh();
    // 2^53-1: the largest minor unit a JSON wire can carry exactly, and the
    // mirror stores it in an INTEGER column without touching a float.
    const minor = Number.MAX_SAFE_INTEGER;
    await store.upsert("b1", "TRANSACTION", tx("tx1", "2026-01-01", [split("s1", { quantity: { commodity_id: "c-eur", minor, scale: 1 }, value: { commodity_id: "c-eur", minor, scale: 1 } })]));
    const s = (await store.snapshot("b1")).transactions[0]?.splits[0];
    expect(s?.value.minor).toBe(minor);
  });

  it("wipes atomically: never leaves a watermark over an emptied mirror", async () => {
    const { store } = await fresh();
    await store.upsert("b1", "TAG", { id: "t1", name: "one", colour: null, notes: "", closed: false, revision: 1 });
    await store.setWatermark("b1", 9, "2026-01-01T00:00:00.000Z");
    expect(await store.bookIds()).toEqual(["b1"]);
    await store.wipe();
    expect(await store.bookIds()).toEqual([]);
  });
});
