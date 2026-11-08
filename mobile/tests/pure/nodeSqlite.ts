/**
 * `SqliteDb` over Node's built-in `node:sqlite` (test-only): the mirror tests
 * run the real DDL and SQL on any host without the expo-sqlite native module.
 */
import { DatabaseSync } from "node:sqlite";

import type { SqliteDb } from "../../src/offline/mirror";

type SqlValue = null | number | bigint | string | Uint8Array;

function bind(value: unknown): SqlValue {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number" || typeof value === "bigint") return value;
  if (typeof value === "string") return value;
  if (value instanceof Uint8Array) return value;
  throw new Error(`cannot bind ${typeof value} to SQLite`);
}

export function nodeSqliteDb(path = ":memory:"): SqliteDb {
  const db = new DatabaseSync(path);
  return {
    async execAsync(source: string): Promise<void> {
      db.exec(source);
    },
    async runAsync(source: string, ...params: unknown[]): Promise<void> {
      db.prepare(source).run(...params.map(bind));
    },
    async getAllAsync<T>(source: string, ...params: unknown[]): Promise<T[]> {
      return db.prepare(source).all(...params.map(bind)) as T[];
    },
    async getFirstAsync<T>(source: string, ...params: unknown[]): Promise<T | null> {
      return (db.prepare(source).get(...params.map(bind)) ?? null) as T | null;
    },
    async withTransactionAsync(task: () => Promise<void>): Promise<void> {
      db.exec("BEGIN");
      try {
        await task();
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
