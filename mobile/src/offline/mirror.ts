/**
 * The read-optimised mirror (E5.1 / MOBILE.md B): wire entities denormalised
 * into plain columns, one book per mirror, written only through the sync
 * layer. Amounts are exact integers (`minor`/`scale`/`num`/`den`) — the
 * mirror never does arithmetic on them and never sees a float; readers turn
 * them into BigInt strings at the boundary.
 *
 * `mirror_split.post_date` is denormalised from the transaction at apply time
 * (the wire `SplitOut` has no date) so balances and registers are one indexed
 * `SUM(quantity_minor) … WHERE account_id AND post_date ≤ ?` with no join.
 * Schedules keep a verbatim canonical JSON payload (`data`): nothing in v1
 * queries them column-wise.
 */
import type {
  EntityKind,
  MirrorBudget,
  MirrorState,
  MirrorStateOf,
} from "@pymoney/sync";

/** The minimal async SQLite surface both expo-sqlite and test adapters fit. */
export interface SqliteDb {
  execAsync(source: string): Promise<void>;
  runAsync(source: string, ...params: unknown[]): Promise<unknown>;
  getAllAsync<T>(source: string, ...params: unknown[]): Promise<T[]>;
  getFirstAsync<T>(source: string, ...params: unknown[]): Promise<T | null>;
  withTransactionAsync(task: () => Promise<void>): Promise<void>;
}

export const MIRROR_DDL = `
CREATE TABLE IF NOT EXISTS mirror_book (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  base_currency_id TEXT,
  role TEXT,
  revision INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mirror_commodity (
  id TEXT PRIMARY KEY NOT NULL,
  book_id TEXT NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  symbol TEXT,
  kind TEXT NOT NULL,
  display_precision INTEGER NOT NULL,
  minor_unit_factor INTEGER NOT NULL,
  isin TEXT,
  quote_source TEXT,
  revision INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mirror_account (
  id TEXT PRIMARY KEY NOT NULL,
  book_id TEXT NOT NULL,
  account_class TEXT NOT NULL,
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  code TEXT NOT NULL,
  description TEXT NOT NULL,
  iban TEXT NOT NULL,
  institution TEXT NOT NULL,
  notes TEXT NOT NULL,
  commodity_id TEXT NOT NULL,
  parent_id TEXT,
  placeholder INTEGER NOT NULL,
  closed INTEGER NOT NULL,
  revision INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mirror_payee (
  id TEXT PRIMARY KEY NOT NULL,
  book_id TEXT NOT NULL,
  name TEXT NOT NULL,
  address TEXT NOT NULL,
  notes TEXT NOT NULL,
  default_account_id TEXT,
  match_keys TEXT NOT NULL,
  revision INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mirror_tag (
  id TEXT PRIMARY KEY NOT NULL,
  book_id TEXT NOT NULL,
  name TEXT NOT NULL,
  colour TEXT,
  notes TEXT NOT NULL,
  closed INTEGER NOT NULL,
  revision INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mirror_budget (
  id TEXT PRIMARY KEY NOT NULL,
  book_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  currency_id TEXT NOT NULL,
  revision INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mirror_budget_month (
  budget_id TEXT NOT NULL,
  ym TEXT NOT NULL,
  amount_minor INTEGER NOT NULL,
  amount_scale INTEGER NOT NULL,
  amount_commodity_id TEXT NOT NULL,
  PRIMARY KEY (budget_id, ym)
);
CREATE TABLE IF NOT EXISTS mirror_price (
  id TEXT PRIMARY KEY NOT NULL,
  book_id TEXT NOT NULL,
  base_id TEXT NOT NULL,
  quote_id TEXT NOT NULL,
  rate_num INTEGER NOT NULL,
  rate_den INTEGER NOT NULL,
  as_of TEXT NOT NULL,
  effective_date TEXT NOT NULL,
  source TEXT NOT NULL,
  revision INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mirror_schedule (
  id TEXT PRIMARY KEY NOT NULL,
  book_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mirror_transaction (
  id TEXT PRIMARY KEY NOT NULL,
  book_id TEXT NOT NULL,
  date TEXT NOT NULL,
  memo TEXT NOT NULL,
  number TEXT NOT NULL,
  payee_id TEXT,
  currency_id TEXT NOT NULL,
  rounding TEXT NOT NULL,
  entered_at TEXT,
  imported_id TEXT,
  reconcile_state TEXT NOT NULL,
  locked INTEGER NOT NULL,
  is_stock_split INTEGER NOT NULL,
  revision INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mirror_split (
  id TEXT PRIMARY KEY NOT NULL,
  book_id TEXT NOT NULL,
  transaction_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  account_id TEXT NOT NULL,
  post_date TEXT NOT NULL,
  quantity_minor INTEGER NOT NULL,
  quantity_scale INTEGER NOT NULL,
  quantity_commodity_id TEXT NOT NULL,
  value_minor INTEGER NOT NULL,
  value_scale INTEGER NOT NULL,
  value_commodity_id TEXT NOT NULL,
  memo TEXT NOT NULL,
  number TEXT NOT NULL,
  payee_id TEXT,
  reconcile_state TEXT NOT NULL,
  reconcile_date TEXT,
  action TEXT NOT NULL,
  price_num INTEGER,
  price_den INTEGER,
  implied_price_num INTEGER,
  implied_price_den INTEGER
);
CREATE TABLE IF NOT EXISTS mirror_split_tag (
  split_id TEXT NOT NULL,
  tag_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (split_id, tag_id)
);
CREATE TABLE IF NOT EXISTS sync_state (
  book_id TEXT PRIMARY KEY NOT NULL,
  watermark INTEGER NOT NULL,
  pulled_at TEXT NOT NULL
);
`;

const UPSERT_SQL: Partial<Record<EntityKind, string>> = {
  BOOK: `INSERT INTO mirror_book (id, name, base_currency_id, role, revision)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET name = excluded.name,
      base_currency_id = excluded.base_currency_id, role = excluded.role,
      revision = excluded.revision`,
  COMMODITY: `INSERT INTO mirror_commodity
    (id, book_id, code, name, symbol, kind, display_precision, minor_unit_factor, isin, quote_source, revision)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET book_id = excluded.book_id, code = excluded.code,
      name = excluded.name, symbol = excluded.symbol, kind = excluded.kind,
      display_precision = excluded.display_precision,
      minor_unit_factor = excluded.minor_unit_factor, isin = excluded.isin,
      quote_source = excluded.quote_source, revision = excluded.revision`,
  ACCOUNT: `INSERT INTO mirror_account
    (id, book_id, account_class, type, name, path, code, description, iban, institution,
     notes, commodity_id, parent_id, placeholder, closed, revision)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET book_id = excluded.book_id,
      account_class = excluded.account_class, type = excluded.type, name = excluded.name,
      path = excluded.path, code = excluded.code, description = excluded.description,
      iban = excluded.iban, institution = excluded.institution, notes = excluded.notes,
      commodity_id = excluded.commodity_id, parent_id = excluded.parent_id,
      placeholder = excluded.placeholder, closed = excluded.closed,
      revision = excluded.revision`,
  PAYEE: `INSERT INTO mirror_payee
    (id, book_id, name, address, notes, default_account_id, match_keys, revision)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET book_id = excluded.book_id, name = excluded.name,
      address = excluded.address, notes = excluded.notes,
      default_account_id = excluded.default_account_id,
      match_keys = excluded.match_keys, revision = excluded.revision`,
  TAG: `INSERT INTO mirror_tag (id, book_id, name, colour, notes, closed, revision)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET book_id = excluded.book_id, name = excluded.name,
      colour = excluded.colour, notes = excluded.notes, closed = excluded.closed,
      revision = excluded.revision`,
  BUDGET: `INSERT INTO mirror_budget (id, book_id, account_id, currency_id, revision)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET book_id = excluded.book_id,
      account_id = excluded.account_id, currency_id = excluded.currency_id,
      revision = excluded.revision`,
  PRICE: `INSERT INTO mirror_price
    (id, book_id, base_id, quote_id, rate_num, rate_den, as_of, effective_date, source, revision)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET book_id = excluded.book_id, base_id = excluded.base_id,
      quote_id = excluded.quote_id, rate_num = excluded.rate_num,
      rate_den = excluded.rate_den, as_of = excluded.as_of,
      effective_date = excluded.effective_date, source = excluded.source,
      revision = excluded.revision`,
  SCHEDULE: `INSERT INTO mirror_schedule (id, book_id, revision, data)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET book_id = excluded.book_id,
      revision = excluded.revision, data = excluded.data`,
  TRANSACTION: `INSERT INTO mirror_transaction
    (id, book_id, date, memo, number, payee_id, currency_id, rounding, entered_at,
     imported_id, reconcile_state, locked, is_stock_split, revision)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET book_id = excluded.book_id, date = excluded.date,
      memo = excluded.memo, number = excluded.number, payee_id = excluded.payee_id,
      currency_id = excluded.currency_id, rounding = excluded.rounding,
      entered_at = excluded.entered_at, imported_id = excluded.imported_id,
      reconcile_state = excluded.reconcile_state, locked = excluded.locked,
      is_stock_split = excluded.is_stock_split, revision = excluded.revision`,
};

function bool(value: boolean): number {
  return value ? 1 : 0;
}

function nullableRate(num: number | null | undefined, den: number | null | undefined): [number | null, number | null] {
  return num == null || den == null ? [null, null] : [num, den];
}

/** Upsert one canonical entity; children (splits, budget months) are replaced wholesale. */
export async function upsertEntity(
  db: SqliteDb,
  bookId: string,
  kind: EntityKind,
  entity: MirrorStateOf<EntityKind>,
): Promise<void> {
  switch (kind) {
    case "BOOK": {
      const e = entity as MirrorStateOf<"BOOK">;
      await db.runAsync(UPSERT_SQL.BOOK!, e.id, e.name, e.base_currency_id, e.role, e.revision);
      return;
    }
    case "COMMODITY": {
      const e = entity as MirrorStateOf<"COMMODITY">;
      await db.runAsync(
        UPSERT_SQL.COMMODITY!, e.id, bookId, e.code, e.name, e.symbol, e.kind,
        e.display_precision, e.minor_unit_factor, e.isin, e.quote_source, e.revision,
      );
      return;
    }
    case "ACCOUNT": {
      const e = entity as MirrorStateOf<"ACCOUNT">;
      await db.runAsync(
        UPSERT_SQL.ACCOUNT!, e.id, bookId, e.account_class, e.type, e.name, e.path,
        e.code, e.description, e.iban, e.institution, e.notes, e.commodity_id,
        e.parent_id, bool(e.placeholder), bool(e.closed), e.revision,
      );
      return;
    }
    case "PAYEE": {
      const e = entity as MirrorStateOf<"PAYEE">;
      await db.runAsync(
        UPSERT_SQL.PAYEE!, e.id, bookId, e.name, e.address, e.notes,
        e.default_account_id, JSON.stringify(e.match_keys), e.revision,
      );
      return;
    }
    case "TAG": {
      const e = entity as MirrorStateOf<"TAG">;
      await db.runAsync(
        UPSERT_SQL.TAG!, e.id, bookId, e.name, e.colour, e.notes, bool(e.closed), e.revision,
      );
      return;
    }
    case "BUDGET": {
      const e = entity as MirrorStateOf<"BUDGET">;
      await db.runAsync(UPSERT_SQL.BUDGET!, e.id, bookId, e.account_id, e.currency_id, e.revision);
      await db.runAsync("DELETE FROM mirror_budget_month WHERE budget_id = ?", e.id);
      for (const [ym, value] of Object.entries(e.months)) {
        await db.runAsync(
          "INSERT INTO mirror_budget_month (budget_id, ym, amount_minor, amount_scale, amount_commodity_id) VALUES (?, ?, ?, ?, ?)",
          e.id, ym, value.minor, value.scale, value.commodity_id,
        );
      }
      return;
    }
    case "PRICE": {
      const e = entity as MirrorStateOf<"PRICE">;
      await db.runAsync(
        UPSERT_SQL.PRICE!, e.id, bookId, e.base_id, e.quote_id, e.rate.num, e.rate.den,
        e.as_of, e.effective_date, e.source, e.revision,
      );
      return;
    }
    case "SCHEDULE": {
      const e = entity as MirrorStateOf<"SCHEDULE">;
      await db.runAsync(UPSERT_SQL.SCHEDULE!, e.id, bookId, e.revision, JSON.stringify(e));
      return;
    }
    case "TRANSACTION": {
      const e = entity as MirrorStateOf<"TRANSACTION">;
      await db.runAsync(
        UPSERT_SQL.TRANSACTION!, e.id, bookId, e.date, e.memo, e.number, e.payee_id,
        e.currency_id, e.rounding, e.entered_at, e.imported_id, e.reconcile_state,
        bool(e.locked), bool(e.is_stock_split), e.revision,
      );
      // Splits are rewritten wholesale with their transaction.
      await db.runAsync("DELETE FROM mirror_split_tag WHERE split_id IN (SELECT id FROM mirror_split WHERE transaction_id = ?)", e.id);
      await db.runAsync("DELETE FROM mirror_split WHERE transaction_id = ?", e.id);
      for (const [position, s] of e.splits.entries()) {
        const [priceNum, priceDen] = nullableRate(s.price?.num, s.price?.den);
        const [impliedNum, impliedDen] = nullableRate(s.implied_price?.num, s.implied_price?.den);
        await db.runAsync(
          `INSERT INTO mirror_split
            (id, book_id, transaction_id, position, account_id, post_date,
             quantity_minor, quantity_scale, quantity_commodity_id,
             value_minor, value_scale, value_commodity_id,
             memo, number, payee_id, reconcile_state, reconcile_date, action,
             price_num, price_den, implied_price_num, implied_price_den)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          s.id, bookId, e.id, position, s.account_id, e.date,
          s.quantity.minor, s.quantity.scale, s.quantity.commodity_id,
          s.value.minor, s.value.scale, s.value.commodity_id,
          s.memo, s.number, s.payee_id, s.reconcile_state, s.reconcile_date, s.action,
          priceNum, priceDen, impliedNum, impliedDen,
        );
        for (const [tagPosition, tagId] of s.tag_ids.entries()) {
          await db.runAsync(
            "INSERT INTO mirror_split_tag (split_id, tag_id, position) VALUES (?, ?, ?)",
            s.id, tagId, tagPosition,
          );
        }
      }
      return;
    }
  }
}

/** Remove one entity; children go with their parent. */
export async function removeEntity(
  db: SqliteDb,
  bookId: string,
  kind: EntityKind,
  id: string,
): Promise<void> {
  switch (kind) {
    case "TRANSACTION":
      await db.runAsync("DELETE FROM mirror_split_tag WHERE split_id IN (SELECT id FROM mirror_split WHERE transaction_id = ?)", id);
      await db.runAsync("DELETE FROM mirror_split WHERE transaction_id = ?", id);
      await db.runAsync("DELETE FROM mirror_transaction WHERE id = ? AND book_id = ?", id, bookId);
      return;
    case "BUDGET":
      await db.runAsync("DELETE FROM mirror_budget_month WHERE budget_id = ?", id);
      await db.runAsync("DELETE FROM mirror_budget WHERE id = ? AND book_id = ?", id, bookId);
      return;
    case "BOOK":
      await db.runAsync("DELETE FROM mirror_book WHERE id = ?", id);
      return;
    default: {
      const table = `mirror_${kind.toLowerCase()}`;
      await db.runAsync(`DELETE FROM ${table} WHERE id = ? AND book_id = ?`, id, bookId);
    }
  }
}

/**
 * Drop every mirrored row and every watermark (pin change, divergence heal).
 * One transaction, `sync_state` first: a crash mid-wipe must never leave a
 * live watermark over an emptied mirror — that would silently skip revisions
 * on the next pull.
 */
export async function wipeMirror(db: SqliteDb): Promise<void> {
  await db.withTransactionAsync(async () => {
    for (const table of [
      "sync_state",
      "mirror_split_tag",
      "mirror_split",
      "mirror_budget_month",
      "mirror_transaction",
      "mirror_budget",
      "mirror_schedule",
      "mirror_price",
      "mirror_tag",
      "mirror_payee",
      "mirror_account",
      "mirror_commodity",
      "mirror_book",
    ]) {
      await db.runAsync(`DELETE FROM ${table}`);
    }
  });
}

/** The books the mirror holds state for — normally none, or just the pinned one. */
export async function readHeldBooks(db: SqliteDb): Promise<string[]> {
  const rows = await db.getAllAsync<{ book_id: string }>(
    `SELECT book_id FROM sync_state
     UNION SELECT id FROM mirror_book
     UNION SELECT book_id FROM mirror_commodity
     UNION SELECT book_id FROM mirror_account
     UNION SELECT book_id FROM mirror_payee
     UNION SELECT book_id FROM mirror_tag
     UNION SELECT book_id FROM mirror_budget
     UNION SELECT book_id FROM mirror_price
     UNION SELECT book_id FROM mirror_schedule
     UNION SELECT book_id FROM mirror_transaction
     ORDER BY book_id`,
  );
  return rows.map((row) => String(row.book_id));
}

export async function readWatermark(db: SqliteDb, bookId: string): Promise<number | null> {
  const row = await db.getFirstAsync<{ watermark: number }>(
    "SELECT watermark FROM sync_state WHERE book_id = ?",
    bookId,
  );
  return row?.watermark ?? null;
}

export async function writeWatermark(
  db: SqliteDb,
  bookId: string,
  revision: number,
  pulledAt: string,
): Promise<void> {
  await db.runAsync(
    "INSERT INTO sync_state (book_id, watermark, pulled_at) VALUES (?, ?, ?) ON CONFLICT(book_id) DO UPDATE SET watermark = excluded.watermark, pulled_at = excluded.pulled_at",
    bookId, revision, pulledAt,
  );
}

// -- read side: columns back to canonical entities --------------------------

type Row = Record<string, unknown>;

const asText = (value: unknown): string => String(value);
const asNullableText = (value: unknown): string | null => (value == null ? null : String(value));
const asInt = (value: unknown): number => Number(value);
const asBool = (value: unknown): boolean => Boolean(value);

function asRate(num: unknown, den: unknown): { num: number; den: number } | null {
  return num == null || den == null ? null : { num: asInt(num), den: asInt(den) };
}

async function readMonths(db: SqliteDb, budgetId: string): Promise<MirrorBudget["months"]> {
  const rows = await db.getAllAsync<Row>(
    "SELECT ym, amount_minor, amount_scale, amount_commodity_id FROM mirror_budget_month WHERE budget_id = ? ORDER BY ym",
    budgetId,
  );
  const months: MirrorBudget["months"] = {};
  for (const row of rows) {
    months[asText(row.ym)] = {
      commodity_id: asText(row.amount_commodity_id),
      minor: asInt(row.amount_minor),
      scale: asInt(row.amount_scale),
    };
  }
  return months;
}

/** The canonical state of one book, reassembled from columns. */
export async function readState(db: SqliteDb, bookId: string): Promise<MirrorState> {
  const bookRow = await db.getFirstAsync<Row>("SELECT * FROM mirror_book WHERE id = ?", bookId);
  const commodities = await db.getAllAsync<Row>("SELECT * FROM mirror_commodity WHERE book_id = ? ORDER BY id", bookId);
  const accounts = await db.getAllAsync<Row>("SELECT * FROM mirror_account WHERE book_id = ? ORDER BY id", bookId);
  const payees = await db.getAllAsync<Row>("SELECT * FROM mirror_payee WHERE book_id = ? ORDER BY id", bookId);
  const tags = await db.getAllAsync<Row>("SELECT * FROM mirror_tag WHERE book_id = ? ORDER BY id", bookId);
  const budgetRows = await db.getAllAsync<Row>("SELECT * FROM mirror_budget WHERE book_id = ? ORDER BY id", bookId);
  const prices = await db.getAllAsync<Row>("SELECT * FROM mirror_price WHERE book_id = ? ORDER BY id", bookId);
  const schedules = await db.getAllAsync<Row>("SELECT * FROM mirror_schedule WHERE book_id = ? ORDER BY id", bookId);
  const transactionRows = await db.getAllAsync<Row>("SELECT * FROM mirror_transaction WHERE book_id = ? ORDER BY id", bookId);
  const splitRows = await db.getAllAsync<Row>(
    "SELECT * FROM mirror_split WHERE book_id = ? ORDER BY transaction_id, position",
    bookId,
  );
  const splitTagRows = await db.getAllAsync<Row>(
    "SELECT split_id, tag_id FROM mirror_split_tag ORDER BY split_id, position",
  );
  const transactions = assembleTransactions(transactionRows, splitRows, splitTagRows);

  return {
    book: bookRow
      ? {
          id: asText(bookRow.id),
          name: asText(bookRow.name),
          base_currency_id: asNullableText(bookRow.base_currency_id),
          role: asNullableText(bookRow.role),
          revision: asInt(bookRow.revision),
        }
      : null,
    commodities: commodities.map((row) => ({
      id: asText(row.id),
      code: asText(row.code),
      name: asText(row.name),
      symbol: asNullableText(row.symbol),
      kind: asText(row.kind) as never,
      display_precision: asInt(row.display_precision),
      minor_unit_factor: asInt(row.minor_unit_factor),
      isin: asNullableText(row.isin),
      quote_source: asNullableText(row.quote_source),
      revision: asInt(row.revision),
    })),
    accounts: accounts.map((row) => ({
      id: asText(row.id),
      account_class: asText(row.account_class) as never,
      type: asText(row.type) as never,
      name: asText(row.name),
      path: asText(row.path),
      code: asText(row.code),
      description: asText(row.description),
      iban: asText(row.iban),
      institution: asText(row.institution),
      notes: asText(row.notes),
      commodity_id: asText(row.commodity_id),
      parent_id: asNullableText(row.parent_id),
      placeholder: asBool(row.placeholder),
      closed: asBool(row.closed),
      revision: asInt(row.revision),
    })),
    payees: payees.map((row) => ({
      id: asText(row.id),
      name: asText(row.name),
      address: asText(row.address),
      notes: asText(row.notes),
      default_account_id: asNullableText(row.default_account_id),
      match_keys: JSON.parse(asText(row.match_keys)) as string[],
      revision: asInt(row.revision),
    })),
    tags: tags.map((row) => ({
      id: asText(row.id),
      name: asText(row.name),
      colour: asNullableText(row.colour),
      notes: asText(row.notes),
      closed: asBool(row.closed),
      revision: asInt(row.revision),
    })),
    budgets: await Promise.all(
      budgetRows.map(async (row) => ({
        id: asText(row.id),
        account_id: asText(row.account_id),
        currency_id: asText(row.currency_id),
        months: await readMonths(db, asText(row.id)),
        revision: asInt(row.revision),
      })),
    ),
    prices: prices.map((row) => ({
      id: asText(row.id),
      base_id: asText(row.base_id),
      quote_id: asText(row.quote_id),
      rate: { num: asInt(row.rate_num), den: asInt(row.rate_den) },
      as_of: asText(row.as_of),
      effective_date: asText(row.effective_date),
      source: asText(row.source),
      revision: asInt(row.revision),
    })),
    schedules: schedules.map((row) => JSON.parse(asText(row.data))),
    transactions,
  };
}

/** Transaction rows plus their splits, reassembled into canonical entities. */
function assembleTransactions(
  transactionRows: readonly Row[],
  splitRows: readonly Row[],
  splitTagRows: readonly Row[],
): MirrorState["transactions"] {
  const tagIdsBySplit = new Map<string, string[]>();
  for (const row of splitTagRows) {
    const list = tagIdsBySplit.get(asText(row.split_id)) ?? [];
    list.push(asText(row.tag_id));
    tagIdsBySplit.set(asText(row.split_id), list);
  }

  const splitsByTx = new Map<string, MirrorState["transactions"][number]["splits"]>();
  for (const row of splitRows) {
    const list = splitsByTx.get(asText(row.transaction_id)) ?? [];
    list.push({
      id: asText(row.id),
      account_id: asText(row.account_id),
      action: asText(row.action),
      memo: asText(row.memo),
      number: asText(row.number),
      payee_id: asNullableText(row.payee_id),
      reconcile_date: asNullableText(row.reconcile_date),
      reconcile_state: asText(row.reconcile_state) as never,
      price: asRate(row.price_num, row.price_den),
      implied_price: asRate(row.implied_price_num, row.implied_price_den),
      quantity: {
        commodity_id: asText(row.quantity_commodity_id),
        minor: asInt(row.quantity_minor),
        scale: asInt(row.quantity_scale),
      },
      value: {
        commodity_id: asText(row.value_commodity_id),
        minor: asInt(row.value_minor),
        scale: asInt(row.value_scale),
      },
      tag_ids: tagIdsBySplit.get(asText(row.id)) ?? [],
    });
    splitsByTx.set(asText(row.transaction_id), list);
  }

  return transactionRows.map((row) => ({
    id: asText(row.id),
    date: asText(row.date),
    memo: asText(row.memo),
    number: asText(row.number),
    payee_id: asNullableText(row.payee_id),
    currency_id: asText(row.currency_id),
    rounding: asText(row.rounding) as never,
    entered_at: asNullableText(row.entered_at),
    imported_id: asNullableText(row.imported_id),
    reconcile_state: asText(row.reconcile_state) as never,
    locked: asBool(row.locked),
    is_stock_split: asBool(row.is_stock_split),
    revision: asInt(row.revision),
    splits: splitsByTx.get(asText(row.id)) ?? [],
  }));
}

/**
 * One transaction as the mirror holds it — the base an optimistic edit
 * builds on (E5.3), read without pulling the whole mirror through.
 */
export async function readTransactionEntity(
  db: SqliteDb,
  bookId: string,
  transactionId: string,
): Promise<MirrorState["transactions"][number] | null> {
  const row = await db.getFirstAsync<Row>(
    "SELECT * FROM mirror_transaction WHERE book_id = ? AND id = ?",
    bookId,
    transactionId,
  );
  if (row == null) return null;
  const splitRows = await db.getAllAsync<Row>(
    "SELECT * FROM mirror_split WHERE transaction_id = ? ORDER BY position",
    transactionId,
  );
  const splitTagRows = await db.getAllAsync<Row>(
    "SELECT split_id, tag_id FROM mirror_split_tag WHERE split_id IN (SELECT id FROM mirror_split WHERE transaction_id = ?) ORDER BY split_id, position",
    transactionId,
  );
  return assembleTransactions([row], splitRows, splitTagRows)[0] ?? null;
}

/** One plan by account — a budget month patch (E5.3) builds on it. */
export async function readBudgetByAccount(
  db: SqliteDb,
  bookId: string,
  accountId: string,
): Promise<MirrorBudget | null> {
  const row = await db.getFirstAsync<Row>(
    "SELECT * FROM mirror_budget WHERE book_id = ? AND account_id = ?",
    bookId,
    accountId,
  );
  if (row == null) return null;
  return {
    id: asText(row.id),
    account_id: asText(row.account_id),
    currency_id: asText(row.currency_id),
    months: await readMonths(db, asText(row.id)),
    revision: asInt(row.revision),
  };
}

/**
 * What the optimistic builders (E5.3) need to value a queued command: the
 * book's base commodity and the exact scale of every commodity an account
 * can hold.
 */
export async function readOptimisticRefs(
  db: SqliteDb,
  bookId: string,
): Promise<{ baseCurrencyId: string | null; factors: Map<string, number>; accountCommodity: Map<string, string> }> {
  const bookRow = await db.getFirstAsync<Row>("SELECT base_currency_id FROM mirror_book WHERE id = ?", bookId);
  const commodities = await db.getAllAsync<Row>("SELECT id, minor_unit_factor FROM mirror_commodity WHERE book_id = ?", bookId);
  const accounts = await db.getAllAsync<Row>("SELECT id, commodity_id FROM mirror_account WHERE book_id = ?", bookId);
  return {
    baseCurrencyId: bookRow ? asNullableText(bookRow.base_currency_id) : null,
    factors: new Map(commodities.map((row) => [asText(row.id), asInt(row.minor_unit_factor)])),
    accountCommodity: new Map(accounts.map((row) => [asText(row.id), asText(row.commodity_id)])),
  };
}
