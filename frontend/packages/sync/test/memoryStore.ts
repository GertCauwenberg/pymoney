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

type Row = { id: string };

export class MemoryReplicaStore implements ReplicaStore {
  /** `"upsert:KIND:id"` / `"remove:KIND:id"` in call order. */
  readonly opLog: string[] = [];
  private rows = new Map<string, Map<EntityKind, Map<string, Row>>>();
  private marks = new Map<string, { revision: number; pulledAt: string }>();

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

  async upsert<K extends EntityKind>(bookId: string, kind: K, entity: MirrorStateOf<K>): Promise<void> {
    this.opLog.push(`upsert:${kind}:${entity.id}`);
    this.rowsOf(bookId, kind).set(entity.id, structuredClone(entity) as Row);
  }

  async remove(bookId: string, kind: EntityKind, id: string): Promise<void> {
    this.opLog.push(`remove:${kind}:${id}`);
    this.rowsOf(bookId, kind).delete(id);
  }

  async getWatermark(bookId: string): Promise<number | null> {
    return this.marks.get(bookId)?.revision ?? null;
  }

  async setWatermark(bookId: string, revision: number, pulledAt: string): Promise<void> {
    this.marks.set(bookId, { revision, pulledAt });
  }

  async wipe(): Promise<void> {
    this.rows.clear();
    this.marks.clear();
  }

  async bookIds(): Promise<string[]> {
    return [...new Set([...this.rows.keys(), ...this.marks.keys()])].sort();
  }

  async snapshot(bookId: string): Promise<MirrorState> {
    const pick = <K extends EntityKind>(kind: K): MirrorStateOf<K>[] =>
      [...this.rowsOf(bookId, kind).values()]
        .map((row) => structuredClone(row) as MirrorStateOf<K>)
        // Byte-wise, like SQLite's BINARY ORDER BY in the mobile mirror.
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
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
  count(bookId: string, kind: EntityKind): number {
    return this.rowsOf(bookId, kind).size;
  }

  private rowsOf(bookId: string, kind: EntityKind): Map<string, Row> {
    let byKind = this.rows.get(bookId);
    if (!byKind) {
      byKind = new Map(KINDS.map((k) => [k, new Map<string, Row>()] as const));
      this.rows.set(bookId, byKind);
    }
    let byId = byKind.get(kind);
    if (!byId) {
      byId = new Map();
      byKind.set(kind, byId);
    }
    return byId;
  }

  private cloneRows(): Map<string, Map<EntityKind, Map<string, Row>>> {
    const copy = new Map<string, Map<EntityKind, Map<string, Row>>>();
    for (const [bookId, byKind] of this.rows) {
      copy.set(bookId, new Map([...byKind].map(([k, m]) => [k, new Map(m)])));
    }
    return copy;
  }
}
