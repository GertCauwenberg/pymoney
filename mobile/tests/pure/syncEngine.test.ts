/**
 * The sync engine (E5.1→E5.3) over the real mirror SQL: trigger semantics,
 * status, pin-change reset, operation serialisation — and the outbox drain
 * that precedes every pull (replay, rejection rebuild, optimistic re-apply).
 */
import type { SyncBatch, SyncPage } from "@pymoney/core";
import type { OutboxEntry, SendResponse } from "@pymoney/sync";

import { SqliteReplicaStore } from "../../src/offline/db";
import { MIRROR_DDL } from "../../src/offline/mirror";
import { OUTBOX_DDL, SqliteOutboxStore } from "../../src/offline/outbox";
import { SyncEngine } from "../../src/offline/sync";
import { nodeSqliteDb } from "./nodeSqlite";

function batch(revision: number, name: string): SyncBatch {
  return {
    revision,
    command: "set_tag",
    actor: "u1",
    at: "2026-01-01T00:00:00Z",
    changes: [],
    tags: [{ id: `t${revision}`, name, colour: "", notes: "", closed: false, revision }],
  } as SyncBatch;
}

function page(over: Partial<SyncPage> & { batches: SyncBatch[] }): SyncPage {
  return {
    complete: true,
    from_revision: 0,
    to_revision: over.batches.at(-1)?.revision ?? 0,
    head: over.batches.at(-1)?.revision ?? 0,
    ...over,
  } as SyncPage;
}

async function freshEngine() {
  const db = nodeSqliteDb();
  await db.execAsync(MIRROR_DDL + OUTBOX_DDL);
  const store = new SqliteReplicaStore(db);
  const outbox = new SqliteOutboxStore(db);
  const pages: Array<SyncPage | Error> = [];
  const sinceLog: number[] = [];
  // What the replay's transport answers, in call order; an Error is a
  // network failure ("the server could not be reached").
  const replies: Array<SendResponse | Error> = [];
  const sendLog: OutboxEntry[] = [];
  // What the optimistic re-apply sees, and which entries it refuses.
  const applyLog: OutboxEntry[] = [];
  const gone = new Set<string>();
  const engine = new SyncEngine({
    store,
    outbox,
    fetchPage: async (_bookId, since) => {
      sinceLog.push(since);
      const next = pages.shift();
      if (!next) throw new Error("unexpected pull");
      if (next instanceof Error) throw next;
      return next;
    },
    send: async (entry) => {
      sendLog.push(entry);
      const next = replies.shift();
      if (!next) throw new Error(`unexpected send of ${entry.idempotencyKey}`);
      if (next instanceof Error) throw next;
      return next;
    },
    applyQueued: async (entry) => {
      applyLog.push(entry);
      return gone.has(entry.idempotencyKey) ? "gone" : "applied";
    },
  });
  return { db, store, outbox, engine, pages, sinceLog, replies, sendLog, applyLog, gone };
}

function queued(over: Partial<OutboxEntry> & Pick<OutboxEntry, "idempotencyKey">): Omit<OutboxEntry, "seq" | "state" | "error"> {
  return {
    bookId: "b1",
    op: "create_transaction",
    method: "POST",
    path: "/books/b1/transactions",
    body: { id: over.idempotencyKey, date: "2026-02-01" },
    entityId: over.idempotencyKey,
    queuedAt: "2026-02-01T00:00:00Z",
    summary: "Post transaction",
    ...over,
  };
}

describe("SyncEngine", () => {
  it("does nothing without a pin", async () => {
    const { engine, sinceLog } = await freshEngine();
    await engine.syncPinned(null);
    expect(sinceLog).toEqual([]);
    expect(engine.getStatus().phase).toBe("idle");
  });

  it("pulls to head and publishes lastSyncAt", async () => {
    const { engine, pages, sinceLog } = await freshEngine();
    pages.push(page({ batches: [batch(1, "one")], to_revision: 1, complete: false }), page({ batches: [batch(2, "two")], to_revision: 2 }));
    await engine.syncPinned("b1");
    expect(sinceLog).toEqual([0, 1]);
    const status = engine.getStatus();
    expect(status.phase).toBe("idle");
    expect(status.lastError).toBeNull();
    expect(status.lastSyncAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("records failures verbatim and the next trigger retries", async () => {
    const { engine, pages, sinceLog } = await freshEngine();
    pages.push(Object.assign(new Error("session expired"), { status: 401 }));
    await engine.syncPinned("b1");
    expect(engine.getStatus().lastError).toBe("session expired");

    pages.push(page({ batches: [] }));
    await engine.syncPinned("b1");
    expect(engine.getStatus().lastError).toBeNull();
    expect(sinceLog).toEqual([0, 0]);
  });

  it("resets the mirror for a pin change and pulls the new pin from zero", async () => {
    const { engine, store, pages, sinceLog } = await freshEngine();
    pages.push(page({ batches: [batch(1, "old")], to_revision: 9 }));
    await engine.syncPinned("b1");
    expect((await store.snapshot("b1")).tags).toHaveLength(1);

    pages.push(page({ batches: [batch(1, "new")], to_revision: 1 }));
    await engine.resetForPin("b2");
    expect(sinceLog).toEqual([0, 0]);
    expect((await store.snapshot("b1")).tags).toEqual([]);
    expect((await store.snapshot("b2")).tags.map((t) => t.name)).toEqual(["new"]);
    expect(await store.getWatermark("b1")).toBeNull();
  });

  it("resetForPin(null) wipes without pulling", async () => {
    const { engine, store, pages, sinceLog } = await freshEngine();
    pages.push(page({ batches: [batch(1, "old")], to_revision: 9 }));
    await engine.syncPinned("b1");
    await engine.resetForPin(null);
    expect(sinceLog).toEqual([0]);
    expect((await store.snapshot("b1")).tags).toEqual([]);
    expect(engine.getStatus().lastSyncAt).toBeNull();
  });

  it("serialises concurrent triggers instead of interleaving pulls", async () => {
    const { engine, pages, sinceLog } = await freshEngine();
    pages.push(page({ batches: [batch(1, "one")], to_revision: 1 }), page({ batches: [batch(2, "two")], to_revision: 2 }));
    await Promise.all([engine.syncPinned("b1"), engine.syncPinned("b1")]);
    expect(sinceLog).toEqual([0, 1]);
  });

  it("notifies subscribers on every status change", async () => {
    const { engine, pages } = await freshEngine();
    const seen: string[] = [];
    const unsubscribe = engine.subscribe(() => seen.push(engine.getStatus().phase));
    pages.push(page({ batches: [] }));
    await engine.syncPinned("b1");
    unsubscribe();
    expect(seen).toEqual(["syncing", "idle"]);
  });

  it("self-heals a diverged watermark over the real mirror (wipe + re-pull)", async () => {
    const { engine, store, pages, sinceLog } = await freshEngine();
    pages.push(page({ batches: [batch(1, "old")], to_revision: 9 }));
    await engine.syncPinned("b1");

    // The server's head went backwards (restored backup): 422 for since=9,
    // then a fresh history from zero.
    pages.push(
      Object.assign(new Error("since is ahead of head"), { status: 422 }),
      page({ batches: [batch(1, "new")], to_revision: 1 }),
    );
    await engine.syncPinned("b1");
    expect(sinceLog).toEqual([0, 9, 0]);
    expect((await store.snapshot("b1")).tags.map((t) => t.name)).toEqual(["new"]);
    expect(engine.getStatus().lastError).toBeNull();
  });
});

describe("the outbox drain (E5.3)", () => {
  it("replays the queue before the pull, each entry with its own key", async () => {
    const { engine, outbox, pages, sinceLog, replies, sendLog } = await freshEngine();
    await outbox.enqueue(queued({ idempotencyKey: "mobile-k1" }));
    await outbox.enqueue(queued({ idempotencyKey: "mobile-k2" }));
    replies.push({ status: 200 }, { status: 200 });
    pages.push(page({ batches: [] }));

    await engine.syncPinned("b1");

    expect(sendLog.map((e) => e.idempotencyKey)).toEqual(["mobile-k1", "mobile-k2"]);
    expect(await outbox.list()).toEqual([]);
    expect(sinceLog).toEqual([0]);
    expect(engine.getStatus().pending).toBe(0);
    expect(engine.getStatus().lastSyncAt).not.toBeNull();
  });

  it("a rejection marks the entry with the server's message, rebuilds the book, and the rest is re-applied", async () => {
    const { engine, store, outbox, pages, replies, applyLog } = await freshEngine();
    pages.push(page({ batches: [batch(1, "before")], to_revision: 1 }));
    await engine.syncPinned("b1");

    await outbox.enqueue(queued({ idempotencyKey: "mobile-k1" }));
    await outbox.enqueue(queued({ idempotencyKey: "mobile-k2" }));
    // The first command is judged; the second is never reached (5xx).
    replies.push(
      { status: 422, message: "Legs do not sum to zero." },
      { status: 503, message: "The server is down." },
    );
    // The rebuild: the mirror re-pulls from zero after the wipe.
    pages.push(page({ batches: [batch(1, "before")], to_revision: 1 }));

    await engine.syncPinned("b1");

    const entries = await outbox.list();
    expect(entries.map((e) => ({ key: e.idempotencyKey, state: e.state, error: e.error }))).toEqual([
      // Marked, never merged, never dropped: the user repairs or discards.
      { key: "mobile-k1", state: "rejected", error: "Legs do not sum to zero." },
      { key: "mobile-k2", state: "pending", error: null },
    ]);
    // The mirror was rebuilt from the server and the queue painted back on.
    expect((await store.snapshot("b1")).tags.map((t) => t.name)).toEqual(["before"]);
    expect(applyLog.map((e) => e.idempotencyKey)).toEqual(["mobile-k2"]);
    expect(engine.getStatus()).toMatchObject({ pending: 1, rejected: 1 });
  });

  it("a queued write that depended on what was refused is refused too", async () => {
    const { engine, outbox, pages, replies, applyLog, gone } = await freshEngine();
    await outbox.enqueue(queued({ idempotencyKey: "mobile-k1", op: "update_transaction", method: "PATCH", path: "/books/b1/transactions/tx-1" }));
    await outbox.enqueue(queued({ idempotencyKey: "mobile-k2", op: "update_transaction", method: "PATCH", path: "/books/b1/transactions/tx-2" }));
    gone.add("mobile-k2");
    replies.push({ status: 422, message: "The transaction is locked." }, { status: 503, message: "down" });
    pages.push(page({ batches: [] }));

    await engine.syncPinned("b1");

    expect(applyLog.map((e) => e.idempotencyKey)).toEqual(["mobile-k2"]);
    const entries = await outbox.list();
    expect(entries.map((e) => ({ key: e.idempotencyKey, state: e.state, error: e.error }))).toEqual([
      { key: "mobile-k1", state: "rejected", error: "The transaction is locked." },
      // Desktop's rebuild cascade: it depended on what was refused.
      { key: "mobile-k2", state: "rejected", error: "Unknown transaction." },
    ]);
  });

  it("a 401 pauses the replay and the pull: the queue is untouched", async () => {
    const { engine, outbox, pages, sinceLog, replies } = await freshEngine();
    await outbox.enqueue(queued({ idempotencyKey: "mobile-k1" }));
    replies.push({ status: 401, message: "The session has expired." });
    pages.push(page({ batches: [] }));

    await engine.syncPinned("b1");

    expect(await outbox.list()).toHaveLength(1);
    expect((await outbox.counts()).pending).toBe(1);
    // No pull without a session — and the last pull time is not invented.
    expect(sinceLog).toEqual([]);
    expect(engine.getStatus().lastSyncAt).toBeNull();
  });

  it("the queue's optimistic effects are painted back after every pull", async () => {
    const { engine, outbox, pages, replies, applyLog } = await freshEngine();
    await outbox.enqueue(queued({ idempotencyKey: "mobile-k1" }));
    // The replay cannot reach the server; the pull goes through anyway (a
    // flaky connection may answer either).
    replies.push(new Error("network"));
    pages.push(page({ batches: [batch(1, "someone else")], to_revision: 1 }));

    await engine.syncPinned("b1");

    // The pull brought the server's state, which knows nothing of what is
    // queued: the write is painted on top again.
    expect(applyLog.map((e) => e.idempotencyKey)).toEqual(["mobile-k1"]);
    expect((await outbox.counts()).pending).toBe(1);
    expect(engine.getStatus().pending).toBe(1);
  });

  it("a pin change drops the queue with the mirror", async () => {
    const { engine, outbox, pages, replies } = await freshEngine();
    await outbox.enqueue(queued({ idempotencyKey: "mobile-k1" }));
    pages.push(page({ batches: [] }));
    replies.push({ status: 200 });

    await engine.resetForPin("b2");
    // Nothing of the old book's queue reaches the new book.
    expect(await outbox.list()).toEqual([]);
  });
});
