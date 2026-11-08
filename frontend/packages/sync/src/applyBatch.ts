/**
 * Applying one `SyncBatchOut` — everything one command changed — is the unit
 * of atomicity in the replica. Semantics match desktop's
 * `replica.py:apply_batch` exactly (the reference implementation):
 *
 * 1. upserts, in `UPSERT_ORDER` (children after parents: a transaction's
 *    accounts and payees land before it),
 * 2. deletions, in `DELETION_ORDER` (children before parents),
 * 3. book settings (`batch.book`),
 *
 * all inside one store transaction. Re-applying a batch is a no-op: upserts
 * overwrite by id, removals of absent ids do nothing. If both an upsert and a
 * removal of the same id appear in one batch (the server dedupes so this
 * should not happen), the removal wins — it is applied last. Tombstones of
 * kinds outside `DELETION_ORDER` are skipped (BOOK never appears as one).
 */
import type { SyncBatch } from "@pymoney/core";

import { normaliseEntity } from "./normalise";
import { BATCH_FIELD, type EntityKind, type ReplicaStore } from "./types";

export const UPSERT_ORDER: readonly EntityKind[] = [
  "COMMODITY",
  "ACCOUNT",
  "PAYEE",
  "TAG",
  "BUDGET",
  "PRICE",
  "SCHEDULE",
  "TRANSACTION",
];

export const DELETION_ORDER: readonly EntityKind[] = [
  "TRANSACTION",
  "SCHEDULE",
  "PRICE",
  "BUDGET",
  "TAG",
  "PAYEE",
  "ACCOUNT",
  "COMMODITY",
];

export async function applyBatch(store: ReplicaStore, bookId: string, batch: SyncBatch): Promise<void> {
  await store.transaction(async () => {
    for (const kind of UPSERT_ORDER) {
      const entities = batch[BATCH_FIELD[kind] as keyof SyncBatch] as unknown[] | undefined;
      for (const entity of entities ?? []) {
        await store.upsert(bookId, kind, normaliseEntity(kind, entity as never));
      }
    }
    for (const kind of DELETION_ORDER) {
      for (const deletion of batch.deletions ?? []) {
        if (deletion.kind === kind) await store.remove(bookId, kind, deletion.id);
      }
    }
    if (batch.book) {
      await store.upsert(bookId, "BOOK", normaliseEntity("BOOK", batch.book));
    }
  });
}
