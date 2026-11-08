/**
 * Runs the language-neutral conformance fixtures in `docs/sync-fixtures/`
 * (M4). The same files are meant to drive desktop's pytest suites later —
 * the mirror state model in `src/types.ts` is the shared contract.
 */
import { readFileSync } from "node:fs";

import type { SyncBatch } from "@pymoney/core";

import { applyBatch, type MirrorState } from "../src";
import { MemoryReplicaStore } from "./memoryStore";

interface FixtureCase {
  name: string;
  batches: SyncBatch[];
  expected: Partial<MirrorState>;
}

function load(name: string): FixtureCase[] {
  const url = new URL(`../../../../docs/sync-fixtures/${name}`, import.meta.url);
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

describe("docs/sync-fixtures/applyBatch.json", () => {
  for (const fixture of load("applyBatch.json")) {
    it(fixture.name, async () => {
      const store = new MemoryReplicaStore();
      for (const b of fixture.batches) await applyBatch(store, "b1", b);
      expect(await store.snapshot("b1")).toEqual(expectedState(fixture.expected));
    });
  }
});
