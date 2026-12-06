/**
 * The outbox (E5.3, `docs/sync-protocol.md` §6): a write that cannot reach the
 * server queues here as one command = one HTTP request, carrying the
 * `Idempotency-Key` minted once per form instance — replay can then never
 * double-post. The queue holds the **pinned book's** writes only (MOBILE.md
 * B); `book_id` stays on every entry for the rejection rebuild.
 *
 * A queued command also has an optimistic effect on the mirror (`optimistic.ts`)
 * so the write shows before it is confirmed. Rejections are never merged: an
 * entry the server refused on replay is marked `rejected` with the server's
 * message verbatim, and the user repairs or discards it — it is never dropped
 * silently and never sent again under its old key.
 */
import type { BudgetMonthsIn, TransactionIn, TransactionUpdateIn } from "@pymoney/core";

/** Every command the mobile write surface queues (v1). */
export type CommandOp =
  | "create_transaction"
  | "update_transaction"
  | "delete_transaction"
  | "patch_budget";

/** A write as the queue stores it: how to send it and what it changes. */
export interface CommandDraft {
  op: CommandOp;
  method: "POST" | "PATCH" | "DELETE";
  path: string;
  body: unknown | null;
  /** The entity the command writes; the pending marker's key. */
  entityId: string;
  /** One plain line for the Sync Issues list. */
  summary: string;
}

/** One queued write, with its replay state. */
export interface OutboxEntry extends CommandDraft {
  seq: number;
  bookId: string;
  idempotencyKey: string;
  queuedAt: string;
  state: "pending" | "rejected";
  /** The server's message verbatim when rejected ("errors are the server's"). */
  error: string | null;
}

/** What a rejected entry left behind — the Sync Issues row. */
export interface Rejection {
  entry: OutboxEntry;
  status: number;
  message: string;
}

/** The queue, as the replay and the engine see it. */
export interface OutboxStore {
  /** Append one entry; the store assigns `seq`. */
  enqueue(entry: Omit<OutboxEntry, "seq" | "state" | "error">): Promise<OutboxEntry>;
  /** Every entry, oldest first. */
  list(): Promise<OutboxEntry[]>;
  /** Remove one settled (sent) entry. */
  dequeue(seq: number): Promise<void>;
  /** Mark one entry rejected with the server's message, verbatim. */
  markRejected(seq: number, message: string): Promise<void>;
  /** Pending and rejected counts, for the app chrome. */
  counts(): Promise<{ pending: number; rejected: number }>;
  /** The oldest pending entry writing this entity, if any — the pending marker. */
  pendingFor(entityId: string): Promise<OutboxEntry | null>;
  /** Drop every entry (a pin change starts over; the mirror goes with it). */
  clear(): Promise<void>;
}

/** The queue as the UI observes it: every mutation bumps `getVersion`. */
export interface ObservableOutbox extends OutboxStore {
  subscribe(listener: () => void): () => void;
  getVersion(): number;
}

// -- the command registry ---------------------------------------------------

function summaryOf(date: string | null | undefined, memo: string | null | undefined, fallback: string): string {
  const parts = [date ?? "", (memo ?? "").trim()].filter((p) => p !== "");
  return parts.length > 0 ? `${fallback} ${parts.join(" ")}`.trim() : fallback;
}

/** `POST /books/{id}/transactions`. The body must carry a client-chosen id. */
export function createTransactionCommand(bookId: string, body: TransactionIn): CommandDraft {
  if (body.id == null) throw new Error("an outbox create needs a client-chosen transaction id");
  return {
    op: "create_transaction",
    method: "POST",
    path: `/books/${bookId}/transactions`,
    body,
    entityId: body.id,
    summary: summaryOf(body.date, body.memo, "Post transaction"),
  };
}

/** `PATCH /books/{id}/transactions/{id}`: the facts the form edits. */
export function updateTransactionCommand(
  bookId: string,
  transactionId: string,
  body: TransactionUpdateIn,
): CommandDraft {
  return {
    op: "update_transaction",
    method: "PATCH",
    path: `/books/${bookId}/transactions/${transactionId}`,
    body,
    entityId: transactionId,
    summary: summaryOf(body.date, body.memo, "Edit transaction"),
  };
}

/** `DELETE /books/{id}/transactions/{id}`. */
export function deleteTransactionCommand(
  bookId: string,
  transactionId: string,
  hint?: { date?: string | null; memo?: string | null },
): CommandDraft {
  return {
    op: "delete_transaction",
    method: "DELETE",
    path: `/books/${bookId}/transactions/${transactionId}`,
    body: null,
    entityId: transactionId,
    summary: summaryOf(hint?.date, hint?.memo, "Delete transaction"),
  };
}

/**
 * `PATCH /books/{id}/accounts/{id}/budget`: the months on screen (E6.2's
 * write). `entityId` is the account — one plan per account, and the account
 * is what the budget UI has in hand.
 */
export function patchBudgetCommand(bookId: string, accountId: string, body: BudgetMonthsIn): CommandDraft {
  return {
    op: "patch_budget",
    method: "PATCH",
    path: `/books/${bookId}/accounts/${accountId}/budget`,
    body,
    entityId: accountId,
    summary: `Set budget months ${Object.keys(body.months).sort().join(" ")}`.trim(),
  };
}
