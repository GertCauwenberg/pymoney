/**
 * The sync engine (E5.1): pulls the pinned book's mirror to head and
 * publishes sync status. Trigger wiring (foreground, netinfo, pin change,
 * manual) lives in `src/sync/SyncProvider.tsx`; this file is RN-free.
 *
 * A pin change starts the mirror over (`resetForPin`: wipe, then pull the new
 * pin from zero). A diverged watermark self-heals inside `pullToHead`. Nothing
 * here throws to a trigger: failures land in `lastError` and the next trigger
 * retries — a sync that could not run is not a crash.
 */
import { pullToHead, type FetchPage, type ReplicaStore } from "@pymoney/sync";

export interface SyncEngineStatus {
  phase: "idle" | "syncing";
  /** ISO-8601 of the last successful pull, including a no-op one. */
  lastSyncAt: string | null;
  /** Verbatim message of the last failure ("errors are the server's"). */
  lastError: string | null;
}

export interface SyncEngineDeps {
  store: ReplicaStore;
  fetchPage: FetchPage;
  now?: () => Date;
}

export class SyncEngine {
  private status: SyncEngineStatus = { phase: "idle", lastSyncAt: null, lastError: null };
  private readonly listeners = new Set<() => void>();
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly deps: SyncEngineDeps) {}

  getStatus = (): SyncEngineStatus => this.status;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Pull the pinned book to head. Queues behind any running operation. */
  syncPinned(pinnedBookId: string | null): Promise<void> {
    return this.enqueue(async () => {
      if (!pinnedBookId) return;
      await this.run(pinnedBookId);
    });
  }

  /** The pin changed: start the mirror over, then pull the new pin (if any). */
  resetForPin(pinnedBookId: string | null): Promise<void> {
    return this.enqueue(async () => {
      try {
        await this.deps.store.wipe();
        this.set({ lastSyncAt: null, lastError: null });
      } catch (error) {
        // Never reject to a trigger: a wipe that could not run is an error
        // state, and the next trigger retries the pin change's pull.
        this.set({ phase: "idle", lastError: messageOf(error) });
        return;
      }
      if (pinnedBookId) await this.run(pinnedBookId);
    });
  }

  private run(bookId: string): Promise<void> {
    this.set({ phase: "syncing" });
    return pullToHead({
      store: this.deps.store,
      fetchPage: this.deps.fetchPage,
      bookId,
      now: this.deps.now,
    })
      .then(() => {
        this.set({ phase: "idle", lastSyncAt: this.nowIso(), lastError: null });
      })
      .catch((error: unknown) => {
        this.set({ phase: "idle", lastError: messageOf(error) });
      });
  }

  private enqueue(op: () => Promise<void>): Promise<void> {
    const next = this.tail.then(op);
    this.tail = next.catch(() => undefined);
    return next;
  }

  private nowIso(): string {
    return (this.deps.now ? this.deps.now() : new Date()).toISOString();
  }

  private set(patch: Partial<SyncEngineStatus>): void {
    this.status = { ...this.status, ...patch };
    for (const listener of this.listeners) listener();
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
