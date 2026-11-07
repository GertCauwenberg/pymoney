/**
 * E3.1 acceptance against the real `app/` tree (expo-router + the real
 * `RootLayout` wiring), with the wire stubbed at `fetch`:
 * - Home's "Add transaction" opens this form with today's date
 * - the balance footer reads exactly as web's: "blank leg gets …" /
 *   "balanced" / "off by …", every figure through `formatAmount` on the
 *   exact minor units (`Amount.text` is deliberately bogus in the fixtures)
 * - problems come from `validateDraft` and appear only after a submit
 *   attempt; while any remain, nothing is sent — the same messages web shows
 * - the leg picker offers postable accounts only, so a placeholder or closed
 *   account can never enter a fresh draft (web's rule, MOBILE.md E)
 * - a two-leg expense posts exact decimal strings, a client UUIDv7 `id` and
 *   an `Idempotency-Key: mobile-<uuidv7>`; a retry reuses both; the form is
 *   replaced by the new transaction's detail
 * - a server rejection shows the message verbatim and keeps every value
 * - legs can be added and removed; remove is disabled at two legs
 *
 * `renderRouter` switches jest to fake timers and keeps them on: wait with
 * `findBy*` (timer-aware) and interact via `userEvent` with `advanceTimers`.
 */
jest.mock("expo-secure-store", () => require("./harness").secureStoreMock);
jest.mock("expo-sqlite", () => require("./expoSqliteMock"));

import { screen, within } from "@testing-library/react-native";
import { renderRouter } from "expo-router/testing-library";

import { formatAmount, isoDate } from "@pymoney/core";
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

import { actor, book, handlers, json, mockFetch, resetHarness, setHandlers, signIn } from "./harness";

/** Amounts carry a bogus `text`: if it ever reaches the screen, the byte-match fails. */
function amt(minor: number, commodity_id = "eur", commodity = "EUR"): Amount {
  return { commodity_id, commodity, minor, scale: 100, text: "999.99" };
}

function account(
  id: string,
  name: string,
  path: string,
  account_class: AccountClass,
  type: AccountType,
  extra: Partial<Account> = {},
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
    ...extra,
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

function split(id: string, account_id: string, value: Amount): Split {
  return {
    id,
    account_id,
    value,
    quantity: value,
    action: "",
    memo: "",
    number: "",
    payee_id: null,
    reconcile_date: null,
    reconcile_state: "NOT_RECONCILED",
    tag_ids: [],
  };
}

function tx(id: string, payee_id: string | null, splits: Split[]): Transaction {
  return {
    id,
    date: "2026-01-10",
    payee_id,
    memo: "",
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
  account("chk", "Checking", "Assets:Checking", "ASSET", "CHECKING"),
  account("food", "Food", "Expenses:Food", "EXPENSE", "EXPENSE"),
  account("cash", "Cash", "Assets:Cash", "ASSET", "CASH"),
  account("assets", "Assets", "Assets", "ASSET", "ASSET", { placeholder: true }),
  account("old", "Old", "Expenses:Old", "EXPENSE", "EXPENSE", { closed: true }),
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
  {
    id: "pay-cash",
    name: "Corner Shop",
    address: "",
    default_account_id: null,
    match_keys: [],
    notes: "",
    revision: 1,
  },
  // Two payees whose usual category is no longer postable. The leg picker
  // filters those out, but a default account can still walk one into a draft.
  {
    id: "pay-ph",
    name: "Placeholder Payee",
    address: "",
    default_account_id: "assets",
    match_keys: [],
    notes: "",
    revision: 1,
  },
  {
    id: "pay-old",
    name: "Closed Payee",
    address: "",
    default_account_id: "old",
    match_keys: [],
    notes: "",
    revision: 1,
  },
];

const tags: Tag[] = [{ id: "tag-fun", name: "Fun", notes: "", colour: null, closed: false, revision: 1 }];

/** The saved transaction every successful POST answers with. */
const saved = tx("tx-new", "pay-cash", [
  split("sp-a", "food", amt(8_420)),
  split("sp-b", "chk", amt(-8_420)),
]);

function stubEntry(search: unknown = { has_more: false, items: [], limit: 10 }): void {
  setHandlers({
    "GET /auth/me": () => json(200, { id: "u", email: "gert@example.com", display_name: "Gert", locale: "en" }),
    "GET /books": () => json(200, [book]),
    [`GET /books/${book.id}`]: () => json(200, book),
    [`GET /books/${book.id}/accounts`]: () => json(200, accounts),
    [`GET /books/${book.id}/commodities`]: () => json(200, commodities),
    [`GET /books/${book.id}/payees`]: () => json(200, payees),
    [`GET /books/${book.id}/tags`]: () => json(200, tags),
    [`GET /books/${book.id}/transactions/search`]: () => json(200, search),
    [`POST /books/${book.id}/transactions`]: () => json(200, saved),
    [`GET /books/${book.id}/transactions/tx-new`]: () => json(200, saved),
    [`GET /books/${book.id}/transactions/tx-new/attachments`]: () => json(200, []),
  });
}

/** Every `POST /transactions`, in call order. */
function createCalls(): { body: Record<string, unknown>; key: string | undefined }[] {
  return mockFetch.mock.calls
    .filter(([input, init]) => (init?.method ?? "GET") === "POST" && String(input).endsWith("/transactions"))
    .map(([, init]) => ({
      body: JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>,
      key: (init as RequestInit).headers
        ? ((init as RequestInit).headers as Record<string, string>)["Idempotency-Key"]
        : undefined,
    }));
}

/** Open the form afresh. */
async function openEntry(): Promise<void> {
  await renderRouter("app", { initialUrl: `/${book.id}/transactions/new` });
  expect(await screen.findByTestId("transaction-entry")).toBeTruthy();
}

/** Press a leg's account picker and choose an account by id. */
async function pickLegAccount(leg: number, accountId: string): Promise<void> {
  const a = actor();
  await a.press(screen.getAllByTestId("typeahead-account")[leg]!);
  await a.press(await screen.findByTestId(`picker-option-${accountId}`));
}

/** Press the payee picker and choose a payee by id. */
async function pickPayee(payeeId: string): Promise<void> {
  const a = actor();
  await a.press(screen.getByTestId("typeahead-payee"));
  await a.press(await screen.findByTestId(`picker-option-${payeeId}`));
}

beforeEach(() => {
  resetHarness();
  signIn();
});

describe("transaction entry (E3.1)", () => {
  it("Home's Add transaction opens the form with today's date", async () => {
    stubEntry();
    await renderRouter("app", { initialUrl: "/" });
    await actor().press(await screen.findByTestId("home-quick-add"));

    expect(await screen.findByTestId("transaction-entry")).toBeTruthy();
    expect(screen.getByTestId("entry-date").props.value).toBe(isoDate(new Date()));
  });

  it("a fresh draft has two legs and the balance footer reads like web's", async () => {
    stubEntry();
    await openEntry();

    expect(screen.getAllByTestId("typeahead-account")).toHaveLength(2);
    // Nothing typed yet: two blank amounts, one of which will balance the other.
    expect(within(screen.getByTestId("entry-balance")).getByText("blank leg gets")).toBeTruthy();
    // Amount.text is "999.99" everywhere in the fixtures — it must never render.
    expect(screen.queryAllByText(/999\.99/)).toHaveLength(0);
  });

  it("the footer says balanced and off by, through formatAmount", async () => {
    stubEntry();
    await openEntry();

    await pickLegAccount(0, "food");
    await actor().type(screen.getByTestId("entry-leg-0-value"), "84.20");
    // One filled leg and one blank one: the blank leg will carry the rest.
    let balance = within(screen.getByTestId("entry-balance"));
    expect(balance.getByText("blank leg gets")).toBeTruthy();
    expect(balance.getByText(formatAmount(amt(-8_420), { locale: "en" }))).toBeTruthy();

    await pickLegAccount(1, "chk");
    await actor().type(screen.getByTestId("entry-leg-1-value"), "-84.20");
    balance = within(screen.getByTestId("entry-balance"));
    expect(balance.getByText("balanced")).toBeTruthy();

    // Two filled legs that do not sum to zero: web says "off by" and lets the
    // server refuse; the footer is the warning.
    const a = actor();
    await a.clear(screen.getByTestId("entry-leg-1-value"));
    await a.type(screen.getByTestId("entry-leg-1-value"), "-1.00");
    balance = within(screen.getByTestId("entry-balance"));
    expect(balance.getByText("off by")).toBeTruthy();
    expect(balance.getByText(formatAmount(amt(8_320), { locale: "en" }))).toBeTruthy();
  });

  it("problems stay hidden until the first submit attempt", async () => {
    stubEntry();
    await openEntry();

    // A fresh draft has two legs without accounts — problems, but not shown yet.
    expect(screen.queryByText("Choose an account.")).toBeNull();
    await actor().press(screen.getByTestId("entry-submit"));
    expect(screen.getAllByText("Choose an account.")).toHaveLength(2);
    expect(createCalls()).toHaveLength(0);
  });

  it("two blank amounts are blocked with validateDraft's message and nothing is sent", async () => {
    stubEntry();
    await openEntry();

    await pickLegAccount(0, "food");
    await pickLegAccount(1, "chk");
    await actor().press(screen.getByTestId("entry-submit"));

    expect(screen.getByText("Only one leg may be left blank to balance the entry.")).toBeTruthy();
    expect(createCalls()).toHaveLength(0);
  });

  it("a malformed amount is blocked with the currency's message", async () => {
    stubEntry();
    await openEntry();

    await pickLegAccount(0, "food");
    await actor().type(screen.getByTestId("entry-leg-0-value"), "8x.00");
    await pickLegAccount(1, "chk");
    await actor().type(screen.getByTestId("entry-leg-1-value"), "-8x.00");
    await actor().press(screen.getByTestId("entry-submit"));

    expect(screen.getAllByText("Not an amount in EUR (up to 2 decimals).")).toHaveLength(2);
    expect(createCalls()).toHaveLength(0);
  });

  it("the leg picker offers postable accounts only — a placeholder or closed account cannot enter the draft", async () => {
    stubEntry();
    await openEntry();

    const a = actor();
    await a.press(screen.getAllByTestId("typeahead-account")[0]!);
    expect(await screen.findByTestId("picker-option-chk")).toBeTruthy();
    expect(screen.queryByTestId("picker-option-assets")).toBeNull();
    expect(screen.queryByTestId("picker-option-old")).toBeNull();
  });

  it("a placeholder account that still reaches the draft is blocked with validateDraft's message", async () => {
    stubEntry();
    await openEntry();

    // The payee's usual category is a placeholder: the picker would never
    // offer it, but the prefill writes it, and the form must then refuse it.
    await pickPayee("pay-ph");
    await screen.findByText("Assets");
    await actor().press(screen.getByTestId("entry-submit"));

    expect(screen.getByText("Assets is a placeholder and takes no postings.")).toBeTruthy();
    expect(createCalls()).toHaveLength(0);
  });

  it("a closed account that still reaches the draft is blocked with validateDraft's message", async () => {
    stubEntry();
    await openEntry();

    await pickPayee("pay-old");
    await screen.findByText("Expenses:Old");
    await actor().press(screen.getByTestId("entry-submit"));

    expect(screen.getByText("Expenses:Old is closed.")).toBeTruthy();
    expect(createCalls()).toHaveLength(0);
  });

  it("an entry whose filled legs do not sum to zero is sent — web has no client-side message for it", async () => {
    stubEntry();
    handlers[`POST /books/${book.id}/transactions`] = () =>
      json(422, { error: { type: "unbalanced", message: "Legs do not sum to zero.", status: 422 } });
    await openEntry();

    await pickLegAccount(0, "food");
    await actor().type(screen.getByTestId("entry-leg-0-value"), "84.20");
    await pickLegAccount(1, "chk");
    await actor().type(screen.getByTestId("entry-leg-1-value"), "-1.00");
    await actor().press(screen.getByTestId("entry-submit"));

    // The footer has been saying "off by 83.20"; the request still goes out
    // and the server's refusal is the message, verbatim.
    expect(createCalls()).toHaveLength(1);
    expect(await screen.findByText("Legs do not sum to zero.")).toBeTruthy();
  });

  it("a two-leg expense posts exact decimals with a client UUIDv7 and an Idempotency-Key, and lands on the detail", async () => {
    stubEntry();
    await openEntry();

    await pickPayee("pay-cash");
    await pickLegAccount(0, "food");
    await actor().type(screen.getByTestId("entry-leg-0-value"), "84.20");
    await pickLegAccount(1, "chk");
    await actor().type(screen.getByTestId("entry-memo"), "weekly shop");
    await actor().press(screen.getByTestId("entry-submit"));

    // Replaced by the detail of what was recorded.
    expect(await screen.findByTestId("transaction-detail")).toBeTruthy();

    const calls = createCalls();
    expect(calls).toHaveLength(1);
    const body = calls[0]!.body as {
      date: string;
      memo: string;
      payee_id: string;
      id: string;
      legs: { account_id: string; value: string | null; quantity: string | null }[];
    };
    expect(body.date).toBe(isoDate(new Date()));
    expect(body.memo).toBe("weekly shop");
    expect(body.payee_id).toBe("pay-cash");
    // Exact decimal strings, never a float: the residual leg is null, not "".
    expect(body.legs.map((l) => ({ account_id: l.account_id, value: l.value, quantity: l.quantity }))).toEqual([
      { account_id: "food", value: "84.20", quantity: null },
      { account_id: "chk", value: null, quantity: null },
    ]);
    expect(body.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(calls[0]!.key).toMatch(/^mobile-[0-9a-f]{8}-/);
  });

  it("a retry after a failed POST reuses the same id and Idempotency-Key", async () => {
    stubEntry();
    let attempt = 0;
    handlers[`POST /books/${book.id}/transactions`] = () => {
      attempt += 1;
      return attempt === 1
        ? json(422, { error: { type: "unbalanced", message: "Legs do not sum to zero.", status: 422 } })
        : json(200, saved);
    };

    await openEntry();
    await pickLegAccount(0, "food");
    await actor().type(screen.getByTestId("entry-leg-0-value"), "84.20");
    await pickLegAccount(1, "chk");
    await actor().type(screen.getByTestId("entry-leg-1-value"), "-84.20");

    await actor().press(screen.getByTestId("entry-submit"));
    // The server's message, verbatim, and every value still on the form.
    expect(await screen.findByText("Legs do not sum to zero.")).toBeTruthy();
    expect(screen.getByTestId("entry-leg-0-value").props.value).toBe("84.20");

    await actor().press(screen.getByTestId("entry-submit"));
    expect(await screen.findByTestId("transaction-detail")).toBeTruthy();

    const calls = createCalls();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.body.id).toBe(calls[0]!.body.id);
    expect(calls[1]!.key).toBe(calls[0]!.key);
  });

  it("a third leg can be added and removed; remove is disabled at two legs", async () => {
    stubEntry();
    await openEntry();

    const a = actor();
    expect(screen.getByTestId("entry-remove-0").props.accessibilityState).toEqual({ disabled: true });
    expect(screen.getByTestId("entry-remove-1").props.accessibilityState).toEqual({ disabled: true });

    await a.press(screen.getByTestId("entry-add-leg"));
    expect(screen.getAllByTestId("typeahead-account")).toHaveLength(3);
    expect(screen.getByTestId("entry-remove-2").props.accessibilityState).toEqual({ disabled: false });

    await a.press(screen.getByTestId("entry-remove-2"));
    expect(screen.getAllByTestId("typeahead-account")).toHaveLength(2);
    expect(screen.getByTestId("entry-remove-0").props.accessibilityState).toEqual({ disabled: true });
  });

  it("picking a payee fills only the blanks: the category and the amount of its last transaction", async () => {
    // The last transaction with this payee: 42.50 out of Checking into Food.
    stubEntry({
      has_more: false,
      limit: 10,
      items: [tx("tx-old", "pay-gro", [split("sp-1", "chk", amt(-4_250)), split("sp-2", "food", amt(4_250))])],
    });
    await openEntry();

    await pickPayee("pay-gro");

    // The category leg takes the payee's default account; the amount follows
    // that account's own split of the last transaction (+42.50 into Food), so
    // the sign is the account's sign, not a cross-account copy.
    expect(await screen.findByDisplayValue("42.50")).toBeTruthy();
    expect(within(screen.getAllByTestId("typeahead-account")[1]!).getByText("Expenses:Food")).toBeTruthy();
    expect(screen.getByTestId("entry-leg-1-value").props.value).toBe("42.50");
    // Leg 0 is untouched: no account, no amount.
    expect(screen.getAllByTestId("typeahead-account")[0]!.props.accessibilityValue).toEqual({ text: "" });
    expect(screen.getByTestId("entry-leg-0-value").props.value).toBe("");
  });

  it("a prefill never overwrites an amount the user typed", async () => {
    stubEntry({
      has_more: false,
      limit: 10,
      items: [tx("tx-old", "pay-gro", [split("sp-1", "chk", amt(-4_250)), split("sp-2", "food", amt(4_250))])],
    });
    await openEntry();

    // A half-filled form: the second leg has an amount but no account yet.
    await actor().type(screen.getByTestId("entry-leg-1-value"), "1.00");
    await pickPayee("pay-gro");

    // The account is still blank and gets filled; the typed amount stays.
    await screen.findByText("Expenses:Food");
    expect(screen.getByTestId("entry-leg-1-value").props.value).toBe("1.00");
  });

  it("clearing the payee re-arms the prefill", async () => {
    stubEntry({
      has_more: false,
      limit: 10,
      items: [tx("tx-old", "pay-gro", [split("sp-1", "chk", amt(-4_250)), split("sp-2", "food", amt(4_250))])],
    });
    await openEntry();

    await pickPayee("pay-gro");
    expect(await screen.findByDisplayValue("42.50")).toBeTruthy();

    // The user wipes the amount and changes their mind about the payee: a
    // second pick of the same payee fills the blanks again.
    const a = actor();
    await a.clear(screen.getByTestId("entry-leg-1-value"));
    await a.press(screen.getByTestId("typeahead-payee-clear"));
    await pickPayee("pay-gro");

    expect(await screen.findByDisplayValue("42.50")).toBeTruthy();
  });
});
