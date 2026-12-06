/**
 * The write path (E5.3): a write goes straight to the server when it can —
 * the form shows the server's refusal verbatim, exactly as before the outbox
 * existed. It queues only when the server cannot be reached, or when older
 * writes are still queued (so the book's order holds), and then also applies
 * optimistically to the mirror with a `pending` marker. The queue drains in
 * order on the sync triggers; a replay-time rejection lands in Sync Issues
 * with the server's message and is repaired or discarded there, never merged.
 *
 * `call` and `send` are ports over the API client, so this file stays
 * importable in pure tests.
 */
import { ApiError } from "@pymoney/core";
import type { CommandDraft, OutboxEntry, OutboxStore, SendCommand, SendResponse } from "@pymoney/sync";

export interface WriteOutcome {
  /** The entity the write changed — the client's own id for a create. */
  entityId: string;
  /** True when the write is queued and only shows optimistically. */
  queued: boolean;
}

export interface WriteDeps {
  outbox: OutboxStore;
  /** The optimistic mirror effect of one queued write. */
  applyQueued: (entry: OutboxEntry) => Promise<"applied" | "gone">;
  /**
   * The direct attempt: resolves with the server's entity, throws `ApiError`
   * when the server judges the command (the form shows it), and throws
   * anything else when the server cannot be reached (the write queues).
   */
  call: (draft: CommandDraft, idempotencyKey: string) => Promise<unknown>;
  /** The one book whose writes may queue offline (the mirror's book). */
  pinnedBookId: () => string | null;
  /** Called once a write queued — the post-write sync trigger. */
  onQueued: () => void;
  /** Called once a write settled, queued or confirmed — the query refresh. */
  onSettled: (bookId: string) => void;
  now?: () => Date;
}

export class WriteCoordinator {
  constructor(private readonly deps: WriteDeps) {}

  async write(bookId: string, draft: CommandDraft, idempotencyKey: string): Promise<WriteOutcome> {
    // Older writes still waiting: queue behind them rather than jump the
    // book's order with a direct request.
    if ((await this.deps.outbox.counts()).pending > 0) return this.queue(bookId, draft, idempotencyKey);
    try {
      await this.deps.call(draft, idempotencyKey);
      this.deps.onSettled(bookId);
      return { entityId: draft.entityId, queued: false };
    } catch (error) {
      // The server judged the command — that is the form's message to show.
      if (error instanceof ApiError) throw error;
      return this.queue(bookId, draft, idempotencyKey);
    }
  }

  private async queue(bookId: string, draft: CommandDraft, idempotencyKey: string): Promise<WriteOutcome> {
    // The mirror and the queue hold one book; a write to any other book is
    // online-only and must fail visibly rather than vanish (MOBILE.md B).
    if (this.deps.pinnedBookId() !== bookId) throw new Error("The server could not be reached.");
    const queuedAt = (this.deps.now ? this.deps.now() : new Date()).toISOString();
    const entry = await this.deps.outbox.enqueue({
      bookId,
      ...draft,
      idempotencyKey,
      queuedAt,
    });
    await this.deps.applyQueued(entry);
    this.deps.onQueued();
    this.deps.onSettled(bookId);
    return { entityId: draft.entityId, queued: true };
  }
}

/**
 * `SendCommand` over the API client: the replay classifies on the status, and
 * the client's own 401 hook forgets the session. Anything that is not the
 * server answering rethrows — the replay reads that as "unreachable".
 */
export function apiSendCommand(request: (method: string, path: string, body: unknown, idempotencyKey: string) => Promise<unknown>): SendCommand {
  return async (entry): Promise<SendResponse> => {
    try {
      await request(entry.method, entry.path, entry.body, entry.idempotencyKey);
      return { status: 200, message: "" };
    } catch (error) {
      if (error instanceof ApiError) return { status: error.status, message: error.message };
      throw error;
    }
  };
}
