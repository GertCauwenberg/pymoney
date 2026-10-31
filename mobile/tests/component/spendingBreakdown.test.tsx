/**
 * E2.2 acceptance against the real `app/` tree (expo-router + the real
 * `RootLayout` wiring), with the wire stubbed at `fetch`:
 * - "gas, last 30 days" in ≤3 taps: Spending tab → period chip → category
 * - totals match the web report: the same `useIncomeStatement` figures
 *   through `categorySlices` (web's expense-pie engine), asserted against
 *   strings computed with the same core calls the web pie uses
 * - the drill-down lists exactly what web search returns for account_id +
 *   include_children + the selected dates
 * - slivers under 2% fold into a non-tappable "Other" row, as the pie folds
 *   them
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

import { categorySlices, formatAmount, isoDate, sumAmounts } from "@pymoney/core";
import type {
  Account,
  AccountClass,
  AccountType,
  Amount,
  IncomeStatement,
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

function account(id: string, name: string, path: string): Account {
  return {
    id,
    name,
    path,
    account_class: "EXPENSE" as AccountClass,
    type: "EXPENSE" as AccountType,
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

function row(account_id: string, path: string, own: number): ReportRow {
  return {
    account_id,
    path,
    depth: 0,
    display_value: amt(own),
    own_value: amt(own),
    value: amt(own),
    qty: [],
  };
}

const accounts = [
  account("acc-groceries", "Groceries", "Expenses:Groceries"),
  account("acc-gas", "Gas", "Expenses:Gas"),
  account("acc-auto", "Auto", "Expenses:Auto"),
  account("acc-bus", "Bus", "Expenses:Bus"),
  account("acc-books", "Books", "Expenses:Books"),
];

// Shares of 211,200: Groceries 57%, Gas 28%, Auto 14%; Bus (0.5%) and Books
// (0.1%) are both under the pie's 2% fold and gather into "Other" (1,200).
const statement: IncomeStatement = {
  start: "2026-01-01",
  end: "2026-01-31",
  target: "EUR",
  conversions: [],
  unpriced: [],
  savings_rate: null,
  income: amt(-300_000),
  income_earned: amt(300_000),
  expenses: amt(211_200),
  net: amt(88_800),
  rows: [
    row("acc-groceries", "Expenses:Groceries", 120_000),
    row("acc-gas", "Expenses:Gas", 60_000),
    row("acc-auto", "Expenses:Auto", 30_000),
    row("acc-bus", "Expenses:Bus", 1_000),
    row("acc-books", "Expenses:Books", 200),
  ],
};

const payees: Payee[] = [
  {
    id: "pay-station",
    name: "Fuel Station",
    address: "",
    default_account_id: null,
    match_keys: [],
    notes: "",
    revision: 1,
  },
];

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

const txFuel = tx("tx-fuel", "2026-01-12", "pay-station", "full tank", [
  split("sp-1", "acc-gas", -5_500),
  split("sp-2", "acc-auto", 5_500),
]);
const txFuel2 = tx("tx-fuel-2", "2026-01-04", "pay-station", "jerry can", [
  split("sp-3", "acc-gas", -1_200),
  split("sp-4", "acc-auto", 1_200),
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

function stubSpending(
  search: unknown = { has_more: false, items: [txFuel, txFuel2], limit: 200 },
) {
  mockHandlers = {
    "GET /auth/me": () => json(200, user),
    "GET /books": () => json(200, [book]),
    [`GET /books/${book.id}`]: () => json(200, book),
    [`GET /books/${book.id}/accounts`]: () => json(200, accounts),
    [`GET /books/${book.id}/reports/income-statement`]: () => json(200, statement),
    [`GET /books/${book.id}/transactions/search`]: () => json(200, search),
    [`GET /books/${book.id}/payees`]: () => json(200, payees),
  };
}

/** What the web expense pie shows for the same figure: `formatAmount`, en locale. */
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

describe("spending by category (E2.2)", () => {
  it("category figures and the total match the web expense pie, never Amount.text", async () => {
    stubSpending();
    await renderRouter("app", { initialUrl: "/" });
    await actor().press(await screen.findByText("Spending"));

    // The web pie's own engine over the same rows — the expected strings.
    const slices = categorySlices(statement.rows, accounts, "EXPENSE", "Other");
    expect(slices.map((s) => s.label)).toEqual(["Groceries", "Gas", "Auto", "Other"]);

    const seed = statement.rows[0]!.own_value;
    const byRow = new Map(statement.rows.map((r) => [r.account_id, r]));
    for (const slice of slices) {
      const amount: Amount = slice.accountId
        ? { ...byRow.get(slice.accountId)!.own_value, minor: slice.minor }
        : { ...seed, minor: slice.minor };
      const testId = slice.accountId ? `category-row-${slice.accountId}` : "category-row-other";
      const rowEl = await screen.findByTestId(testId);
      expect(within(rowEl).getByText(shown(amount, true))).toBeTruthy();
    }

    // The total is the sum of the shown slices, as the pie adds it up.
    const total = sumAmounts(
      slices.map((s) => ({ ...seed, minor: s.minor })),
    )!;
    const totalRow = within(screen.getByTestId("category-total"));
    expect(totalRow.getByText(shown(total, true))).toBeTruthy();

    // Folded slivers stay folded: no rows for them, "Other" is not a category.
    expect(screen.queryByTestId("category-row-acc-bus")).toBeNull();
    expect(screen.queryByTestId("category-row-acc-books")).toBeNull();
    // Fixture `Amount.text` is "999.99" everywhere — it must never render.
    expect(screen.queryAllByText(/999\.99/)).toHaveLength(0);
  });

  it("gas, last 30 days: three taps from Home to the drilled-in register", async () => {
    stubSpending();
    await renderRouter("app", { initialUrl: "/" });

    // Tap 1: the Spending tab. Tap 2: the period. Tap 3: the category.
    const a = actor();
    await a.press(await screen.findByText("Spending"));
    await a.press(await screen.findByTestId("period-chip-last-30-days"));
    await a.press(await screen.findByTestId("category-row-acc-gas"));

    expect(await screen.findByTestId("category-transactions")).toBeTruthy();

    // Exactly the web search criteria: account + subtree + the chip's dates.
    // (Home's own recent list also searches — pick the drilled-in call.)
    const searchUrl = new URL(
      String(mockFetch.mock.calls.find(([input]) => String(input).includes("account_id=acc-gas"))![0]),
    );
    const now = new Date();
    expect(searchUrl.searchParams.get("account_id")).toBe("acc-gas");
    expect(searchUrl.searchParams.get("include_children")).toBe("true");
    expect(searchUrl.searchParams.get("start")).toBe(
      isoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 30)),
    );
    expect(searchUrl.searchParams.get("end")).toBe(isoDate(now));
    expect(searchUrl.searchParams.get("limit")).toBe("200");

    // The rows are the search result, with web's gross figures.
    expect(await screen.findByText("2 transactions match.")).toBeTruthy();
    const fuel = within(screen.getByTestId("category-tx-tx-fuel"));
    expect(fuel.getByText("Fuel Station")).toBeTruthy();
    expect(fuel.getByText("full tank")).toBeTruthy();
    expect(fuel.getByText(shown(amt(5_500), true))).toBeTruthy();
    expect(screen.getByTestId("category-tx-tx-fuel-2")).toBeTruthy();
  });

  it("a truncated drill-down says so instead of counting a cut-short list", async () => {
    stubSpending({ has_more: true, items: [txFuel, txFuel2], limit: 200 });
    await renderRouter("app", { initialUrl: "/" });
    const a = actor();
    await a.press(await screen.findByText("Spending"));
    await a.press(await screen.findByTestId("period-chip-last-30-days"));
    await a.press(await screen.findByTestId("category-row-acc-gas"));

    // Web's own truncation line, verbatim — has_more outranks the count.
    expect(
      await screen.findByText("More than 2 transactions match; showing the newest. Narrow the search."),
    ).toBeTruthy();
    expect(screen.queryByText("2 transactions match.")).toBeNull();
  });

  it("a custom range is typed in and narrows both reports", async () => {
    stubSpending();
    await renderRouter("app", { initialUrl: "/" });
    const a = actor();
    await a.press(await screen.findByText("Spending"));
    await a.press(await screen.findByTestId("period-chip-custom"));

    // The fields start on the current range: clear them before typing.
    const from = await screen.findByTestId("custom-start");
    await a.clear(from);
    await a.type(from, "2026-03-01");
    const to = await screen.findByTestId("custom-end");
    await a.clear(to);
    await a.type(to, "2026-03-31");
    expect(await screen.findByTestId("category-breakdown")).toBeTruthy();

    // The last request carries the finished range (typing narrows along the way).
    const statementUrl = new URL(
      String(
        mockFetch.mock.calls
          .filter(([input]) => String(input).includes("income-statement"))
          .map(([input]) => String(input))
          .pop()!,
      ),
    );
    expect(statementUrl.searchParams.get("start")).toBe("2026-03-01");
    expect(statementUrl.searchParams.get("end")).toBe("2026-03-31");
  });

  it("an impossible custom range is refused, not sent", async () => {
    stubSpending();
    await renderRouter("app", { initialUrl: "/" });
    const a = actor();
    await a.press(await screen.findByText("Spending"));
    await a.press(await screen.findByTestId("period-chip-custom"));
    const from = await screen.findByTestId("custom-start");
    await a.clear(from);
    await a.type(from, "2026-03-31");
    const to = await screen.findByTestId("custom-end");
    await a.clear(to);
    await a.type(to, "2026-03-01");

    expect(await screen.findByText("The period ends before it starts.")).toBeTruthy();
    // No request may carry the impossible pair.
    const statementUrls = mockFetch.mock.calls
      .filter(([input]) => String(input).includes("income-statement"))
      .map(([input]) => new URL(String(input)));
    expect(statementUrls.some((u) => u.searchParams.get("end") === "2026-03-01")).toBe(false);
  });

  it("a period with no spending says so", async () => {
    stubSpending();
    mockHandlers[`GET /books/${book.id}/reports/income-statement`] = () =>
      json(200, { ...statement, rows: [] });
    await renderRouter("app", { initialUrl: "/" });
    await actor().press(await screen.findByText("Spending"));

    expect(await screen.findByText("Nothing to show for this period.")).toBeTruthy();
  });
});
