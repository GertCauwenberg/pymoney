/**
 * In-memory `ReplicaStore` for the sync suite and the conformance fixtures:
 * same contract as the mobile SQLite mirror, no SQL. Records an `opLog` so
 * tests can pin the apply order, and rolls back on a failing transaction.
 */
import type {
  EntityKind,
  MirrorState,
  MirrorStateOf,
  ReplicaStore,
} from "../src";
import { BATCH_FIELD } from "../src";

const KINDS: EntityKind[] = [
  "BOOK",
  "COMMODITY",
  "ACCOUNT",
  "PAYEE",
  "TAG",
  "BUDGET",
  "PRICE",
  "SCHEDULE",
  "TRANSACTION",
];

export class MemoryReplicaStore implements ReplicaStore {
  /** `"upsert:KIND:id"` / `"remove:KIND:id"` in call order. */
  readonly opLog: string[] = [];
  private rows = new Map<EntityKind, Map<string, { id: string }>>();
  private marks = new Map<string, { revision: number; pulledAt: string }>();

  constructor() {
    for (const kind of KINDS) this.rows.set(kind, new Map());
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    const rows = this.cloneRows();
    const marks = new Map(this.marks);
    const logLength = this.opLog.length;
    try {
      return await fn();
    } catch (error) {
      this.rows = rows;
      this.marks = marks;
      this.opLog.length = logLength;
      throw error;
    }
  }

  async upsert<K extends EntityKind>(kind: K, entity: MirrorStateOf<K>): Promise<void> {
    this.opLog.push(`upsert:${kind}:${entity.id}`);
    this.rowsOf(kind).set(entity.id, structuredClone(entity) as { id: string });
  }

  async remove(kind: EntityKind, id: string): Promise<void> {
    this.opLog.push(`remove:${kind}:${id}`);
    this.rowsOf(kind).delete(id);
  }

  async getWatermark(bookId: string): Promise<number | null> {
    return this.marks.get(bookId)?.revision ?? null;
  }

  async setWatermark(bookId: string, revision: number, pulledAt: string): Promise<void> {
    this.marks.set(bookId, { revision, pulledAt });
  }

  async wipe(): Promise<void> {
    for (const kind of KINDS) this.rows.set(kind, new Map());
    this.marks.clear();
  }

  async snapshot(): Promise<MirrorState> {
    const pick = <K extends EntityKind>(kind: K): MirrorStateOf<K>[] =>
      [...this.rowsOf(kind).values()]
        .map((row) => structuredClone(row) as MirrorStateOf<K>)
        .sort((a, b) => a.id.localeCompare(b.id));
    return {
      book: pick("BOOK")[0] ?? null,
      commodities: pick("COMMODITY"),
      accounts: pick("ACCOUNT"),
      payees: pick("PAYEE"),
      tags: pick("TAG"),
      budgets: pick("BUDGET"),
      prices: pick("PRICE"),
      schedules: pick("SCHEDULE"),
      transactions: pick("TRANSACTION"),
    };
  }

  /** Current row count for one collection; handy in assertions. */
  count(kind: EntityKind): number {
    return this.rowsOf(kind).size;
  }

  private rowsOf(kind: EntityKind): Map<string, { id: string }> {
    return this.rows.get(kind)!;
  }

  private cloneRows(): Map<EntityKind, Map<string, { id: string }>> {
    const copy = new Map<EntityKind, Map<string, { id: string }>>();
    for (const [kind, map] of this.rows) copy.set(kind, new Map(map));
    return copy;
  }
}

export { BATCH_FIELD };
