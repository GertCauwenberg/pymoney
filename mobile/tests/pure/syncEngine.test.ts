/**
 * The sync engine (E5.1) over the real mirror SQL: trigger semantics, status,
 * pin-change reset, and operation serialisation.
 */
import type { SyncBatch, SyncPage } from "@pymoney/core";

import { SqliteReplicaStore } from "../../src/offline/db";
import { MIRROR_DDL } from "../../src/offline/mirror";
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
  await db.execAsync(MIRROR_DDL);
  const store = new SqliteReplicaStore(db);
  const pages: Array<SyncPage | Error> = [];
  const sinceLog: number[] = [];
  const engine = new SyncEngine({
    store,
    fetchPage: async (_bookId, since) => {
      sinceLog.push(since);
      const next = pages.shift();
      if (!next) throw new Error("unexpected pull");
      if (next instanceof Error) throw next;
      return next;
    },
  });
  return { db, store, engine, pages, sinceLog };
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
