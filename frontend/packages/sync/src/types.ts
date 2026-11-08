/**
 * The replica contract (M4): what a mirror holds and how it is written.
 *
 * `MirrorState` is the **canonical mirror state** the conformance fixtures
 * pin: the wire entities minus derived display fields (formatted `text`,
 * `approx`, code strings carried alongside ids). A `ReplicaStore` — the
 * mobile SQLite mirror, a test memory store, later desktop's replica — must
 * round-trip this shape, not the raw wire bytes. See `docs/sync-protocol.md`.
 */
import type {
  Account,
  Amount,
  Book,
  Budget,
  Commodity,
  Payee,
  Price,
  Rate,
  Schedule,
  Split,
  Tag,
  Transaction,
} from "@pymoney/core";

export type EntityKind =
  | "BOOK"
  | "COMMODITY"
  | "ACCOUNT"
  | "PAYEE"
  | "TAG"
  | "BUDGET"
  | "PRICE"
  | "SCHEDULE"
  | "TRANSACTION";

/** `SyncBatchOut` field (plural) per kind; `BOOK` is the singular `book` field. */
export const BATCH_FIELD: Record<EntityKind, string> = {
  BOOK: "book",
  COMMODITY: "commodities",
  ACCOUNT: "accounts",
  PAYEE: "payees",
  TAG: "tags",
  BUDGET: "budgets",
  PRICE: "prices",
  SCHEDULE: "schedules",
  TRANSACTION: "transactions",
};

/** Wire entity per kind, as the changelog's upserts carry it. */
export interface EntityMap {
  BOOK: Book;
  COMMODITY: Commodity;
  ACCOUNT: Account;
  PAYEE: Payee;
  TAG: Tag;
  BUDGET: Budget;
  PRICE: Price;
  SCHEDULE: Schedule;
  TRANSACTION: Transaction;
}

// -- canonical (mirror) entity shapes ---------------------------------------

/** An amount as the mirror stores it: exact minor units, no display string. */
export type MirrorAmount = Omit<Amount, "text" | "commodity">;

/** A rate as the mirror stores it: the exact fraction, no decimal hint. */
export type MirrorRate = Omit<Rate, "approx">;

export type MirrorSplit = Omit<Split, "quantity" | "value" | "price" | "implied_price" | "tag_ids"> & {
  quantity: MirrorAmount;
  value: MirrorAmount;
  price: MirrorRate | null;
  implied_price: MirrorRate | null;
  tag_ids: string[];
};

export type MirrorTransaction = Omit<Transaction, "currency" | "splits"> & {
  splits: MirrorSplit[];
};

export type MirrorBudget = Omit<Budget, "currency" | "months"> & {
  months: Record<string, MirrorAmount>;
};

export type MirrorAccount = Omit<Account, "commodity">;
export type MirrorPrice = Omit<Price, "base" | "quote" | "rate"> & { rate: MirrorRate };
export type MirrorBook = Omit<Book, "role"> & { role: string | null };
export type MirrorSchedule = Omit<
  Schedule,
  "recurrence_text" | "upcoming" | "last_occurrence" | "next_due" | "total_occurrences"
> & {
  last_occurrence: string | null;
  next_due: string | null;
  total_occurrences: number | null;
};
export type MirrorCommodity = Commodity;
export type MirrorPayee = Payee;
export type MirrorTag = Tag;

/** Everything the mirror holds for one book, by collection. */
export interface MirrorState {
  book: MirrorBook | null;
  commodities: MirrorCommodity[];
  accounts: MirrorAccount[];
  payees: MirrorPayee[];
  tags: MirrorTag[];
  budgets: MirrorBudget[];
  prices: MirrorPrice[];
  schedules: MirrorSchedule[];
  transactions: MirrorTransaction[];
}

export type MirrorStateOf<K extends EntityKind> = {
  BOOK: MirrorBook;
  COMMODITY: MirrorCommodity;
  ACCOUNT: MirrorAccount;
  PAYEE: MirrorPayee;
  TAG: MirrorTag;
  BUDGET: MirrorBudget;
  PRICE: MirrorPrice;
  SCHEDULE: MirrorSchedule;
  TRANSACTION: MirrorTransaction;
}[K];

// -- the store --------------------------------------------------------------

/**
 * Storage the sync layer writes through. Implementations: the mobile
 * expo-sqlite mirror, `MemoryReplicaStore` in tests, desktop's replica later.
 *
 * `transaction` is the atomicity boundary of one `SyncBatchOut`: when `fn`
 * throws, none of its writes survive. Implementations must not nest.
 *
 * Writes are scoped to one book (the mirror holds at most one at a time, the
 * pinned one) and rows carry that `bookId`; `wipe` drops the whole mirror and
 * is how a pin change and a divergence heal start over.
 */
export interface ReplicaStore {
  transaction<T>(fn: () => Promise<T>): Promise<T>;
  /** Idempotent upsert: same entity id overwrites the same row. */
  upsert<K extends EntityKind>(bookId: string, kind: K, entity: MirrorStateOf<K>): Promise<void>;
  /** Idempotent removal. Unknown ids are a no-op. */
  remove(bookId: string, kind: EntityKind, id: string): Promise<void>;
  /** The book's applied revision, or null for "never pulled". */
  getWatermark(bookId: string): Promise<number | null>;
  /** Advance the watermark after a page applied; `pulledAt` is ISO-8601. */
  setWatermark(bookId: string, revision: number, pulledAt: string): Promise<void>;
  /** Drop every mirrored row and every watermark. */
  wipe(): Promise<void>;
  /**
   * The books the mirror holds state for. The mirror holds at most one (the
   * pinned one); anything else is the debris of an interrupted pin change and
   * must trigger a wipe before the next pull.
   */
  bookIds(): Promise<string[]>;
  /** The canonical state of one book, for conformance fixtures and diagnostics. */
  snapshot(bookId: string): Promise<MirrorState>;
}
