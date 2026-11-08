/**
 * Small wire-entity factories for the sync suite: valid `*Out` shapes with
 * every field the canonical form compares. Numbers are realistic but the
 * tests pin exact minor-unit strings only where the case is about money.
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
  SyncBatch,
  Tag,
  Transaction,
} from "@pymoney/core";

export function amount(minor: number, scale = 100, commodityId = "c-eur"): Amount {
  return {
    commodity: "EUR",
    commodity_id: commodityId,
    minor,
    scale,
    text: (minor / scale).toFixed(2),
  };
}

export function rate(num: number, den = 1): Rate {
  return { num, den, approx: String(num / den) };
}

export function book(id = "b1", over: Partial<Book> = {}): Book {
  return {
    id,
    name: "Personal",
    role: "owner",
    base_currency_id: "c-eur",
    revision: 1,
    ...over,
  };
}

export function commodity(id = "c-eur", over: Partial<Commodity> = {}): Commodity {
  return {
    id,
    code: "EUR",
    name: "Euro",
    symbol: "€",
    kind: "CURRENCY",
    display_precision: 2,
    minor_unit_factor: 100,
    isin: null,
    quote_source: null,
    revision: 1,
    ...over,
  };
}

export function account(id = "a1", over: Partial<Account> = {}): Account {
  return {
    id,
    account_class: "ASSET",
    type: "CHECKING",
    name: "Checking",
    path: "Assets:Checking",
    code: "",
    description: "",
    iban: "",
    institution: "",
    notes: "",
    commodity: "EUR",
    commodity_id: "c-eur",
    parent_id: null,
    placeholder: false,
    closed: false,
    revision: 1,
    ...over,
  };
}

export function payee(id = "p1", over: Partial<Payee> = {}): Payee {
  return {
    id,
    name: "Grocery",
    address: "",
    notes: "",
    default_account_id: null,
    match_keys: ["grocery"],
    revision: 1,
    ...over,
  };
}

export function tag(id = "t1", over: Partial<Tag> = {}): Tag {
  return {
    id,
    name: "food",
    colour: null,
    notes: "",
    closed: false,
    revision: 1,
    ...over,
  };
}

export function budget(id = "bud1", over: Partial<Budget> = {}): Budget {
  return {
    id,
    account_id: "a1",
    currency: "EUR",
    currency_id: "c-eur",
    months: { "2026-01": amount(4500) },
    revision: 1,
    ...over,
  };
}

export function price(id = "pr1", over: Partial<Price> = {}): Price {
  return {
    id,
    base: "EUR",
    base_id: "c-eur",
    quote: "USD",
    quote_id: "c-usd",
    rate: rate(11, 10),
    as_of: "2026-01-15",
    effective_date: "2026-01-15",
    source: "manual",
    revision: 1,
    ...over,
  };
}

export function split(id = "s1", over: Partial<Split> = {}): Split {
  return {
    id,
    account_id: "a1",
    quantity: amount(1200),
    value: amount(1200),
    memo: "",
    number: "",
    payee_id: null,
    reconcile_state: "NOT_RECONCILED",
    reconcile_date: null,
    action: "",
    price: null,
    implied_price: null,
    tag_ids: ["t1"],
    ...over,
  };
}

export function transaction(id = "tx1", over: Partial<Transaction> = {}): Transaction {
  return {
    id,
    date: "2026-01-15",
    currency: "EUR",
    currency_id: "c-eur",
    memo: "groceries",
    number: "",
    payee_id: "p1",
    rounding: "HALF_EVEN",
    entered_at: null,
    imported_id: null,
    reconcile_state: "NOT_RECONCILED",
    locked: false,
    is_stock_split: false,
    revision: 1,
    splits: [split("s1"), split("s2", { account_id: "a2", quantity: amount(-1200), value: amount(-1200), tag_ids: [] })],
    ...over,
  };
}

export function schedule(id = "sc1", over: Partial<Schedule> = {}): Schedule {
  return {
    id,
    name: "Rent",
    auto_post: false,
    finished: false,
    paused: false,
    occurrences_done: 0,
    recurrence: {
      frequency: "MONTHLY",
      interval: 1,
      monthly_by_weekday: false,
      start: "2026-01-01",
      count: null,
    },
    recurrence_text: "monthly",
    template: {
      estimate: false,
      legs: [{ account_id: "a1", is_residual: true, memo: "", payee_id: null, price: null, quantity: null, value: "800.00" }],
      memo: "Rent",
      number: "",
      rounding: "HALF_EVEN",
      currency_id: "c-eur",
      imbalance_account_id: null,
      payee_id: null,
    },
    revision: 1,
    ...over,
  };
}

/** A batch as one command would carry it; every field optional except the audit ones. */
export function batch(revision: number, over: Partial<SyncBatch> = {}): SyncBatch {
  return {
    revision,
    command: "post_transaction",
    actor: "u1",
    at: "2026-01-15T10:00:00Z",
    changes: [],
    deletions: [],
    ...over,
  } as SyncBatch;
}
