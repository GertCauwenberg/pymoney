/**
 * `@pymoney/sync` — the replica sync layer (M4). The language-neutral
 * protocol spec lives in `docs/sync-protocol.md`; its conformance fixtures in
 * `docs/sync-fixtures/` are the enforcement mechanism and run here (and, when
 * wired, in desktop's pytest).
 */
export { applyBatch, DELETION_ORDER, UPSERT_ORDER } from "./applyBatch";
export { normaliseEntity } from "./normalise";
export {
  createTransactionCommand,
  deleteTransactionCommand,
  patchBudgetCommand,
  updateTransactionCommand,
  type CommandDraft,
  type CommandOp,
  type ObservableOutbox,
  type OutboxEntry,
  type OutboxStore,
  type Rejection,
} from "./outbox";
export {
  optimisticBudgetMonths,
  optimisticEffect,
  optimisticTransactionCreate,
  optimisticTransactionUpdate,
  type OptimisticEffect,
  type OptimisticOutcome,
  type OptimisticRefs,
} from "./optimistic";
export { isDivergence, pullToHead, type FetchPage, type PullOptions, type PullResult } from "./pull";
export {
  replayQueue,
  type ReplayResult,
  type ReplayStop,
  type SendCommand,
  type SendResponse,
} from "./replay";
export {
  BATCH_FIELD,
  type EntityKind,
  type EntityMap,
  type MirrorAccount,
  type MirrorAmount,
  type MirrorBook,
  type MirrorBudget,
  type MirrorCommodity,
  type MirrorPayee,
  type MirrorPrice,
  type MirrorRate,
  type MirrorSchedule,
  type MirrorSplit,
  type MirrorState,
  type MirrorStateOf,
  type MirrorTag,
  type MirrorTransaction,
  type ReplicaStore,
} from "./types";
