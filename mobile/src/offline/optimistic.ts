/**
 * The mirror side of a queued write (E5.3): the optimistic effect, applied
 * when the write queues and **re-applied after every pull** — the pull brings
 * the server's state, which knows nothing of what has not reached it yet, so
 * the queue is painted on top again, in order. An entry whose target is gone
 * answers `"gone"`: it depended on what the server refused, so it is refused
 * too — desktop's rebuild cascade.
 */
import { uuidv7 } from "@pymoney/core";
import { optimisticEffect, type OutboxEntry } from "@pymoney/sync";

import {
  readBudgetByAccount,
  readOptimisticRefs,
  readTransactionEntity,
  removeEntity,
  upsertEntity,
  type SqliteDb,
} from "./mirror";

export async function applyQueuedEntry(
  db: SqliteDb,
  entry: OutboxEntry,
  options: { now?: string; mintSplitId?: () => string } = {},
): Promise<"applied" | "gone"> {
  const refs = await readOptimisticRefs(db, entry.bookId);
  const base =
    entry.op === "patch_budget"
      ? { transaction: null, budget: await readBudgetByAccount(db, entry.bookId, entry.entityId) }
      : {
          transaction: await readTransactionEntity(db, entry.bookId, entry.entityId),
          budget: null,
        };
  const outcome = optimisticEffect(entry, base, refs, options.mintSplitId ?? uuidv7, options.now ?? new Date().toISOString());
  if (outcome.kind === "gone") return "gone";
  const effect = outcome.effect;
  if (effect === null) return "applied";
  if (effect.action === "remove") await removeEntity(db, entry.bookId, effect.entityKind, effect.id);
  else await upsertEntity(db, entry.bookId, effect.entityKind, effect.entity);
  return "applied";
}
