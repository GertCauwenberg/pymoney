/**
 * E2.3 acceptance against the real `app/` tree (expo-router + the real
 * `RootLayout` wiring), with the wire stubbed at `fetch`:
 * - every criterion settable, and the request for identical criteria is the
 *   one web's SearchPage sends (same cleaning, same names, limit 200)
 * - `q` is labelled honestly "Memo or number" — it does not search payee or
 *   account names, and the field does not pretend otherwise
 * - filter state is shareable: a link's params run the search untouched
 * - empty / loading / error states; web's verbatim summary lines, including
 *   the has_more truncation one
 * - problems (bad amount, reversed range, impossible period) show web's
 *   messages and are never sent
 * - Clear wipes every criterion through the URL params
 *
 * `renderRouter` switches jest to fake timers and keeps them on: wait with
 * `findBy*` (timer-aware) and interact via `userEvent` with `advanceTimers`.
 * A `Switch` is toggled with `fireEvent(…, "valueChange")` — `userEvent.press`
 * does not reach `onValueChange`.
 */
jest.mock("expo-secure-store", () => require("./harness").secureStoreMock);
jest.mock("expo-sqlite", () => require("./expoSqliteMock"));

// jest-expo renders through react-test-renderer; RNTL v14's `act` does not
// flush timer-driven state against it (the known v14 mismatch — see
// entityPicker's comment). A pick inside a sheet feeds `router.setParams` and
// expo-router's routing queue then drains outside that act: three
// "not configured to support act" console.errors on the picker test are that
// known mismatch, not a defect.
import { fireEvent, screen, within } from "@testing-library/react-native";
import { renderRouter } from "expo-router/testing-library";

import { formatAmount } from "@pymoney/core";
import type {
  Account,
  AccountClass,
  AccountType,
  Amount,
  Payee,
  Split,
  Tag,
  Transaction,
} from "@pymoney/core";

import {
  actor,
  book,
  handlers,
  json,
  mockFetch,
  resetHarness,
  setHandlers,
  signIn,
  user,
} from "./harness";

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

const accounts = [
  account("acc-gas", "Gas", "Expenses:Auto:Gas"),
  account("acc-auto", "Auto", "Expenses:Auto"),
];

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

const tags: Tag[] = [{ id: "tag-car", name: "car", notes: "", colour: null, closed: false, revision: 1 }];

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

function stubSearch(search: unknown = { has_more: false, items: [txFuel, txFuel2], limit: 200 }) {
  setHandlers({
    "GET /auth/me": () => json(200, user),
    "GET /books": () => json(200, [book]),
    [`GET /books/${book.id}`]: () => json(200, book),
    [`GET /books/${book.id}/accounts`]: () => json(200, accounts),
    [`GET /books/${book.id}/payees`]: () => json(200, payees),
    [`GET /books/${book.id}/tags`]: () => json(200, tags),
    [`GET /books/${book.id}/transactions/search`]: () => json(200, search),
  });
}

/** Every search request the screen made, in order. */
function searchUrls(): URL[] {
  return mockFetch.mock.calls
    .filter(([input]) => String(input).includes("/transactions/search"))
    .map(([input]) => new URL(String(input)));
}

/** What the web search list shows for the same figure: `formatAmount`, en locale. */
function shown(amount: Amount, withCommodity = false): string {
  return formatAmount(amount, { locale: "en", withCommodity });
}

async function openPicker(kind: "account" | "payee" | "tag", optionId: string): Promise<void> {
  const a = actor();
  await a.press(await screen.findByTestId(`typeahead-${kind}`));
  await a.press(await screen.findByTestId(`picker-option-${optionId}`));
}

beforeEach(() => {
  resetHarness();
  signIn();
});

describe("transaction search (E2.3)", () => {
  it("every criterion is settable and narrows the request exactly as web sends it", async () => {
    stubSearch();
    await renderRouter("app", { initialUrl: `/${book.id}/search` });
    const a = actor();

    await a.type(await screen.findByTestId("search-q"), "full tank");
    await a.type(screen.getByTestId("search-amount"), "84,20");
    await a.type(screen.getByTestId("search-min"), "1,00");
    await a.type(screen.getByTestId("search-max"), "100");
    await a.type(screen.getByTestId("search-start"), "2026-01-01");
    await a.type(screen.getByTestId("search-end"), "2026-01-31");
    await openPicker("account", "acc-gas");
    fireEvent(screen.getByTestId("search-children"), "valueChange", true);
    await openPicker("payee", "pay-station");
    await openPicker("tag", "tag-car");

    const url = searchUrls().pop()!;
    expect(url.searchParams.get("q")).toBe("full tank");
    expect(url.searchParams.get("amount")).toBe("84.20");
    expect(url.searchParams.get("amount_min")).toBe("1.00");
    expect(url.searchParams.get("amount_max")).toBe("100");
    expect(url.searchParams.get("start")).toBe("2026-01-01");
    expect(url.searchParams.get("end")).toBe("2026-01-31");
    expect(url.searchParams.get("account_id")).toBe("acc-gas");
    expect(url.searchParams.get("include_children")).toBe("true");
    expect(url.searchParams.get("payee_id")).toBe("pay-station");
    expect(url.searchParams.get("tag_id")).toBe("tag-car");
    expect(url.searchParams.get("limit")).toBe("200");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      q: "full tank",
      amount: "84.20",
      amount_min: "1.00",
      amount_max: "100",
      start: "2026-01-01",
      end: "2026-01-31",
      account_id: "acc-gas",
      include_children: "true",
      payee_id: "pay-station",
      tag_id: "tag-car",
      limit: "200",
    });
  }, 30_000);

  it("results are web's search list: summary line, rows, gross figures — never Amount.text", async () => {
    stubSearch();
    await renderRouter("app", { initialUrl: `/${book.id}/search?q=tank` });

    expect(await screen.findByText("2 transactions match.")).toBeTruthy();
    const fuel = within(screen.getByTestId("search-tx-tx-fuel"));
    expect(fuel.getByText("Fuel Station")).toBeTruthy();
    expect(fuel.getByText("full tank")).toBeTruthy();
    expect(fuel.getByText(shown(amt(5_500), true))).toBeTruthy();
    expect(screen.getByTestId("search-tx-tx-fuel-2")).toBeTruthy();
    // Fixture `Amount.text` is "999.99" everywhere — it must never render.
    expect(screen.queryAllByText(/999\.99/)).toHaveLength(0);
    // Exactly one transaction is singular, exactly zero is its own line.
    expect(screen.queryByText("One transaction matches.")).toBeNull();
  });

  it("the text criterion is labelled honestly: Memo or number", async () => {
    stubSearch();
    await renderRouter("app", { initialUrl: `/${book.id}/search` });

    expect(await screen.findByText("Memo or number")).toBeTruthy();
    expect(screen.getByText("A word from the memo, or a cheque number")).toBeTruthy();
    // Payee and account names are picker filters, not what `q` searches.
    expect(screen.queryByText("Text")).toBeNull();
  });

  it("a shared filter state runs the search untouched", async () => {
    stubSearch();
    await renderRouter("app", {
      initialUrl: `/${book.id}/search?q=tank&account=acc-gas&children=1&payee=pay-station`,
    });

    expect(await screen.findByText("2 transactions match.")).toBeTruthy();
    const url = searchUrls().pop()!;
    expect(url.searchParams.get("q")).toBe("tank");
    expect(url.searchParams.get("account_id")).toBe("acc-gas");
    expect(url.searchParams.get("include_children")).toBe("true");
    expect(url.searchParams.get("payee_id")).toBe("pay-station");
    // The pickers show the shared ids as their entities.
    expect(within(screen.getByTestId("typeahead-payee")).getByText("Fuel Station")).toBeTruthy();
  });

  it("with no criteria there is guidance and no request", async () => {
    stubSearch();
    await renderRouter("app", { initialUrl: `/${book.id}/search` });

    expect(await screen.findByText("Every criterion narrows the search; fill in one or more.")).toBeTruthy();
    expect(screen.queryByText(/transactions match\./)).toBeNull();
    expect(searchUrls()).toHaveLength(0);
  });

  it("a malformed amount is refused, not sent", async () => {
    stubSearch();
    await renderRouter("app", { initialUrl: `/${book.id}/search` });
    await actor().type(await screen.findByTestId("search-amount"), "8x.00");

    expect(await screen.findByText("Amounts are plain decimals, like 84.20.")).toBeTruthy();
    expect(searchUrls().some((url) => url.searchParams.get("amount")?.includes("8x"))).toBe(false);
  });

  it("a reversed range is refused, not sent", async () => {
    stubSearch();
    await renderRouter("app", { initialUrl: `/${book.id}/search` });
    const a = actor();
    await a.type(await screen.findByTestId("search-min"), "5");
    await a.type(screen.getByTestId("search-max"), "4");

    expect(await screen.findByText("The smallest amount is larger than the largest.")).toBeTruthy();
    expect(searchUrls().some((url) => url.searchParams.get("amount_max") === "4")).toBe(false);
  });

  it("an impossible period is refused, not sent", async () => {
    stubSearch();
    await renderRouter("app", { initialUrl: `/${book.id}/search` });
    const a = actor();
    await a.type(await screen.findByTestId("search-start"), "2026-03-31");
    await a.type(screen.getByTestId("search-end"), "2026-03-01");

    expect(await screen.findByText("The period ends before it starts.")).toBeTruthy();
    expect(searchUrls().some((url) => url.searchParams.get("end") === "2026-03-01")).toBe(false);
  });

  it("a date that is not a date says so", async () => {
    stubSearch();
    await renderRouter("app", { initialUrl: `/${book.id}/search` });
    await actor().type(await screen.findByTestId("search-start"), "yesterday");

    expect(await screen.findByText("A date is needed.")).toBeTruthy();
    expect(searchUrls()).toHaveLength(0);
  });

  it("a search in flight shows the loading state", async () => {
    stubSearch();
    handlers[`GET /books/${book.id}/transactions/search`] = () => new Promise(() => undefined) as never;
    await renderRouter("app", { initialUrl: `/${book.id}/search?q=tank` });

    expect(await screen.findByText("Loading…")).toBeTruthy();
    expect(screen.queryByText(/transactions match\./)).toBeNull();
  });

  it("the server's refusal is shown verbatim", async () => {
    stubSearch();
    handlers[`GET /books/${book.id}/transactions/search`] = () =>
      json(422, { detail: "The amount must be exact." });
    await renderRouter("app", { initialUrl: `/${book.id}/search?q=tank` });

    expect(await screen.findByText("The amount must be exact.")).toBeTruthy();
    expect(screen.queryByText(/transactions match\./)).toBeNull();
  });

  it("a truncated search says so instead of counting a cut-short list", async () => {
    stubSearch({ has_more: true, items: [txFuel, txFuel2], limit: 200 });
    await renderRouter("app", { initialUrl: `/${book.id}/search?q=tank` });

    // Web's own truncation line, verbatim — has_more outranks the count.
    expect(
      await screen.findByText("More than 2 transactions match; showing the newest. Narrow the search."),
    ).toBeTruthy();
    expect(screen.queryByText("2 transactions match.")).toBeNull();
  });

  it("a search with one hit says one", async () => {
    stubSearch({ has_more: false, items: [txFuel], limit: 200 });
    await renderRouter("app", { initialUrl: `/${book.id}/search?q=tank` });
    expect(await screen.findByText("One transaction matches.")).toBeTruthy();
  });

  it("a search with no hits says nothing matches", async () => {
    stubSearch({ has_more: false, items: [], limit: 200 });
    await renderRouter("app", { initialUrl: `/${book.id}/search?q=tank` });
    expect(await screen.findByText("Nothing matches.")).toBeTruthy();
  });

  it("filters do not create entities — the search screen is read-only", async () => {
    stubSearch();
    await renderRouter("app", { initialUrl: `/${book.id}/search` });
    const a = actor();
    await a.press(await screen.findByTestId("typeahead-payee"));
    await fireEvent(screen.getByRole("combobox"), "changeText", "Brand New Place");
    expect(screen.queryAllByTestId("picker-option-create")).toHaveLength(0);
  });

  it("Clear wipes every criterion through the URL params", async () => {
    stubSearch();
    await renderRouter("app", {
      initialUrl: `/${book.id}/search?q=tank&amount=84.20&start=2026-01-01&account=acc-gas&children=1`,
    });
    expect(await screen.findByText("2 transactions match.")).toBeTruthy();

    await actor().press(await screen.findByTestId("search-clear"));

    expect(screen.getByTestId("search-q").props.value).toBe("");
    expect(screen.getByTestId("search-amount").props.value).toBe("");
    expect(screen.getByTestId("search-start").props.value).toBe("");
    expect(within(screen.getByTestId("typeahead-account")).getByText("Choose an account")).toBeTruthy();
    expect(screen.queryByText(/transactions match\./)).toBeNull();
  });
});
