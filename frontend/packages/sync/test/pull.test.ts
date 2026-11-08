import type { SyncPage } from "@pymoney/core";

import { isDivergence, pullToHead, type FetchPage } from "../src";
import { batch, payee } from "./entities";
import { MemoryReplicaStore } from "./memoryStore";

function page(over: Partial<SyncPage> & { batches: SyncPage["batches"] }): SyncPage {
  return {
    complete: true,
    from_revision: 0,
    to_revision: over.batches.at(-1)?.revision ?? 0,
    head: over.batches.at(-1)?.revision ?? 0,
    ...over,
  } as SyncPage;
}

function script(pages: Array<SyncPage | Error>): { fetchPage: FetchPage; calls: number[] } {
  const calls: number[] = [];
  const fetchPage: FetchPage = async (_bookId, since) => {
    calls.push(since);
    const next = pages.shift();
    if (!next) throw new Error("unexpected pull");
    if (next instanceof Error) throw next;
    return next;
  };
  return { fetchPage, calls };
}

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

describe("pullToHead", () => {
  it("applies pages until complete and lands the watermark at to_revision", async () => {
    const store = new MemoryReplicaStore();
    const { fetchPage, calls } = script([
      page({
        batches: [batch(1, { payees: [payee("p1", { name: "One" })] })],
        to_revision: 3,
        complete: false,
      }),
      page({
        batches: [batch(4, { payees: [payee("p2", { name: "Two" })] })],
        from_revision: 3,
        to_revision: 4,
      }),
    ]);
    const result = await pullToHead({ store, fetchPage, bookId: "b1" });
    expect(calls).toEqual([0, 3]);
    expect(result.watermark).toBe(4);
    expect(await store.getWatermark("b1")).toBe(4);
    const state = await store.snapshot("b1");
    expect(state.payees.map((p) => p.name)).toEqual(["One", "Two"]);
  });

  it("starts the next pull from the stored watermark", async () => {
    const store = new MemoryReplicaStore();
    const first = script([page({ batches: [batch(1)], to_revision: 5 })]);
    await pullToHead({ store, fetchPage: first.fetchPage, bookId: "b1" });
    const second = script([page({ batches: [], from_revision: 5, to_revision: 5 })]);
    await pullToHead({ store, fetchPage: second.fetchPage, bookId: "b1" });
    expect(second.calls).toEqual([5]);
  });

  it("is already done at head, with one empty page", async () => {
    const store = new MemoryReplicaStore();
    const { fetchPage, calls } = script([page({ batches: [], from_revision: 7, to_revision: 7 })]);
    const result = await pullToHead({ store, fetchPage, bookId: "b1" });
    expect(calls).toEqual([0]);
    expect(result.watermark).toBe(7);
  });

  it("stops on an empty incomplete page instead of looping", async () => {
    const store = new MemoryReplicaStore();
    const { fetchPage, calls } = script([
      page({ batches: [], from_revision: 2, to_revision: 2, complete: false }),
    ]);
    await pullToHead({ store, fetchPage, bookId: "b1" });
    expect(calls).toEqual([0]);
  });

  it("keeps applied batches and the page watermark when a later page fails", async () => {
    const store = new MemoryReplicaStore();
    const { fetchPage } = script([
      page({ batches: [batch(1, { payees: [payee("p1")] })], to_revision: 1, complete: false }),
      httpError(503, "upstream down"),
    ]);
    await expect(pullToHead({ store, fetchPage, bookId: "b1" })).rejects.toThrow("upstream down");
    expect(await store.getWatermark("b1")).toBe(1);
    expect(store.count("b1", "PAYEE")).toBe(1);
  });

  it("does not advance the watermark when a batch mid-page fails", async () => {
    class FailingStore extends MemoryReplicaStore {
      override async upsert(bookId: string, kind: never, entity: never): Promise<void> {
        if ((entity as { id: string }).id === "p2") throw new Error("corrupt batch");
        return super.upsert(bookId, kind, entity);
      }
    }
    const store = new FailingStore();
    await store.setWatermark("b1", 3, "2026-01-01T00:00:00Z");
    const { fetchPage } = script([
      page({
        batches: [batch(4, { payees: [payee("p1")] }), batch(5, { payees: [payee("p2")] })],
        to_revision: 5,
        complete: false,
      }),
    ]);
    await expect(pullToHead({ store, fetchPage, bookId: "b1" })).rejects.toThrow("corrupt batch");
    // The page did not land whole: the watermark stays put and the page
    // replays idempotently on the next pull.
    expect(await store.getWatermark("b1")).toBe(3);
    expect(store.count("b1", "PAYEE")).toBe(1);
  });

  it("wipes foreign-book debris before pulling", async () => {
    const store = new MemoryReplicaStore();
    await store.upsert("other", "PAYEE", payee("p-old"));
    await store.setWatermark("other", 9, "2026-01-01T00:00:00Z");
    const { fetchPage, calls } = script([page({ batches: [batch(1, { payees: [payee("p-new")] })], to_revision: 1 })]);
    await pullToHead({ store, fetchPage, bookId: "b1" });
    expect(calls).toEqual([0]);
    const state = await store.snapshot("b1");
    expect(state.payees.map((p) => p.id)).toEqual(["p-new"]);
    expect(await store.getWatermark("other")).toBeNull();
  });

  it("wipes and re-pulls from zero when the watermark is ahead of the server", async () => {
    const store = new MemoryReplicaStore();
    await pullToHead({
      store,
      bookId: "b1",
      fetchPage: async () => page({ batches: [batch(1, { payees: [payee("p-old")] })], to_revision: 9 }),
    });
    expect(await store.getWatermark("b1")).toBe(9);

    const { fetchPage, calls } = script([
      httpError(422, "since is ahead of head"),
      page({ batches: [batch(2, { payees: [payee("p-new")] })], to_revision: 2 }),
    ]);
    const result = await pullToHead({ store, fetchPage, bookId: "b1" });
    expect(calls).toEqual([9, 0]);
    expect(result.watermark).toBe(2);
    const state = await store.snapshot("b1");
    expect(state.payees.map((p) => p.id)).toEqual(["p-new"]);
  });

  it("does not loop forever when even the re-pull diverges", async () => {
    const store = new MemoryReplicaStore();
    await store.setWatermark("b1", 9, "2026-01-01T00:00:00Z");
    const { fetchPage, calls } = script([
      httpError(422, "since is ahead of head"),
      httpError(422, "still ahead"),
    ]);
    await expect(pullToHead({ store, fetchPage, bookId: "b1" })).rejects.toThrow("still ahead");
    expect(calls).toEqual([9, 0]);
  });

  it("propagates other HTTP failures untouched", async () => {
    const store = new MemoryReplicaStore();
    const { fetchPage } = script([httpError(401, "session expired")]);
    await expect(pullToHead({ store, fetchPage, bookId: "b1" })).rejects.toThrow("session expired");
  });

  it("stamps pulled_at with the injected clock", async () => {
    const store = new MemoryReplicaStore();
    const stamps: string[] = [];
    store.setWatermark = async (bookId, revision, pulledAt) => {
      stamps.push(pulledAt);
      return MemoryReplicaStore.prototype.setWatermark.call(store, bookId, revision, pulledAt);
    };
    await pullToHead({
      store,
      bookId: "b1",
      now: () => new Date("2026-03-01T12:00:00Z"),
      fetchPage: async () => page({ batches: [batch(1)], to_revision: 1 }),
    });
    expect(stamps).toEqual(["2026-03-01T12:00:00.000Z"]);
  });
});

describe("isDivergence", () => {
  it("matches only a 422-shaped error", () => {
    expect(isDivergence(httpError(422, "x"))).toBe(true);
    expect(isDivergence(httpError(404, "x"))).toBe(false);
    expect(isDivergence(new Error("x"))).toBe(false);
    expect(isDivergence(null)).toBe(false);
    expect(isDivergence({ status: "422" })).toBe(false);
  });
});
