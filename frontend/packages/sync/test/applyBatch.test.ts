import { applyBatch, DELETION_ORDER, UPSERT_ORDER } from "../src";
import { account, batch, book, budget, commodity, payee, price, schedule, tag, transaction } from "./entities";
import { MemoryReplicaStore } from "./memoryStore";

describe("applyBatch", () => {
  it("upserts every kind, children after parents", async () => {
    const store = new MemoryReplicaStore();
    await applyBatch(
      store,
      "b1",
      batch(1, {
        book: book(),
        commodities: [commodity()],
        accounts: [account()],
        payees: [payee()],
        tags: [tag()],
        budgets: [budget()],
        prices: [price()],
        schedules: [schedule()],
        transactions: [transaction()],
      }),
    );
    const order = store.opLog.map((op) => op.split(":")[1]);
    expect(order).toEqual([...UPSERT_ORDER, "BOOK"]);
  });

  it("is idempotent: re-applying a batch changes nothing", async () => {
    const store = new MemoryReplicaStore();
    const b = batch(1, { payees: [payee("p1", { name: "Grocery" })], transactions: [transaction()] });
    await applyBatch(store, "b1", b);
    const once = await store.snapshot("b1");
    await applyBatch(store, "b1", b);
    await applyBatch(store, "b1", b);
    expect(await store.snapshot("b1")).toEqual(once);
  });

  it("deletes after upserts, children before parents", async () => {
    const store = new MemoryReplicaStore();
    await applyBatch(store, "b1", batch(1, { commodities: [commodity("c-eur")], transactions: [transaction("tx1")] }));
    store.opLog.length = 0;
    await applyBatch(
      store,
      "b1",
      batch(2, {
        deletions: [
          { kind: "COMMODITY", id: "c-eur" },
          { kind: "TRANSACTION", id: "tx1" },
        ],
      }),
    );
    const order = store.opLog.map((op) => op.split(":")[1]);
    expect(order).toEqual(["TRANSACTION", "COMMODITY"]);
    expect(store.opLog.every((op) => op.startsWith("remove:"))).toBe(true);
  });

  it("lets a deletion win over an upsert of the same id in one batch", async () => {
    const store = new MemoryReplicaStore();
    await applyBatch(store, "b1", batch(1, { payees: [payee("p1")], deletions: [{ kind: "PAYEE", id: "p1" }] }));
    expect(store.count("b1", "PAYEE")).toBe(0);
  });

  it("applies book settings after deletions", async () => {
    const store = new MemoryReplicaStore();
    await applyBatch(
      store,
      "b1",
      batch(1, {
        book: book("b1", { name: "Renamed" }),
        tags: [tag("t1")],
        deletions: [{ kind: "TAG", id: "t1" }],
      }),
    );
    expect(store.opLog).toEqual(["upsert:TAG:t1", "remove:TAG:t1", "upsert:BOOK:b1"]);
    const state = await store.snapshot("b1");
    expect(state.book?.name).toBe("Renamed");
  });

  it("rolls the whole batch back when a write fails", async () => {
    class FailingStore extends MemoryReplicaStore {
      override async upsert(bookId: string, kind: never, entity: never): Promise<void> {
        if (kind === "PAYEE" && (entity as { id: string }).id === "p9") throw new Error("disk full");
        return super.upsert(bookId, kind, entity);
      }
    }
    const failing = new FailingStore();
    await applyBatch(failing, "b1", batch(1, { payees: [payee("p1", { name: "Before" })] }));
    await expect(
      applyBatch(failing, "b1", batch(2, { payees: [payee("p9"), payee("p1", { name: "After" })] })),
    ).rejects.toThrow("disk full");
    const state = await failing.snapshot("b1");
    expect(state.payees).toHaveLength(1);
    expect(state.payees[0]?.name).toBe("Before");
  });

  it("keeps the newest write of a kind across batches", async () => {
    const store = new MemoryReplicaStore();
    await applyBatch(store, "b1", batch(1, { payees: [payee("p1", { name: "Old" })] }));
    await applyBatch(store, "b1", batch(2, { payees: [payee("p1", { name: "New" })] }));
    const state = await store.snapshot("b1");
    expect(state.payees).toHaveLength(1);
    expect(state.payees[0]?.name).toBe("New");
    expect(state.payees[0]?.revision).toBe(1);
  });

  it("skips tombstones of kinds it does not model", async () => {
    const store = new MemoryReplicaStore();
    await applyBatch(
      store,
      "b1",
      batch(1, {
        book: book("b1"),
        payees: [payee("p1")],
        deletions: [{ kind: "BOOK", id: "b1" }],
      }),
    );
    expect(store.count("b1", "PAYEE")).toBe(1);
    expect((await store.snapshot("b1")).book).not.toBeNull();
  });

  it("applies an empty batch as a no-op transaction", async () => {
    const store = new MemoryReplicaStore();
    await applyBatch(store, "b1", batch(1));
    expect(store.opLog).toEqual([]);
  });

  it("DELETION_ORDER is the reverse of UPSERT_ORDER plus BOOK", () => {
    expect(DELETION_ORDER).toEqual(
      [...UPSERT_ORDER].reverse(),
    );
  });
});
