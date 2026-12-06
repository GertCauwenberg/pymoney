/**
 * The sync engine (E5.1→E5.3): drains the outbox and pulls the pinned book's
 * mirror to head, and publishes sync status. Trigger wiring (foreground,
 * netinfo, pin change, manual) lives in `src/sync/SyncProvider.tsx`; this file
 * is RN-free.
 *
 * One run, matching desktop's `sync()`: replay the queue in order (a status
 * that judges a command marks it rejected and the book is rebuilt around the
 * refusal — wipe, re-pull, never merge), then pull to head, then paint the
 * queue's optimistic effects back on top — the pull does not know what has
 * not reached the server yet. A pin change starts the mirror and the queue
 * over. Nothing here throws to a trigger: failures land in `lastError` and
 * the next trigger retries — a sync that could not run is not a crash.
 */
import {
  pullToHead,
  replayQueue,
  type FetchPage,
  type OutboxEntry,
  type OutboxStore,
  type ReplicaStore,
  type ReplayResult,
  type SendCommand,
} from "@pymoney/sync";

export interface SyncEngineStatus {
  phase: "idle" | "syncing";
  /** ISO-8601 of the last successful pull, including a no-op one. */
  lastSyncAt: string | null;
  /** Verbatim message of the last failure ("errors are the server's"). */
  lastError: string | null;
  /** Writes waiting to replay (E5.3). */
  pending: number;
  /** Rejected writes awaiting repair or discard (E5.3). */
  rejected: number;
}

export interface SyncEngineDeps {
  store: ReplicaStore;
  fetchPage: FetchPage;
  outbox: OutboxStore;
  /** The replay's transport; throws when the server cannot be reached. */
  send: SendCommand;
  /** The optimistic mirror effect of one queued write ("gone" = refused too). */
  applyQueued: (entry: OutboxEntry) => Promise<"applied" | "gone">;
  now?: () => Date;
}

/** The local refusal of a command that depended on what the server refused. */
const GONE_MESSAGE = "Unknown transaction.";

export class SyncEngine {
  private status: SyncEngineStatus = { phase: "idle", lastSyncAt: null, lastError: null, pending: 0, rejected: 0 };
  private readonly listeners = new Set<() => void>();
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly deps: SyncEngineDeps) {}

  getStatus = (): SyncEngineStatus => this.status;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Drain the queue and pull the pinned book to head. Queues behind any running operation. */
  syncPinned(pinnedBookId: string | null): Promise<void> {
    return this.enqueue(async () => {
      if (!pinnedBookId) return;
      await this.run(pinnedBookId);
    });
  }

  /** The pin changed: the mirror and the queue start over, then the new pin pulls (if any). */
  resetForPin(pinnedBookId: string | null): Promise<void> {
    return this.enqueue(async () => {
      try {
        // A pin change drops the previous book's queue with its mirror
        // (MOBILE.md B): nothing of it can apply to the new book.
        await this.deps.outbox.clear();
        await this.deps.store.wipe();
        await this.publish({ lastSyncAt: null, lastError: null });
      } catch (error) {
        // Never reject to a trigger: a wipe that could not run is an error
        // state, and the next trigger retries the pin change's pull.
        await this.publish({ phase: "idle", lastError: messageOf(error) });
        return;
      }
      if (pinnedBookId) await this.run(pinnedBookId);
    });
  }

  private run(bookId: string): Promise<void> {
    this.set({ phase: "syncing" });
    return this.runInner(bookId).then(
      // A run stopped for want of a session pulled nothing: leave the last
      // pull time alone.
      (skipped) =>
        this.publish(
          skipped ? { phase: "idle" } : { phase: "idle", lastSyncAt: this.nowIso(), lastError: null },
        ),
      (error: unknown) => this.publish({ phase: "idle", lastError: messageOf(error) }),
    );
  }

  /** Returns true when the run stopped for want of a session. */
  private async runInner(bookId: string): Promise<boolean> {
    const replayed = await this.replay();
    if (replayed.stopped?.reason === "unauthorized") {
      // The session is gone, not the work: the pull would only 401 again.
      // The queue stays and drains on the first sync after a login.
      return true;
    }
    if (replayed.rejected.length > 0) {
      // Rejections are never merged: start the mirror over from the server
      // and re-apply the queue that is left, below.
      await this.deps.store.wipe();
    }
    await pullToHead({
      store: this.deps.store,
      fetchPage: this.deps.fetchPage,
      bookId,
      now: this.deps.now,
    });
    await this.reapplyPending();
    return false;
  }

  /** Send the queue in order and settle each entry where it lands. */
  private async replay(): Promise<ReplayResult> {
    const pending = (await this.deps.outbox.list()).filter((entry) => entry.state === "pending");
    const result = await replayQueue(pending, this.deps.send);
    for (const entry of result.sent) await this.deps.outbox.dequeue(entry.seq);
    for (const rejection of result.rejected) {
      await this.deps.outbox.markRejected(rejection.entry.seq, rejection.message);
    }
    return result;
  }

  /**
   * Paint the queue's optimistic effects on the mirror, in order. The pull
   * brought the server's state, which knows nothing of what is still queued;
   * an entry whose target is gone depended on what was refused, so it is
   * refused too — desktop's rebuild cascade.
   */
  private async reapplyPending(): Promise<void> {
    for (const entry of (await this.deps.outbox.list()).filter((e) => e.state === "pending")) {
      if ((await this.deps.applyQueued(entry)) === "gone") {
        await this.deps.outbox.markRejected(entry.seq, GONE_MESSAGE);
      }
    }
  }

  private enqueue(op: () => Promise<void>): Promise<void> {
    const next = this.tail.then(op);
    this.tail = next.catch(() => undefined);
    return next;
  }

  private nowIso(): string {
    return (this.deps.now ? this.deps.now() : new Date()).toISOString();
  }

  /** Publish a change with fresh queue counts — the app chrome renders them. */
  private async publish(patch: Partial<SyncEngineStatus>): Promise<void> {
    const counts = await this.deps.outbox.counts();
    this.set({ ...patch, pending: counts.pending, rejected: counts.rejected });
  }

  private set(patch: Partial<SyncEngineStatus>): void {
    this.status = { ...this.status, ...patch };
    for (const listener of this.listeners) listener();
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
