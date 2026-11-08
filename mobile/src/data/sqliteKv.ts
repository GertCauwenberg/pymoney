/**
 * The real device store (E1.2): one small `kv` table in `pymoney.db`, the same
 * database the offline mirror (E5.1) grew. Kept behind `KvStore` and fed the
 * shared `SqliteDb` handle (see `openDeviceDb`) so jest never loads the
 * native module and the mirror and kv never fight over one file.
 */
import type { SqliteDb } from "../offline/mirror";

import type { KvStore } from "./kv";

export class SqliteKvStore implements KvStore {
  private constructor(private readonly db: SqliteDb) {}

  /** Wrap the shared device handle; creates the `kv` table beside the mirror. */
  static async from(db: SqliteDb): Promise<SqliteKvStore> {
    await db.execAsync(
      "CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)",
    );
    return new SqliteKvStore(db);
  }

  async get(key: string): Promise<string | null> {
    const row = await this.db.getFirstAsync<{ value: string }>(
      "SELECT value FROM kv WHERE key = ?",
      key,
    );
    return row?.value ?? null;
  }

  async set(key: string, value: string): Promise<void> {
    await this.db.runAsync(
      "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      value,
    );
  }

  async delete(key: string): Promise<void> {
    await this.db.runAsync("DELETE FROM kv WHERE key = ?", key);
  }
}
