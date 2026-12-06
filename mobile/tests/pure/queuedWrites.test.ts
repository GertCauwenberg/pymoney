/**
 * The queued-write path (E5.3) over real SQL via `node:sqlite`:
 *
 * - a queued write applies to the mirror at once — the airplane-mode entry
 *   shows before it is confirmed, with exact minor units and the residual
 *   leg balanced exactly as the server books it
 * - the write coordinator sends direct when it can (the form keeps showing
 *   the server's refusal verbatim) and queues only when the server cannot be
 *   reached or older writes are still waiting
 * - an edit or delete whose transaction is gone answers `gone` — it
 *   depended on what the server refused, so it is refused too
 */
import { ApiError } from "@pymoney/core";
import {
  createTransactionCommand,
  deleteTransactionCommand,
  updateTransactionCommand,
  type OutboxEntry,
} from "@pymoney/sync";

import { SqliteReplicaStore } from "../../src/offline/db";
import { MIRROR_DDL, readTransactionEntity, upsertEntity, type SqliteDb } from "../../src/offline/mirror";
import { applyQueuedEntry } from "../../src/offline/optimistic";
import { OUTBOX_DDL, SqliteOutboxStore } from "../../src/offline/outbox";
import { WriteCoordinator } from "../../src/offline/writes";
import { nodeSqliteDb } from "./nodeSqlite";

async function fresh(): Promise<{ db: SqliteDb; store: SqliteReplicaStore; outbox: SqliteOutboxStore }> {
  const db = nodeSqliteDb();
  await db.execAsync(MIRROR_DDL + OUTBOX_DDL);
  const store = new SqliteReplicaStore(db);
  // What the optimistic builders need to value a command: the book's base
  // commodity and one account in each.
  await upsertEntity(db, "b1", "BOOK", {
    id: "b1",
    name: "Personal",
    base_currency_id: "c-eur",
    role: "owner",
    revision: 1,
  });
  for (const [id, code, factor] of [
    ["c-eur", "EUR", 100],
    ["c-usd", "USD", 100],
  ] as const) {
    await upsertEntity(db, "b1", "COMMODITY", {
      id,
      code,
      name: code,
      symbol: code,
      kind: "CURRENCY",
      display_precision: 2,
      minor_unit_factor: factor,
      isin: null,
      quote_source: null,
      revision: 1,
    });
  }
  for (const [id, commodity_id] of [
    ["a1", "c-eur"],
    ["a2", "c-usd"],
  ] as const) {
    await upsertEntity(db, "b1", "ACCOUNT", {
      id,
      account_class: "ASSET",
      type: "CHECKING",
      name: id,
      path: id,
      code: "",
      description: "",
      iban: "",
      institution: "",
      notes: "",
      commodity_id,
      parent_id: null,
      placeholder: false,
      closed: false,
      revision: 1,
    });
  }
  return { db, store, outbox: new SqliteOutboxStore(db) };
}

function entryOf(draft: ReturnType<typeof createTransactionCommand>, key = "mobile-k1"): Omit<OutboxEntry, "seq" | "state" | "error"> {
  return {
    bookId: "b1",
    ...draft,
    idempotencyKey: key,
    queuedAt: "2026-02-01T00:00:00Z",
  };
}

const createBody = {
  id: "tx-1",
  date: "2026-02-01",
  legs: [
    { account_id: "a1", value: "84.20", quantity: null, memo: "", number: "", action: "", payee_id: null, reconcile_state: "NOT_RECONCILED" as const, reconcile_date: null, tag_ids: [] },
    { account_id: "a2", value: "-84.20", quantity: "92.60", memo: "", number: "", action: "", payee_id: null, reconcile_state: "NOT_RECONCILED" as const, reconcile_date: null, tag_ids: [] },
  ],
  currency_id: "c-eur",
  memo: "weekly shop",
  payee_id: null,
  number: "",
  rounding: "HALF_EVEN" as const,
};

describe("a queued write applies to the mirror at once", () => {
  it("posts exact minor units and balances the residual leg — the airplane-mode entry shows", async () => {
    const { db, outbox } = await fresh();
    const queued = await outbox.enqueue(entryOf(createTransactionCommand("b1", createBody)));
    expect(await applyQueuedEntry(db, queued)).toBe("applied");

    const mirrored = await readTransactionEntity(db, "b1", "tx-1");
    expect(mirrored).not.toBeNull();
    expect(mirrored!.memo).toBe("weekly shop");
    expect(mirrored!.splits.map((s) => ({ value: s.value, quantity: s.quantity }))).toEqual([
      // Exact decimals of the typed strings, never a float.
      {
        value: { commodity_id: "c-eur", minor: 8_420, scale: 100 },
        quantity: { commodity_id: "c-eur", minor: 8_420, scale: 100 },
      },
      {
        value: { commodity_id: "c-eur", minor: -8_420, scale: 100 },
        // A foreign leg's quantity stays in its own commodity.
        quantity: { commodity_id: "c-usd", minor: 9_260, scale: 100 },
      },
    ]);
    // The pending marker: the outbox row keyed by the entity.
    expect((await outbox.pendingFor("tx-1"))!.idempotencyKey).toBe("mobile-k1");
  });

  it("a blank leg becomes the residual, exactly as the server books it", async () => {
    const { db, outbox } = await fresh();
    const body = {
      ...createBody,
      legs: [
        { ...createBody.legs[0]! },
        { ...createBody.legs[1]!, value: null, quantity: null },
      ],
    };
    const queued = await outbox.enqueue(entryOf(createTransactionCommand("b1", body)));
    await applyQueuedEntry(db, queued);
    const mirrored = await readTransactionEntity(db, "b1", "tx-1");
    expect(mirrored!.splits[1]!.value).toEqual({ commodity_id: "c-eur", minor: -8_420, scale: 100 });
  });

  it("a queued edit merges over the row; a queued delete removes it", async () => {
    const { db, outbox } = await fresh();
    const created = await outbox.enqueue(entryOf(createTransactionCommand("b1", createBody)));
    await applyQueuedEntry(db, created);

    const edit = await outbox.enqueue(
      entryOf(updateTransactionCommand("b1", "tx-1", { memo: "the big shop" }), "mobile-k2"),
    );
    expect(await applyQueuedEntry(db, edit)).toBe("applied");
    let mirrored = await readTransactionEntity(db, "b1", "tx-1");
    expect(mirrored!.memo).toBe("the big shop");
    // The legs are untouched by a memo-only edit.
    expect(mirrored!.splits).toHaveLength(2);

    const remove = await outbox.enqueue(
      entryOf(deleteTransactionCommand("b1", "tx-1"), "mobile-k3"),
    );
    expect(await applyQueuedEntry(db, remove)).toBe("applied");
    mirrored = await readTransactionEntity(db, "b1", "tx-1");
    expect(mirrored).toBeNull();
  });

  it("an edit or delete whose transaction is gone is refused too — the rebuild cascade", async () => {
    const { db, outbox } = await fresh();
    const edit = await outbox.enqueue(
      entryOf(updateTransactionCommand("b1", "tx-gone", { memo: "x" })),
    );
    expect(await applyQueuedEntry(db, edit)).toBe("gone");
    const remove = await outbox.enqueue(entryOf(deleteTransactionCommand("b1", "tx-gone"), "mobile-k2"));
    expect(await applyQueuedEntry(db, remove)).toBe("gone");
  });
});

describe("the write coordinator", () => {
  function coordinator(options: {
    outbox: SqliteOutboxStore;
    call: (draft: unknown, key: string) => Promise<unknown>;
  }) {
    const applied: string[] = [];
    const queued: number[] = [];
    const writer = new WriteCoordinator({
      outbox: options.outbox,
      applyQueued: async (entry) => {
        applied.push(entry.idempotencyKey);
        return "applied";
      },
      call: options.call as never,
      pinnedBookId: () => "b1",
      onQueued: () => queued.push(1),
      onSettled: () => undefined,
    });
    return { writer, applied, queued };
  }

  it("sends direct when the server answers — and shows its refusal verbatim", async () => {
    const { outbox } = await fresh();
    const draftCommand = createTransactionCommand("b1", createBody);

    const ok = coordinator({ outbox, call: async () => ({ id: "tx-1" }) });
    const outcome = await ok.writer.write("b1", draftCommand, "mobile-k1");
    expect(outcome).toEqual({ entityId: "tx-1", queued: false });
    expect(await outbox.list()).toEqual([]);

    const refused = coordinator({
      outbox,
      call: async () => {
        throw new ApiError(422, "Unbalanced", "Legs do not sum to zero.", null);
      },
    });
    await expect(refused.writer.write("b1", draftCommand, "mobile-k2")).rejects.toThrow(
      "Legs do not sum to zero.",
    );
    // A judged command is the form's error — it is not queued.
    expect(await outbox.list()).toEqual([]);
  });

  it("queues with the form's key when the server cannot be reached", async () => {
    const { outbox } = await fresh();
    const { writer, applied, queued } = coordinator({
      outbox,
      call: async () => {
        throw new TypeError("Network request failed");
      },
    });
    const outcome = await writer.write("b1", createTransactionCommand("b1", createBody), "mobile-k1");

    expect(outcome).toEqual({ entityId: "tx-1", queued: true });
    expect(applied).toEqual(["mobile-k1"]);
    expect(queued).toHaveLength(1);
    const entries = await outbox.list();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ idempotencyKey: "mobile-k1", state: "pending", entityId: "tx-1" });
  });

  it("older writes still queued: queue behind them, never jump the order", async () => {
    const { outbox } = await fresh();
    await outbox.enqueue(entryOf(createTransactionCommand("b1", createBody)));
    const calls: string[] = [];
    const { writer } = coordinator({
      outbox,
      call: async () => {
        calls.push("direct");
        return {};
      },
    });
    await writer.write(
      "b1",
      deleteTransactionCommand("b1", "tx-2"),
      "mobile-k2",
    );
    // No direct attempt at all: the request goes out with the queue.
    expect(calls).toEqual([]);
    expect((await outbox.list()).map((e) => e.idempotencyKey)).toEqual(["mobile-k1", "mobile-k2"]);
  });

  it("a book that is not kept offline is online-only: an unreachable write fails visibly, never vanishes", async () => {
    const { outbox } = await fresh();
    const writer = new WriteCoordinator({
      outbox,
      applyQueued: async () => "applied",
      call: async () => {
        throw new TypeError("Network request failed");
      },
      pinnedBookId: () => "b1",
      onQueued: () => undefined,
      onSettled: () => undefined,
    });
    await expect(
      writer.write("b2", createTransactionCommand("b2", createBody), "mobile-k1"),
    ).rejects.toThrow("The server could not be reached.");
    expect(await outbox.list()).toEqual([]);
  });
});
