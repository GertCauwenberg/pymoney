/**
 * In-memory stand-in for the `expo-sqlite` native module (E1.2): jest must
 * never load the real thing. The `kv` table stays a plain object (`mockKv`)
 * that tests seed directly and reset in `beforeEach`:
 *
 *   jest.mock("expo-sqlite", () => require("./expoSqliteMock"));
 *
 * Everything else — the mirror and the outbox (E5) — runs **real SQL** over
 * Node's `node:sqlite`, so component tests exercise the same statements the
 * device does and the queued-write and sync flows behave like the real app.
 */
import { nodeSqliteDb } from "../pure/nodeSqlite";

export const mockKv: Record<string, string> = {};

export async function openDatabaseAsync(_name: string) {
  const delegate = nodeSqliteDb();
  return {
    async execAsync(source: string): Promise<void> {
      await delegate.execAsync(source);
    },

    async runAsync(source: string, ...params: unknown[]): Promise<void> {
      if (source.includes("INSERT INTO kv")) {
        mockKv[String(params[0])] = String(params[1]);
        return;
      }
      if (source.includes("DELETE FROM kv")) {
        delete mockKv[String(params[0])];
        return;
      }
      await delegate.runAsync(source, ...params);
    },

    async getAllAsync<T>(source: string, ...params: unknown[]): Promise<T[]> {
      return delegate.getAllAsync<T>(source, ...params);
    },

    async getFirstAsync<T>(source: string, ...params: unknown[]): Promise<T | null> {
      if (source.includes("SELECT value FROM kv")) {
        const key = String(params[0]);
        return (key in mockKv ? { value: mockKv[key] } : null) as T | null;
      }
      return delegate.getFirstAsync<T>(source, ...params);
    },

    async withTransactionAsync(task: () => Promise<void>): Promise<void> {
      await delegate.withTransactionAsync(task);
    },
  };
}
