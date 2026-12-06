/**
 * The SQLite outbox (E5.3): queued writes survive the app, in order, with
 * their replay state. The table lives beside the mirror in one database but
 * is not part of it: the rejection rebuild empties the mirror and keeps the
 * queue (the remaining entries are re-applied on top of the re-pull), while a
 * pin change starts over completely and drops both.
 *
 * A rejected entry keeps its row — command, `idempotency_key` and the
 * server's message verbatim — until the user repairs or discards it. Nothing
 * queued is ever dropped silently.
 */
import type { ObservableOutbox, OutboxEntry } from "@pymoney/sync";

import type { SqliteDb } from "./mirror";

export const OUTBOX_DDL = `
CREATE TABLE IF NOT EXISTS outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  book_id TEXT NOT NULL,
  op TEXT NOT NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  body_json TEXT,
  entity_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  state TEXT NOT NULL,
  error TEXT,
  queued_at TEXT NOT NULL,
  summary TEXT NOT NULL
);
`;

type Row = Record<string, unknown>;

function rowToEntry(row: Row): OutboxEntry {
  return {
    seq: Number(row.seq),
    bookId: String(row.book_id),
    op: String(row.op) as OutboxEntry["op"],
    method: String(row.method) as OutboxEntry["method"],
    path: String(row.path),
    body: row.body_json == null ? null : (JSON.parse(String(row.body_json)) as unknown),
    entityId: String(row.entity_id),
    idempotencyKey: String(row.idempotency_key),
    queuedAt: String(row.queued_at),
    summary: String(row.summary),
    state: String(row.state) as OutboxEntry["state"],
    error: row.error == null ? null : String(row.error),
  };
}

export class SqliteOutboxStore implements ObservableOutbox {
  private version = 0;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly db: SqliteDb) {}

  /** Every mutation bumps the version — the chrome re-reads through it. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getVersion = (): number => this.version;

  private bump(): void {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  async enqueue(entry: Omit<OutboxEntry, "seq" | "state" | "error">): Promise<OutboxEntry> {
    await this.db.runAsync(
      `INSERT INTO outbox
         (book_id, op, method, path, body_json, entity_id, idempotency_key, state, error, queued_at, summary)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?)`,
      entry.bookId, entry.op, entry.method, entry.path,
      entry.body === null ? null : JSON.stringify(entry.body),
      entry.entityId, entry.idempotencyKey, entry.queuedAt, entry.summary,
    );
    const row = await this.db.getFirstAsync<Row>("SELECT last_insert_rowid() AS seq");
    this.bump();
    return { ...entry, seq: Number(row?.seq ?? 0), state: "pending", error: null };
  }

  async list(): Promise<OutboxEntry[]> {
    const rows = await this.db.getAllAsync<Row>("SELECT * FROM outbox ORDER BY seq");
    return rows.map(rowToEntry);
  }

  async dequeue(seq: number): Promise<void> {
    await this.db.runAsync("DELETE FROM outbox WHERE seq = ?", seq);
    this.bump();
  }

  async markRejected(seq: number, message: string): Promise<void> {
    await this.db.runAsync("UPDATE outbox SET state = 'rejected', error = ? WHERE seq = ?", message, seq);
    this.bump();
  }

  async counts(): Promise<{ pending: number; rejected: number }> {
    const row = await this.db.getFirstAsync<Row>(
      `SELECT
         SUM(CASE WHEN state = 'pending' THEN 1 ELSE 0 END) AS pending,
         SUM(CASE WHEN state = 'rejected' THEN 1 ELSE 0 END) AS rejected
       FROM outbox`,
    );
    return { pending: Number(row?.pending ?? 0), rejected: Number(row?.rejected ?? 0) };
  }

  async pendingFor(entityId: string): Promise<OutboxEntry | null> {
    const row = await this.db.getFirstAsync<Row>(
      "SELECT * FROM outbox WHERE entity_id = ? AND state = 'pending' ORDER BY seq LIMIT 1",
      entityId,
    );
    return row ? rowToEntry(row) : null;
  }

  async clear(): Promise<void> {
    await this.db.runAsync("DELETE FROM outbox");
    this.bump();
  }
}
