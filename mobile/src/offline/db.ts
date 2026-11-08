/**
 * The `ReplicaStore` over the SQLite mirror (E5.1). The SQL lives in
 * `mirror.ts`; this file is the contract glue plus `openDeviceDb` for the real
 * device handle (`pymoney.db`, the same database as the `kv` table). Tests
 * construct the store over any `SqliteDb` — a `node:sqlite` adapter runs the
 * real SQL without a native module.
 */
import type { EntityKind, MirrorState, MirrorStateOf, ReplicaStore } from "@pymoney/sync";

import {
  MIRROR_DDL,
  readState,
  readWatermark,
  removeEntity,
  upsertEntity,
  wipeMirror,
  writeWatermark,
  type SqliteDb,
} from "./mirror";

export type { SqliteDb } from "./mirror";

/** Open the device database and grow the mirror schema beside `kv`. */
export async function openDeviceDb(): Promise<SqliteDb> {
  const SQLite = await import("expo-sqlite");
  const db = await SQLite.openDatabaseAsync("pymoney.db");
  await db.execAsync(MIRROR_DDL);
  return db;
}

export class SqliteReplicaStore implements ReplicaStore {
  constructor(private readonly db: SqliteDb) {}

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    let result: T;
    await this.db.withTransactionAsync(async () => {
      result = await fn();
    });
    return result!;
  }

  upsert<K extends EntityKind>(bookId: string, kind: K, entity: MirrorStateOf<K>): Promise<void> {
    return upsertEntity(this.db, bookId, kind, entity);
  }

  remove(bookId: string, kind: EntityKind, id: string): Promise<void> {
    return removeEntity(this.db, bookId, kind, id);
  }

  getWatermark(bookId: string): Promise<number | null> {
    return readWatermark(this.db, bookId);
  }

  setWatermark(bookId: string, revision: number, pulledAt: string): Promise<void> {
    return writeWatermark(this.db, bookId, revision, pulledAt);
  }

  wipe(): Promise<void> {
    return wipeMirror(this.db);
  }

  snapshot(bookId: string): Promise<MirrorState> {
    return readState(this.db, bookId);
  }
}
