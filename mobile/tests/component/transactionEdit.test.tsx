/**
 * E3.2 acceptance against the real `app/` tree (expo-router + the real
 * `RootLayout` wiring), with the wire stubbed at `fetch`:
 * - the detail's Edit opens the entry form seeded from the stored
 *   transaction: every figure is the exact decimal of its minor unit
 *   (`Amount.text` is deliberately bogus in the fixtures) and no payee
 *   prefill fires — the lookup fills blanks in a fresh draft, never in a
 *   stored one
 * - a save without edits is a round-trip no-op: the PATCH body is web's
 *   edit body, byte-shape, carrying the stored figures and the marks the
 *   form does not edit (reconcile state, per-leg payee)
 * - one `Idempotency-Key: mobile-<uuidv7>` per form instance; a retry
 *   reuses it, so a flaky connection can never patch twice
 * - a server rejection shows the message verbatim and keeps every value
 * - the save lands back on the detail, which shows the new figures
 *
 * `renderRouter` switches jest to fake timers and keeps them on: wait with
 * `findBy*` (timer-aware) and interact via `userEvent` with `advanceTimers`.
 */
jest.mock("expo-secure-store", () => require("./harness").secureStoreMock);
jest.mock("expo-sqlite", () => require("./expoSqliteMock"));

import { screen, within } from "@testing-library/react-native";
import { renderRouter } from "expo-router/testing-library";

import type {
  Account,
  AccountClass,
  AccountType,
  Amount,
  Commodity,
  Payee,
  Split,
  Tag,
  Transaction,
} from "@pymoney/core";

import {
  actor,
  book,
  fetchedUrls,
  handlers,
  json,
  mockFetch,
  resetHarness,
  setHandlers,
  signIn,
  stubBooks,
} from "./harness";

/** Amounts carry a bogus `text`: if it ever reaches the screen, the byte-match fails. */
function amt(minor: number): Amount {
  return { commodity_id: "eur", commodity: "EUR", minor, scale: 100, text: "999.99" };
}

function account(
  id: string,
  name: string,
  path: string,
  account_class: AccountClass,
  type: AccountType,
): Account {
  return {
    id,
    name,
    path,
    account_class,
    type,
    parent_id: null,
    closed: false,
    code: "",
    commodity: "EUR",
    commodity_id: "eur",
    description: "",
    iban: "",
    institution: "",
    notes: "",
    placeholder: false,
    revision: 1,
  };
}

function commodity(id: string, code: string, factor: number): Commodity {
  return {
    id,
    code,
    name: code,
    kind: "CURRENCY",
    symbol: code,
    minor_unit_factor: factor,
    display_precision: 2,
    isin: null,
    quote_source: null,
    revision: 1,
  };
}

function split(id: string, account_id: string, minor: number, extra: Partial<Split> = {}): Split {
  return {
    id,
    account_id,
    value: amt(minor),
    quantity: amt(minor),
    action: "",
    memo: "",
    number: "",
    payee_id: null,
    reconcile_date: null,
    reconcile_state: "NOT_RECONCILED",
    tag_ids: [],
    ...extra,
  };
}

function tx(splits: Split[], extra: Partial<Transaction> = {}): Transaction {
  return {
    id: "tx-1",
    date: "2026-02-01",
    payee_id: "pay-gro",
    memo: "weekly shop",
    number: "INV-1",
    splits,
    currency: "EUR",
    currency_id: "eur",
    entered_at: null,
    imported_id: null,
    is_stock_split: false,
    locked: false,
    reconcile_state: "NOT_RECONCILED",
    revision: 4,
    rounding: "HALF_EVEN",
    ...extra,
  };
}

const accounts = [
  account("chk", "Checking", "Assets:Checking", "ASSET", "CHECKING"),
  account("food", "Food", "Expenses:Food", "EXPENSE", "EXPENSE"),
];

const commodities = [commodity("eur", "EUR", 100), commodity("usd", "USD", 100)];

const payees: Payee[] = [
  {
    id: "pay-gro",
    name: "Groceries",
    address: "",
    default_account_id: "food",
    match_keys: [],
    notes: "",
    revision: 1,
  },
];

const tags: Tag[] = [{ id: "tag-fun", name: "Fun", notes: "", colour: null, closed: false, revision: 1 }];

/** The stored transaction: a balanced two-leg expense with a leg memo. */
const stored = tx([split("sp-1", "chk", -8_420, { memo: "card payment" }), split("sp-2", "food", 8_420)]);

/** What a save without edits must send: web's edit body, the stored figures. */
const storedBody = {
  date: "2026-02-01",
  memo: "weekly shop",
  number: "INV-1",
  payee_id: "pay-gro",
  legs: [
    {
      account_id: "chk",
      value: "-84.20",
      quantity: null,
      memo: "card payment",
      tag_ids: [],
      reconcile_state: "NOT_RECONCILED",
      reconcile_date: null,
      action: "",
      number: "",
      payee_id: null,
    },
    {
      account_id: "food",
      value: "84.20",
      quantity: null,
      memo: "",
      tag_ids: [],
      reconcile_state: "NOT_RECONCILED",
      reconcile_date: null,
      action: "",
      number: "",
      payee_id: null,
    },
  ],
};

function stubEdit(): void {
  stubBooks([book]);
  Object.assign(handlers, {
    [`GET /books/${book.id}/accounts`]: () => json(200, accounts),
    [`GET /books/${book.id}/commodities`]: () => json(200, commodities),
    [`GET /books/${book.id}/payees`]: () => json(200, payees),
    [`GET /books/${book.id}/tags`]: () => json(200, tags),
    [`GET /books/${book.id}/transactions/tx-1`]: () => json(200, stored),
    [`GET /books/${book.id}/transactions/tx-1/attachments`]: () => json(200, []),
    [`PATCH /books/${book.id}/transactions/tx-1`]: () => json(200, stored),
  });
}

/** Every `PATCH /transactions/tx-1`, in call order. */
function updateCalls(): { body: Record<string, unknown>; key: string | undefined }[] {
  return mockFetch.mock.calls
    .filter(([input, init]) => (init?.method ?? "GET") === "PATCH" && String(input).endsWith("/transactions/tx-1"))
    .map(([, init]) => ({
      body: JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>,
      key: (init as RequestInit).headers
        ? ((init as RequestInit).headers as Record<string, string>)["Idempotency-Key"]
        : undefined,
    }));
}

/** Boot the detail and press its Edit button. */
async function openEdit(): Promise<void> {
  await renderRouter("app", { initialUrl: `/${book.id}/transactions/tx-1` });
  await actor().press(await screen.findByTestId("transaction-edit"));
  expect(await screen.findByTestId("transaction-entry")).toBeTruthy();
}

beforeEach(() => {
  resetHarness();
  signIn();
});

describe("transaction edit (E3.2)", () => {
  it("the detail's Edit opens the form with the stored values and fires no payee prefill", async () => {
    stubEdit();
    await openEdit();

    // `draftFromTransaction`: every figure is the exact decimal of its minor
    // unit — the fixture `Amount.text` "999.99" must never render.
    expect(screen.getByTestId("entry-date").props.value).toBe("2026-02-01");
    expect(screen.getByTestId("entry-memo").props.value).toBe("weekly shop");
    expect(screen.getByTestId("entry-number").props.value).toBe("INV-1");
    expect(screen.getByTestId("entry-leg-0-value").props.value).toBe("-84.20");
    expect(screen.getByTestId("entry-leg-1-value").props.value).toBe("84.20");
    expect(screen.queryAllByText(/999\.99/)).toHaveLength(0);

    // The stored payee is the selection; the entry screen's last-transaction
    // lookup would have hit /transactions/search — a stored draft is never
    // pre-filled.
    expect(await screen.findByText("Groceries")).toBeTruthy();
    expect(fetchedUrls().filter((u) => u.includes("/transactions/search"))).toHaveLength(0);
  });

  it("a save without edits sends web's edit body with the stored figures", async () => {
    stubEdit();
    await openEdit();
    await actor().press(screen.getByTestId("entry-submit"));

    // Back on the detail — the round trip did not change what is stored.
    expect(await screen.findByTestId("transaction-detail")).toBeTruthy();

    const calls = updateCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toEqual(storedBody);
    // Web's edit body and nothing else: the currency is fixed once posted.
    expect(Object.keys(calls[0]!.body).sort()).toEqual(["date", "legs", "memo", "number", "payee_id"]);
    expect(calls[0]!.key).toMatch(/^mobile-[0-9a-f]{8}-/);
  });

  it("edited amounts travel as the exact decimals the user typed", async () => {
    stubEdit();
    await openEdit();

    const a = actor();
    await a.clear(screen.getByTestId("entry-leg-0-value"));
    await a.type(screen.getByTestId("entry-leg-0-value"), "-84.21");
    await a.press(screen.getByTestId("entry-submit"));

    expect(await screen.findByTestId("transaction-detail")).toBeTruthy();
    expect((updateCalls()[0]!.body.legs as { value: string }[]).map((l) => l.value)).toEqual(["-84.21", "84.20"]);
  });

  it("a save lands back on the detail with the new figures", async () => {
    stubEdit();
    const updated = tx([split("sp-1", "chk", -8_420), split("sp-2", "food", 8_420)], { memo: "the big shop" });
    // The server stores the change: after the PATCH the detail refetches and
    // sees it.
    handlers[`PATCH /books/${book.id}/transactions/tx-1`] = () => {
      handlers[`GET /books/${book.id}/transactions/tx-1`] = () => json(200, updated);
      return json(200, updated);
    };
    await openEdit();

    const a = actor();
    await a.clear(screen.getByTestId("entry-memo"));
    await a.type(screen.getByTestId("entry-memo"), "the big shop");
    await a.press(screen.getByTestId("entry-submit"));

    const facts = within(await screen.findByTestId("transaction-facts"));
    expect(await facts.findByText("the big shop")).toBeTruthy();
  });

  it("a retry after a failed PATCH reuses the same Idempotency-Key and keeps every value", async () => {
    stubEdit();
    let attempt = 0;
    handlers[`PATCH /books/${book.id}/transactions/tx-1`] = () => {
      attempt += 1;
      return attempt === 1
        ? json(422, { error: { type: "unbalanced", message: "Legs do not sum to zero.", status: 422 } })
        : json(200, stored);
    };
    await openEdit();

    await actor().press(screen.getByTestId("entry-submit"));
    // The server's message, verbatim, and every value still on the form.
    expect(await screen.findByText("Legs do not sum to zero.")).toBeTruthy();
    expect(screen.getByTestId("entry-leg-0-value").props.value).toBe("-84.20");

    await actor().press(screen.getByTestId("entry-submit"));
    expect(await screen.findByTestId("transaction-detail")).toBeTruthy();

    const calls = updateCalls();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.body).toEqual(calls[0]!.body);
    expect(calls[1]!.key).toBe(calls[0]!.key);
  });

  it("the entry form's validation stands: a leg without an account blocks the save", async () => {
    stubEdit();
    await openEdit();

    const a = actor();
    await a.press(screen.getByTestId("entry-add-leg"));
    await a.press(screen.getByTestId("entry-submit"));

    // The same message web shows; while it stands, nothing is sent.
    expect(await screen.findByText("Choose an account.")).toBeTruthy();
    expect(updateCalls()).toHaveLength(0);
  });
});
