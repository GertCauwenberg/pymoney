/**
 * The pull loop: bring the mirror to the server's head over
 * `GET /books/{id}/changes`. One page of revision batches at a time; each
 * batch applies atomically; the watermark advances to `page.to_revision` only
 * after every batch of the page landed (a crash mid-page replays the page
 * idempotently). Loop until `page.complete`.
 *
 * Divergence (the server answers 422 to a `since > 0` pull: a restored backup
 * or the wrong book) is healed the way desktop's rebuild works: wipe the
 * mirror and re-pull from 0, once. A second divergence is an error.
 */
import type { SyncPage } from "@pymoney/core";

import { applyBatch } from "./applyBatch";
import type { ReplicaStore } from "./types";

/** One `GET /books/{id}/changes` call. Throws on transport/HTTP failure. */
export type FetchPage = (bookId: string, since: number) => Promise<SyncPage>;

export interface PullOptions {
  store: ReplicaStore;
  fetchPage: FetchPage;
  bookId: string;
  /** Clock for `sync_state.pulled_at`; injectable for tests. */
  now?: () => Date;
}

export interface PullResult {
  /** The watermark the mirror holds when the pull returned. */
  watermark: number;
  /** Pages applied, 0 when already at head. */
  pages: number;
}

/** The server's "your watermark is ahead of my head" signal. */
export function isDivergence(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { status?: unknown }).status === 422
  );
}

export async function pullToHead(options: PullOptions): Promise<PullResult> {
  const { store, fetchPage, bookId, now = () => new Date() } = options;
  // The mirror holds at most one book: state for any other book is the
  // debris of an interrupted pin change and must go before this pull.
  const held = await store.bookIds();
  if (held.some((id) => id !== bookId)) await store.wipe();
  let since = (await store.getWatermark(bookId)) ?? 0;
  let pages = 0;
  let wiped = false;
  for (;;) {
    let page: SyncPage;
    try {
      page = await fetchPage(bookId, since);
    } catch (error) {
      if (isDivergence(error) && since > 0 && !wiped) {
        await store.wipe();
        since = 0;
        wiped = true;
        continue;
      }
      throw error;
    }
    for (const batch of page.batches) await applyBatch(store, bookId, batch);
    pages += 1;
    since = Math.max(page.to_revision, since);
    await store.setWatermark(bookId, since, now().toISOString());
    if (page.complete || page.batches.length === 0) return { watermark: since, pages };
  }
}
