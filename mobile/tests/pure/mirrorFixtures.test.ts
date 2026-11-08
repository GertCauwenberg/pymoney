/**
 * The SQLite mirror against the M4 conformance fixtures — the same
 * `docs/sync-fixtures/applyBatch.json` `@pymoney/sync` runs, over the real
 * SQL via `node:sqlite`. If the mirror's columns cannot round-trip the
 * canonical state, this fails here.
 */
import { readFileSync } from "node:fs";

import type { SyncBatch } from "@pymoney/core";
import { applyBatch, type MirrorState } from "@pymoney/sync";

import { SqliteReplicaStore } from "../../src/offline/db";
import { MIRROR_DDL } from "../../src/offline/mirror";
import { nodeSqliteDb } from "./nodeSqlite";

interface FixtureCase {
  name: string;
  batches: SyncBatch[];
  expected: Partial<MirrorState>;
}

function loadFixtures(): FixtureCase[] {
  const url = new URL("../../../docs/sync-fixtures/applyBatch.json", import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as FixtureCase[];
}

function expectedState(partial: Partial<MirrorState>): MirrorState {
  return {
    book: partial.book ?? null,
    commodities: partial.commodities ?? [],
    accounts: partial.accounts ?? [],
    payees: partial.payees ?? [],
    tags: partial.tags ?? [],
    budgets: partial.budgets ?? [],
    prices: partial.prices ?? [],
    schedules: partial.schedules ?? [],
    transactions: partial.transactions ?? [],
  };
}

async function freshStore(): Promise<SqliteReplicaStore> {
  const db = nodeSqliteDb();
  await db.execAsync(MIRROR_DDL);
  return new SqliteReplicaStore(db);
}

describe("docs/sync-fixtures/applyBatch.json over the SQLite mirror", () => {
  for (const fixture of loadFixtures()) {
    it(fixture.name, async () => {
      const store = await freshStore();
      for (const b of fixture.batches) await applyBatch(store, "b1", b);
      expect(await store.snapshot("b1")).toEqual(expectedState(fixture.expected));
    });
  }
});
