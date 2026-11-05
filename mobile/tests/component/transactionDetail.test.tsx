/**
 * E2.4 acceptance against the real `app/` tree (expo-router + the real
 * `RootLayout` wiring), with the wire stubbed at `fetch`:
 * - the deep link `/{bookId}/transactions/{id}` shows the facts web's detail
 *   shows: date, number, memo, payee
 * - every split leg as stored: debits positive, credits negative — the one
 *   place web does not hide the signs behind natural signs
 * - the leg sums match web detail: the sum of `value.minor` in the
 *   transaction's currency, labelled "Balanced" / "Out of balance by" and
 *   shown with the commodity, computed with the very same core calls web uses
 * - a foreign leg also shows its stored quantity, in its own commodity
 * - attachments are listed read-only until E4 (no add/remove offered)
 * - Edit and Delete are on screen but disabled until E3.2
 * - every figure goes through `formatAmount` — fixture `Amount.text` is
 *   deliberately bogus and must never reach the screen
 *
 * `renderRouter` switches jest to fake timers and keeps them on: wait with
 * `findBy*` (timer-aware) and interact via `userEvent` with `advanceTimers`.
 */
jest.mock("expo-secure-store", () => require("./harness").secureStoreMock);
jest.mock("expo-sqlite", () => require("./expoSqliteMock"));

import { screen, within } from "@testing-library/react-native";
import { renderRouter } from "expo-router/testing-library";

import { formatAmount } from "@pymoney/core";
import type { Account, AccountClass, AccountType, Amount, Attachment, Payee, Split, Transaction } from "@pymoney/core";

import { actor, book, handlers, json, resetHarness, setHandlers, signIn, stubBooks, user } from "./harness";

/** Amounts carry a bogus `text`: if it ever reaches the screen, the byte-match fails. */
function amt(minor: number): Amount {
  return { commodity_id: "eur", commodity: "EUR", minor, scale: 100, text: "999.99" };
}

function usdAmt(minor: number): Amount {
  return { commodity_id: "usd", commodity: "USD", minor, scale: 100, text: "999.99" };
}

function account(id: string, name: string, path: string): Account {
  return {
    id,
    name,
    path,
    account_class: "ASSET" as AccountClass,
    type: "CHECKING" as AccountType,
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

const accounts = [
  account("chk", "Checking", "Assets:Checking"),
  account("food", "Food", "Expenses:Food"),
  account("wallet", "Dollar Wallet", "Assets:Dollar Wallet"),
];

const payees: Payee[] = [
  {
    id: "pay-acme",
    name: "Acme Payroll",
    address: "",
    default_account_id: null,
    match_keys: [],
    notes: "",
    revision: 1,
  },
];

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
    payee_id: "pay-acme",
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

function attachment(extra: Partial<Attachment> = {}): Attachment {
  return {
    id: "at-1",
    transaction_id: "tx-1",
    filename: "receipt.png",
    content_type: "image/png",
    byte_size: 2048,
    sha256: "0".repeat(64),
    uploaded_by: "gert@example.com",
    uploaded_at: "2026-02-02T10:00:00Z",
    ...extra,
  };
}

/** Balanced: the register's own currency, no foreign figures. */
const txTwoLegs = tx([split("sp-1", "chk", -8_420, { memo: "card payment" }), split("sp-2", "food", 8_420)]);

/** One leg booked in another commodity than the transaction's currency. */
const txForeign = tx([split("sp-1", "chk", -10_000), split("sp-2", "wallet", 10_000, { quantity: usdAmt(10_850) })]);

/** Crafted out-of-balance legs, to exercise web's difference line. */
const txSkewed = tx([split("sp-1", "chk", -8_420), split("sp-2", "food", 8_000)]);

function stubDetail(): void {
  setHandlers({
    "GET /auth/me": () => json(200, user),
    "GET /books": () => json(200, [book]),
    [`GET /books/${book.id}`]: () => json(200, book),
    [`GET /books/${book.id}/accounts`]: () => json(200, accounts),
    [`GET /books/${book.id}/payees`]: () => json(200, payees),
    [`GET /books/${book.id}/transactions/tx-1`]: () => json(200, txTwoLegs),
    [`GET /books/${book.id}/transactions/tx-1/attachments`]: () => json(200, []),
  });
}

/** What the web detail shows for the same figure: `formatAmount`, en locale. */
function shown(amount: Amount, withCommodity = false): string {
  return formatAmount(amount, { locale: "en", withCommodity });
}

/** Web's footer figure: the sum of the stored `value.minor`, in the transaction's currency. */
function sumShown(splits: readonly Split[]): string {
  const sum = splits.reduce((acc, s) => acc + s.value.minor, 0);
  return shown({ ...splits[0]!.value, minor: sum }, true);
}

beforeEach(() => {
  resetHarness();
  signIn();
});

describe("transaction detail (E2.4)", () => {
  it("the deep link shows the facts and every leg as stored, and the leg sums match web detail", async () => {
    stubDetail();
    await renderRouter("app", { initialUrl: `/${book.id}/transactions/tx-1` });

    const facts = within(await screen.findByTestId("transaction-facts"));
    expect(facts.getByText("2026-02-01")).toBeTruthy();
    expect(facts.getByText("INV-1")).toBeTruthy();
    expect(facts.getByText("weekly shop")).toBeTruthy();
    expect(facts.getByText("Acme Payroll")).toBeTruthy();

    const leg1 = within(screen.getByTestId("transaction-leg-sp-1"));
    expect(leg1.getByText("Assets:Checking")).toBeTruthy();
    // As stored: the credit keeps its minus sign (web's detail rule).
    expect(leg1.getByText(shown(amt(-8_420), true))).toBeTruthy();
    expect(leg1.getByText("card payment")).toBeTruthy();

    const leg2 = within(screen.getByTestId("transaction-leg-sp-2"));
    expect(leg2.getByText("Expenses:Food")).toBeTruthy();
    expect(leg2.getByText(shown(amt(8_420), true))).toBeTruthy();

    // Web's footer, byte-identical: the `value.minor` sum in the transaction's
    // currency, computed here with the very same core call web uses.
    const sumRow = within(screen.getByTestId("transaction-sum"));
    expect(sumRow.getByText("Balanced")).toBeTruthy();
    expect(sumRow.getByText(sumShown(txTwoLegs.splits))).toBeTruthy();

    // Fixture `Amount.text` is "999.99" everywhere — it must never render.
    expect(screen.queryAllByText(/999\.99/)).toHaveLength(0);
  });

  it("a bare transaction shows the blanks web shows: no payee, no memo, no number", async () => {
    stubDetail();
    const bare = tx([split("sp-1", "chk", -8_420)], { payee_id: null, memo: "", number: "" });
    handlers[`GET /books/${book.id}/transactions/tx-1`] = () => json(200, bare);
    await renderRouter("app", { initialUrl: `/${book.id}/transactions/tx-1` });

    // Heading falls back like web: memo first, else a plain "Transaction".
    expect((await screen.findByTestId("transaction-heading")).props.children).toBe("Transaction");

    const facts = within(screen.getByTestId("transaction-facts"));
    expect(facts.getByText("Payee")).toBeTruthy();
    expect(facts.getByText("Memo")).toBeTruthy();
    expect(facts.getByText("Number")).toBeTruthy();
    // Web's blank marker, three times over.
    expect(facts.queryAllByText("—")).toHaveLength(3);
  });

  it("a foreign leg shows its stored quantity in its own commodity", async () => {
    stubDetail();
    handlers[`GET /books/${book.id}/transactions/tx-1`] = () => json(200, txForeign);
    await renderRouter("app", { initialUrl: `/${book.id}/transactions/tx-1` });

    const leg2 = within(await screen.findByTestId("transaction-leg-sp-2"));
    expect(leg2.getByText(shown(amt(10_000), true))).toBeTruthy();
    expect(leg2.getByText(shown(usdAmt(10_850), true))).toBeTruthy();

    // A leg in the transaction's own currency carries no separate quantity.
    const leg1 = within(screen.getByTestId("transaction-leg-sp-1"));
    expect(leg1.queryAllByText(/USD/)).toHaveLength(0);
  });

  it("legs that do not sum to zero say so, with the difference", async () => {
    stubDetail();
    handlers[`GET /books/${book.id}/transactions/tx-1`] = () => json(200, txSkewed);
    await renderRouter("app", { initialUrl: `/${book.id}/transactions/tx-1` });

    const sumRow = within(await screen.findByTestId("transaction-sum"));
    expect(sumRow.getByText("Out of balance by")).toBeTruthy();
    expect(sumRow.getByText(sumShown(txSkewed.splits))).toBeTruthy();
  });

  it("lists attachments read-only until E4", async () => {
    stubDetail();
    handlers[`GET /books/${book.id}/transactions/tx-1/attachments`] = () => json(200, [attachment()]);
    await renderRouter("app", { initialUrl: `/${book.id}/transactions/tx-1` });

    const section = within(await screen.findByTestId("transaction-attachments"));
    expect(section.getByText("receipt.png")).toBeTruthy();
    // Nothing to add or remove them with, until E4.
    expect(section.queryAllByRole("button")).toHaveLength(0);
  });

  it("a transaction without attachments says so", async () => {
    stubDetail();
    await renderRouter("app", { initialUrl: `/${book.id}/transactions/tx-1` });

    const section = within(await screen.findByTestId("transaction-attachments"));
    expect(section.getByText("No receipts or invoices attached yet.")).toBeTruthy();
  });

  it("offers Edit and Delete but keeps them disabled until E3.2", async () => {
    stubDetail();
    await renderRouter("app", { initialUrl: `/${book.id}/transactions/tx-1` });

    expect((await screen.findByTestId("transaction-edit")).props.accessibilityState).toEqual({ disabled: true });
    expect(screen.getByTestId("transaction-delete").props.accessibilityState).toEqual({ disabled: true });
  });

  it("a transaction in flight shows the loading state", async () => {
    stubDetail();
    handlers[`GET /books/${book.id}/transactions/tx-1`] = () => new Promise(() => undefined) as never;
    await renderRouter("app", { initialUrl: `/${book.id}/transactions/tx-1` });

    expect(await screen.findByText("Loading the transaction…")).toBeTruthy();
  });

  it("the server's refusal is shown verbatim", async () => {
    stubDetail();
    handlers[`GET /books/${book.id}/transactions/tx-1`] = () =>
      json(422, { detail: "The transaction is locked." });
    await renderRouter("app", { initialUrl: `/${book.id}/transactions/tx-1` });

    expect(await screen.findByText("The transaction is locked.")).toBeTruthy();
  });
});

describe("rows open the detail (E2.4)", () => {
  it("a search result row opens the transaction", async () => {
    stubDetail();
    handlers[`GET /books/${book.id}/tags`] = () => json(200, []);
    handlers[`GET /books/${book.id}/transactions/search`] = () =>
      json(200, { has_more: false, items: [txTwoLegs], limit: 200 });
    await renderRouter("app", { initialUrl: `/${book.id}/search?q=shop` });

    await actor().press(await screen.findByTestId("search-tx-tx-1"));
    expect(await screen.findByTestId("transaction-detail")).toBeTruthy();
    expect(within(await screen.findByTestId("transaction-facts")).getByText("Acme Payroll")).toBeTruthy();
  });

  it("a recent row on the dashboard opens the transaction", async () => {
    stubBooks([book]);
    handlers[`GET /books/${book.id}/payees`] = () => json(200, payees);
    handlers[`GET /books/${book.id}/transactions/search`] = () =>
      json(200, { has_more: false, items: [txTwoLegs], limit: 10 });
    handlers[`GET /books/${book.id}/transactions/tx-1`] = () => json(200, txTwoLegs);
    handlers[`GET /books/${book.id}/transactions/tx-1/attachments`] = () => json(200, []);
    await renderRouter("app", { initialUrl: "/" });

    await actor().press(await screen.findByTestId("home-recent-tx-1"));
    expect(await screen.findByTestId("transaction-detail")).toBeTruthy();
    expect(within(await screen.findByTestId("transaction-facts")).getByText("Acme Payroll")).toBeTruthy();
  });
});
