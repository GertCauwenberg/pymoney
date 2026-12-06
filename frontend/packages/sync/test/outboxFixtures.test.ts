/**
 * Runs the language-neutral outbox conformance fixtures in
 * `docs/sync-fixtures/outbox.json` (E5.3, `sync-protocol.md` §6): an outbox
 * plus the HTTP statuses the replay sees must produce the documented queue
 * state. Desktop's pytest is meant to consume the same file.
 */
import { readFileSync } from "node:fs";

import { replayQueue, type OutboxEntry, type SendCommand, type SendResponse } from "../src";

interface FixtureRow {
  op: string;
  method: string;
  path: string;
  body: unknown;
  entity_id: string;
  idempotency_key: string;
}

type FixtureResponse = { status: number; message?: string } | { error: "network" };

interface FixtureCase {
  name: string;
  queue: FixtureRow[];
  responses: FixtureResponse[];
  expected: {
    sent: string[];
    rejected: { idempotency_key: string; status: number; message: string }[];
    pending: string[];
    stopped: { reason: string; status?: number } | null;
  };
}

function load(name: string): FixtureCase[] {
  const url = new URL(`../../../../docs/sync-fixtures/${name}`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as FixtureCase[];
}

function entry(row: FixtureRow, index: number): OutboxEntry {
  return {
    seq: index + 1,
    bookId: "b1",
    op: row.op as OutboxEntry["op"],
    method: row.method as OutboxEntry["method"],
    path: row.path,
    body: row.body,
    entityId: row.entity_id,
    idempotencyKey: row.idempotency_key,
    queuedAt: "2026-02-01T00:00:00Z",
    summary: row.op,
    state: "pending",
    error: null,
  };
}

describe("docs/sync-fixtures/outbox.json", () => {
  for (const fixture of load("outbox.json")) {
    it(fixture.name, async () => {
      const queue = fixture.queue.map(entry);
      const responses = [...fixture.responses];
      const seen: string[] = [];
      const send: SendCommand = async (e) => {
        seen.push(e.idempotencyKey);
        const next = responses.shift();
        if (next === undefined) throw new Error(`unexpected send of ${e.idempotencyKey}`);
        if ("error" in next) throw new Error("the server could not be reached");
        return { status: next.status, message: next.message ?? "" } satisfies SendResponse;
      };

      const result = await replayQueue(queue, send);

      expect(result.sent.map((e) => e.idempotencyKey)).toEqual(fixture.expected.sent);
      expect(
        result.rejected.map((r) => ({
          idempotency_key: r.entry.idempotencyKey,
          status: r.status,
          message: r.message,
        })),
      ).toEqual(fixture.expected.rejected);
      expect(result.stopped).toEqual(fixture.expected.stopped);
      // The queue state: everything the replay did not reach or judge is
      // still pending, in order.
      const settled = new Set([...fixture.expected.sent, ...fixture.expected.rejected.map((r) => r.idempotency_key)]);
      expect(queue.filter((e) => !settled.has(e.idempotencyKey)).map((e) => e.idempotencyKey)).toEqual(
        fixture.expected.pending,
      );
      // Every request carried the entry's own key, in queue order.
      expect(seen).toEqual(queue.slice(0, seen.length).map((e) => e.idempotencyKey));
    });
  }
});
