/**
 * The SQLite outbox (E5.3) over real SQL via `node:sqlite`: order, replay
 * state, and the promise that nothing queued is dropped silently — a
 * rejection keeps its row (command, key, server message) until the user
 * repairs or discards it.
 */
import type { OutboxEntry } from "@pymoney/sync";

import { OUTBOX_DDL, SqliteOutboxStore } from "../../src/offline/outbox";
import { nodeSqliteDb } from "./nodeSqlite";

function draft(over: Partial<OutboxEntry> = {}): Omit<OutboxEntry, "seq" | "state" | "error"> {
  return {
    bookId: "b1",
    op: "create_transaction",
    method: "POST",
    path: "/books/b1/transactions",
    body: { id: "tx-1", date: "2026-02-01" },
    entityId: "tx-1",
    idempotencyKey: "mobile-k1",
    queuedAt: "2026-02-01T00:00:00Z",
    summary: "Post transaction 2026-02-01",
    ...over,
  };
}

async function freshStore(): Promise<SqliteOutboxStore> {
  const db = nodeSqliteDb();
  await db.execAsync(OUTBOX_DDL);
  return new SqliteOutboxStore(db);
}

describe("SqliteOutboxStore", () => {
  it("queues in order with the form's key and the command's shape", async () => {
    const outbox = await freshStore();
    const first = await outbox.enqueue(draft());
    const second = await outbox.enqueue(
      draft({ op: "delete_transaction", method: "DELETE", path: "/books/b1/transactions/tx-2", body: null, entityId: "tx-2", idempotencyKey: "mobile-k2" }),
    );
    expect(second.seq).toBeGreaterThan(first.seq);

    const entries = await outbox.list();
    expect(entries.map((e) => e.idempotencyKey)).toEqual(["mobile-k1", "mobile-k2"]);
    expect(entries[0]).toMatchObject({
      op: "create_transaction",
      body: { id: "tx-1", date: "2026-02-01" },
      state: "pending",
      error: null,
    });
  });

  it("a sent entry leaves the queue; a refused one is marked, not dropped", async () => {
    const outbox = await freshStore();
    const sent = await outbox.enqueue(draft());
    const refused = await outbox.enqueue(draft({ entityId: "tx-2", idempotencyKey: "mobile-k2" }));

    await outbox.dequeue(sent.seq);
    await outbox.markRejected(refused.seq, "Legs do not sum to zero.");

    expect(await outbox.list()).toEqual([
      expect.objectContaining({
        seq: refused.seq,
        state: "rejected",
        // The server's message, verbatim — nothing paraphrases it.
        error: "Legs do not sum to zero.",
        idempotencyKey: "mobile-k2",
      }),
    ]);
    expect(await outbox.counts()).toEqual({ pending: 0, rejected: 1 });
  });

  it("counts the chrome figures and marks entities still on their way", async () => {
    const outbox = await freshStore();
    const a = await outbox.enqueue(draft());
    await outbox.enqueue(draft({ entityId: "tx-2", idempotencyKey: "mobile-k2" }));
    await outbox.enqueue(draft({ entityId: "tx-2", idempotencyKey: "mobile-k3" }));
    await outbox.markRejected(a.seq, "nope");

    expect(await outbox.counts()).toEqual({ pending: 2, rejected: 1 });
    // The marker is the oldest pending write of that entity.
    expect((await outbox.pendingFor("tx-2"))!.idempotencyKey).toBe("mobile-k2");
    expect(await outbox.pendingFor("tx-1")).toBeNull();
  });

  it("clear() starts the queue over (a pin change)", async () => {
    const outbox = await freshStore();
    await outbox.enqueue(draft());
    await outbox.clear();
    expect(await outbox.list()).toEqual([]);
    expect(await outbox.counts()).toEqual({ pending: 0, rejected: 0 });
  });
});
