/**
 * Opening the real device database — the only module in the offline layer
 * that imports the `expo-sqlite` native module, so `db.ts`/`mirror.ts` stay
 * importable in pure tests (`node:sqlite` there). `pymoney.db` is one file:
 * the mirror and the device `kv` table share this handle.
 */
import * as SQLite from "expo-sqlite";

import { MIRROR_DDL, type SqliteDb } from "./mirror";
import { OUTBOX_DDL } from "./outbox";

export async function openDeviceDb(): Promise<SqliteDb> {
  const db = await SQLite.openDatabaseAsync("pymoney.db");
  await db.execAsync(MIRROR_DDL + OUTBOX_DDL);
  return db;
}
