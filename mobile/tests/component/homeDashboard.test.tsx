/**
 * E2.1 acceptance against the real `app/` tree (expo-router + the real
 * `RootLayout` wiring), with the wire stubbed at `fetch`:
 * - balances byte-match the web balance sheet: the same `useBalanceSheet`
 *   figures through `sectionRows`/`formatAmount`, asserted against strings
 *   computed with the very same core calls the web report uses
 * - every figure goes through `formatAmount` — fixture `Amount.text` is
 *   deliberately bogus and must never reach the screen
 * - quick actions: Add transaction opens the Add tab; Scan receipt stays
 *   disabled until E4
 * - recent transactions: a calendar 30-day window on the search request, and
 *   the rows show payee/memo and the gross figure like web's search list
 * - the sync status chip is on the dashboard (its state is E5's)
 *
 * `renderRouter` switches jest to fake timers and keeps them on: wait with
 * `findBy*` (timer-aware) and interact via `userEvent` with `advanceTimers`.
 */
const mockSecureData: Record<string, string> = {};
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (key: string) =>
    key in mockSecureData ? mockSecureData[key] : null,
  ),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecureData[key] = value;
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    delete mockSecureData[key];
  }),
}));
jest.mock("expo-sqlite", () => require("./expoSqliteMock"));

import { screen, userEvent, within } from "@testing-library/react-native";
import { renderRouter } from "expo-router/testing-library";

import { formatAmount, isoDate } from "@pymoney/core";
import type {
  Account,
  AccountClass,
  AccountType,
  Amount,
  Payee,
  ReportRow,
  Split,
  Transaction,
} from "@pymoney/core";

import { mockKv } from "./expoSqliteMock";

const CREDENTIALS_KEY = "pymoney.credentials";

const user = {
  id: "0192a000-0000-7000-8000-000000000001",
  email: "gert@example.com",
  display_name: "Gert",
  locale: "en",
};
const book = {
  id: "0192a000-0000-7000-8000-000000000002",
  name: "Personal",
  role: "owner",
  base_currency_id: "eur",
  revision: 4,
};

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
  parent_id: string | null,
): Account {
  return {
    id,
    name,
    path,
    account_class,
    type,
    parent_id,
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

function row(account_id: string, path: string, depth: number, display: number, own: number): ReportRow {
  return {
    account_id,
    path,
    depth,
    display_value: amt(display),
    own_value: amt(own),
    value: amt(display),
    qty: [],
  };
}

function split(id: string, account_id: string, minor: number): Split {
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
  };
}

function tx(id: string, date: string, payee_id: string | null, memo: string, splits: Split[]): Transaction {
  return {
    id,
    date,
    payee_id,
    memo,
    splits,
    currency: "EUR",
    currency_id: "eur",
    entered_at: null,
    imported_id: null,
    is_stock_split: false,
    locked: false,
    number: "",
    reconcile_state: "NOT_RECONCILED",
    revision: 1,
    rounding: "HALF_EVEN",
  };
}

const accounts = [
  account("acc-bank", "Bank", "Assets:Bank", "ASSET", "ASSET", null),
  account("acc-checking", "Checking", "Assets:Bank:Checking", "ASSET", "CHECKING", "acc-bank"),
  account("acc-savings", "Savings", "Assets:Bank:Savings", "ASSET", "SAVINGS", "acc-bank"),
  account("acc-visa", "Visa", "Liabilities:Visa", "LIABILITY", "CREDIT_CARD", null),
];

const sheet = {
  as_of: "2026-01-15",
  assets: amt(1_000_000),
  liabilities_owed: amt(150_000),
  net_worth: amt(850_000),
  liabilities: amt(-150_000),
  equity: amt(0),
  conversions: [],
  unpriced: [],
  target: "EUR",
  rows: [
    row("acc-bank", "Assets:Bank", 0, 1_000_000, 0),
    row("acc-checking", "Assets:Bank:Checking", 1, 250_000, 250_000),
    row("acc-savings", "Assets:Bank:Savings", 1, 750_000, 750_000),
    row("acc-visa", "Liabilities:Visa", 0, 150_000, -150_000),
  ],
};

const payees: Payee[] = [
  {
    id: "pay-groceries",
    name: "Groceries",
    address: "",
    default_account_id: null,
    match_keys: [],
    notes: "",
    revision: 1,
  },
];

const txGroceries = tx("tx-groceries", "2026-01-14", "pay-groceries", "weekly shop", [
  split("sp-1", "acc-checking", -4_250),
  split("sp-2", "acc-visa", 4_250),
]);
const txCoffee = tx("tx-coffee", "2026-01-10", null, "coffee beans", [
  split("sp-3", "acc-checking", -1_200),
  split("sp-4", "acc-visa", 1_200),
]);

function json(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: "",
    headers: { get: () => null },
    json: async () => body,
  } as unknown as Response;
}

type Handler = () => Response;
let mockHandlers: Record<string, Handler> = {};

const mockFetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const method = (init?.method ?? "GET").toUpperCase();
  const path = new URL(String(input)).pathname;
  const handler = mockHandlers[`${method} ${path}`];
  if (!handler) throw new Error(`no stub for ${method} ${path}`);
  return handler();
});

/** Signed-in fixture: one book whose Home data is the set above. */
function stubHome(search: unknown = { has_more: false, items: [txGroceries, txCoffee], limit: 10 }) {
  mockHandlers = {
    "GET /auth/me": () => json(200, user),
    "GET /books": () => json(200, [book]),
    [`GET /books/${book.id}`]: () => json(200, book),
    [`GET /books/${book.id}/accounts`]: () => json(200, accounts),
    [`GET /books/${book.id}/reports/balance-sheet`]: () => json(200, sheet),
    [`GET /books/${book.id}/transactions/search`]: () => json(200, search),
    [`GET /books/${book.id}/payees`]: () => json(200, payees),
  };
}

/** What the web balance sheet shows for the same figure: `formatAmount`, en locale. */
function shown(amount: Amount, withCommodity = false): string {
  return formatAmount(amount, { locale: "en", withCommodity });
}

function actor() {
  return userEvent.setup({ advanceTimers: (ms) => jest.advanceTimersByTime(ms) });
}

beforeEach(() => {
  for (const key of Object.keys(mockSecureData)) delete mockSecureData[key];
  for (const key of Object.keys(mockKv)) delete mockKv[key];
  mockHandlers = {};
  mockFetch.mockClear();
  globalThis.fetch = mockFetch as unknown as typeof fetch;
  mockSecureData[CREDENTIALS_KEY] = JSON.stringify({ bearer: "tok-live" });
});

describe("home dashboard (E2.1)", () => {
  it("balances byte-match the web balance sheet and never show Amount.text", async () => {
    stubHome();
    await renderRouter("app", { initialUrl: "/" });

    // Wait for the figures, not the card frame — the frame renders while the
    // report is still loading. The request is "as of today"; the report's own
    // as_of is the caption.
    expect(await screen.findByText("As of 2026-01-15")).toBeTruthy();
    const sheetUrl = new URL(
      String(mockFetch.mock.calls.find(([input]) => String(input).includes("balance-sheet"))![0]),
    );
    expect(sheetUrl.searchParams.get("as_of")).toBe(isoDate(new Date()));

    // Web's footer figures — the same strings the web report renders.
    const netWorth = within(screen.getByTestId("home-net-worth"));
    expect(netWorth.getByText(shown(sheet.net_worth, true))).toBeTruthy();
    const assets = within(screen.getByTestId("home-total-assets"));
    expect(assets.getByText(shown(sheet.assets, true))).toBeTruthy();
    const owed = within(screen.getByTestId("home-total-liabilities"));
    expect(owed.getByText(shown(sheet.liabilities_owed, true))).toBeTruthy();

    // Section totals and the top-level rows, depth-0 only (a parent's
    // display_value is the subtree total).
    const assetTotal = within(screen.getByTestId("home-section-total-ASSET"));
    expect(assetTotal.getByText(shown(amt(1_000_000)))).toBeTruthy();
    const bank = within(screen.getByTestId("home-row-acc-bank"));
    expect(bank.getByText("Bank")).toBeTruthy();
    expect(bank.getByText(shown(amt(1_000_000)))).toBeTruthy();
    expect(screen.queryByTestId("home-row-acc-checking")).toBeNull();
    expect(screen.queryByTestId("home-row-acc-savings")).toBeNull();
    const visaTotal = within(screen.getByTestId("home-section-total-LIABILITY"));
    expect(visaTotal.getByText(shown(amt(150_000)))).toBeTruthy();
    const visa = within(screen.getByTestId("home-row-acc-visa"));
    expect(visa.getByText("Visa")).toBeTruthy();
    expect(visa.getByText(shown(amt(150_000)))).toBeTruthy();

    // Fixture `Amount.text` is "999.99" everywhere — it must never render.
    expect(screen.queryAllByText(/999\.99/)).toHaveLength(0);
    // E1.2's proof that a book switch reloaded the tabs is still on screen.
    expect(screen.getByTestId("home-book-name").props.children).toBe(book.name);
  });

  it("quick actions: Add transaction opens the Add tab; Scan receipt is disabled until E4", async () => {
    stubHome();
    await renderRouter("app", { initialUrl: "/" });
    expect(await screen.findByTestId("home-quick-add")).toBeTruthy();

    expect(screen.getByTestId("home-quick-scan").props.accessibilityState).toEqual({ disabled: true });

    await actor().press(screen.getByTestId("home-quick-add"));
    expect(await screen.findByTestId("add-tab")).toBeTruthy();
  });

  it("recent transactions cover a calendar 30-day window and read like web's list", async () => {
    stubHome();
    await renderRouter("app", { initialUrl: "/" });
    expect(await screen.findByTestId("home-recent-tx-groceries")).toBeTruthy();

    const searchUrl = new URL(
      String(mockFetch.mock.calls.find(([input]) => String(input).includes("/transactions/search"))![0]),
    );
    const now = new Date();
    expect(searchUrl.searchParams.get("start")).toBe(
      isoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 30)),
    );
    expect(searchUrl.searchParams.get("end")).toBe(isoDate(now));
    expect(searchUrl.searchParams.get("limit")).toBe("10");

    const groceries = within(screen.getByTestId("home-recent-tx-groceries"));
    expect(groceries.getByText("Groceries")).toBeTruthy();
    expect(groceries.getByText("weekly shop")).toBeTruthy();
    // Gross figure: the sum of the credit legs, through formatAmount.
    expect(groceries.getByText(shown(amt(4_250), true))).toBeTruthy();

    const coffee = within(screen.getByTestId("home-recent-tx-coffee"));
    expect(coffee.getByText("coffee beans")).toBeTruthy();
    expect(coffee.getByText(shown(amt(1_200), true))).toBeTruthy();
  });

  it("an empty 30-day window says so instead of listing nothing", async () => {
    stubHome({ has_more: false, items: [], limit: 10 });
    await renderRouter("app", { initialUrl: "/" });

    expect(await screen.findByText("No transactions in the last 30 days.")).toBeTruthy();
  });

  it("shows the sync status chip (its state is E5's)", async () => {
    stubHome();
    await renderRouter("app", { initialUrl: "/" });

    const chip = await screen.findByTestId("home-sync-chip");
    expect(within(chip).getByText("Online")).toBeTruthy();
  });
});
