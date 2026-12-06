/**
 * E5.3 acceptance against the real `app/` tree (expo-router + the real
 * `RootLayout` wiring + the real outbox SQL via the sqlite mock), wire
 * stubbed at `fetch`:
 * - a write the server cannot confirm queues instead of failing: the form
 *   resolves at once and the chrome counts it ("1 waiting for the server")
 * - a queued write the server refuses on replay lands in Sync Issues with
 *   the server's message verbatim — replayed under the same key, so the
 *   retry can never double-post — and the Home banner leads there
 * - the refused change can be discarded (nothing is dropped silently) or
 *   repaired: the queued facts open in the form and save again under a
 *   **new** idempotency key, settling the refused row
 *
 * The connectivity flip fires the reconnect trigger; the changelog stubs
 * satisfy the pull that follows every drain.
 */
jest.mock("expo-secure-store", () => require("./harness").secureStoreMock);
jest.mock("expo-sqlite", () => require("./expoSqliteMock"));

import { screen, within } from "@testing-library/react-native";
import { act } from "react-test-renderer";
import { renderRouter } from "expo-router/testing-library";
import { router } from "expo-router";

import type { Amount, Split, Transaction } from "@pymoney/core";

import { mockKv } from "./expoSqliteMock";
import { mockNetInfo } from "./netinfoMock";

import {
  actor,
  book,
  handlers,
  json,
  mockFetch,
  resetHarness,
  signIn,
  stubBooks,
  type Handler,
} from "./harness";

function amt(minor: number): Amount {
  return { commodity_id: "eur", commodity: "EUR", minor, scale: 100, text: "999.99" };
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

const txStored: Transaction = {
  id: "tx-1",
  date: "2026-02-01",
  payee_id: null,
  memo: "weekly shop",
  number: "",
  splits: [split("sp-1", "chk", -8_420), split("sp-2", "food", 8_420)],
  currency: "EUR",
  currency_id: "eur",
  entered_at: null,
  imported_id: null,
  is_stock_split: false,
  locked: false,
  reconcile_state: "NOT_RECONCILED",
  revision: 4,
  rounding: "HALF_EVEN",
};

const accounts = [
  {
    id: "chk",
    name: "Checking",
    path: "Assets:Checking",
    account_class: "ASSET",
    type: "CHECKING",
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
  },
];

const commodities = [
  {
    id: "eur",
    code: "EUR",
    name: "Euro",
    kind: "CURRENCY",
    symbol: "€",
    minor_unit_factor: 100,
    display_precision: 2,
    isin: null,
    quote_source: null,
    revision: 1,
  },
];

/** Signed in with the book pinned offline — the one book whose writes queue. */
function stubSync(): void {
  stubBooks([book]);
  // The changelog carries the book's state, so the mirror holds what the
  // writes target — as a real `since=0` pull does.
  handlers[`GET /books/${book.id}/changes`] = (): ReturnType<Handler> =>
    json(200, {
      batches: [
        {
          revision: 1,
          command: "post_transaction",
          actor: "u1",
          at: "2026-01-01T00:00:00Z",
          changes: [],
          commodities,
          accounts,
          transactions: [txStored],
        },
      ],
      complete: true,
      from_revision: 0,
      to_revision: 1,
      head: 1,
    });
  handlers[`GET /books/${book.id}/accounts`] = () => json(200, accounts);
  handlers[`GET /books/${book.id}/commodities`] = () => json(200, commodities);
  handlers[`GET /books/${book.id}/payees`] = () => json(200, []);
  handlers[`GET /books/${book.id}/tags`] = () => json(200, []);
  handlers[`GET /books/${book.id}/transactions/tx-1`] = () => json(200, txStored);
  handlers[`GET /books/${book.id}/transactions/tx-1/attachments`] = () => json(200, []);
}

/** Every request that reached the wire, filtered by method and path tail. */
function callsTo(method: string, tail: string): { body: Record<string, unknown>; key: string | undefined }[] {
  return mockFetch.mock.calls
    .filter(([input, init]) => (init?.method ?? "GET") === method && String(input).endsWith(tail))
    .map(([, init]) => ({
      body: init?.body ? (JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>) : {},
      key: (init as RequestInit).headers
        ? ((init as RequestInit).headers as Record<string, string>)["Idempotency-Key"]
        : undefined,
    }));
}

/** Deep-link the detail and confirm its deletion. */
async function confirmDelete(): Promise<void> {
  await renderRouter("app", { initialUrl: `/${book.id}/transactions/tx-1` });
  const a = actor();
  await a.press(await screen.findByTestId("transaction-delete"));
  await a.press(await screen.findByTestId("transaction-delete-yes"));
}

/** Flip connectivity so the reconnect trigger drains the queue. */
function reconnect(): void {
  mockNetInfo.setConnected(false);
  mockNetInfo.setConnected(true);
}

beforeEach(() => {
  resetHarness();
  mockNetInfo.reset();
  signIn();
  mockKv.offlinePinBookId = book.id;
  mockKv.lastOpenedBookId = book.id;
});

describe("the outbox in the app (E5.3)", () => {
  it("an unreachable write queues and the chrome counts it", async () => {
    stubSync();
    // No DELETE handler: the server cannot be reached.
    await confirmDelete();

    // The write resolved at once — off the detail and on the Home dashboard,
    // where the chrome counts it.
    await screen.findByTestId("home-scroll");
    await screen.findByText("1 waiting for the server");
    // Every attempt carried the one key the replay will reuse.
    const attempts = callsTo("DELETE", "/transactions/tx-1");
    expect(attempts.length).toBeGreaterThanOrEqual(1);
    expect(attempts[0]!.key).toMatch(/^mobile-[0-9a-f]{8}-/);
    expect(new Set(attempts.map((a) => a.key)).size).toBe(1);

    // The More tab shows the same figure — the counts are in the chrome.
    await actor().press(await screen.findByTestId("tab-more"));
    await screen.findByText("1 waiting for the server");
    expect(await screen.findByTestId("more-sync-counts")).toBeTruthy();
  });

  it("a refused change lands in Sync Issues with the server's message, and discard settles it", async () => {
    stubSync();
    await confirmDelete();
    await screen.findByTestId("home-scroll");

    // Back online, the replay drains the queue — same key, so the retry can
    // never double-post — and the server refuses.
    handlers[`DELETE /books/${book.id}/transactions/tx-1`] = () =>
      json(422, { detail: "A reconciled transaction cannot be deleted." });
    reconnect();

    // The refusal is never silent: the banner leads to the repair.
    await screen.findByText("1 rejected…");
    // The replay re-sends under the same key — the retry can never double-post.
    const attempts = callsTo("DELETE", "/transactions/tx-1");
    expect(attempts.length).toBeGreaterThanOrEqual(2);
    expect(new Set(attempts.map((a) => a.key)).size).toBe(1);
    await actor().press(await screen.findByTestId("home-sync-banner"));

    const list = await screen.findByTestId("sync-issues");
    // The server's message, verbatim.
    expect(within(list).getByText("A reconciled transaction cannot be deleted.")).toBeTruthy();
    // A delete has no facts to edit: only the discard is offered.
    expect(within(list).queryByTestId(/^sync-issue-repair-/)).toBeNull();

    await actor().press(within(list).getByTestId(/^sync-issue-discard-/));
    expect(await screen.findByText("Nothing is waiting.")).toBeTruthy();
  });

  it("a refused create is repaired in the form and sent again under a new key", async () => {
    stubSync();
    // Home's quick action opens the form; the POST cannot reach the server
    // and queues.
    await renderRouter("app", { initialUrl: "/" });
    const a = actor();
    await a.press(await screen.findByTestId("home-quick-add"));
    await a.press((await screen.findAllByTestId("typeahead-account"))[0]!);
    await a.press(await screen.findByTestId("picker-option-chk"));
    await a.type(screen.getByTestId("entry-leg-0-value"), "84.20");
    await a.press(screen.getAllByTestId("typeahead-account")[1]!);
    await a.press(await screen.findByTestId("picker-option-chk"));
    await a.type(screen.getByTestId("entry-memo"), "weekly shop");
    await a.press(screen.getByTestId("entry-submit"));
    // Queued: the form resolves at once and the detail opens.
    expect(await screen.findByTestId("transaction-detail")).toBeTruthy();

    // Back on the Home dashboard, where the chrome lives.
    await act(async () => {
      router.back();
    });
    await screen.findByTestId("home-scroll");

    // The replay finds the command invalid: into Sync Issues it goes.
    handlers[`POST /books/${book.id}/transactions`] = () =>
      json(422, { error: { type: "unbalanced", message: "Legs do not sum to zero.", status: 422 } });
    reconnect();
    await screen.findByText("1 rejected…");
    await actor().press(await screen.findByTestId("home-sync-banner"));

    const list = await screen.findByTestId("sync-issues");
    expect(within(list).getByText("Legs do not sum to zero.")).toBeTruthy();
    await actor().press(within(list).getByTestId(/^sync-issue-repair-/));

    // The repair opens the queued facts — the same memo the form had.
    expect(await screen.findByTestId("transaction-entry")).toBeTruthy();
    expect(screen.getByTestId("entry-memo").props.value).toBe("weekly shop");

    // Save sends it again and settles the refused row.
    handlers[`POST /books/${book.id}/transactions`] = () =>
      json(200, {
        ...txStored,
        id: "tx-repaired",
        memo: "weekly shop",
        splits: [split("sp-a", "chk", -8_420), split("sp-b", "food", 8_420)],
      });
    await a.press(screen.getByTestId("entry-submit"));
    expect(await screen.findByText("Nothing is waiting.")).toBeTruthy();

    const posts = callsTo("POST", "/transactions");
    // The queued attempt (and its replay retries) and the repaired one.
    expect(posts.length).toBeGreaterThanOrEqual(2);
    const queued = posts[0]!;
    const repaired = posts[posts.length - 1]!;
    // The queued copies all carry one key…
    expect(new Set(posts.slice(0, -1).map((p) => p.key)).size).toBe(1);
    // …and a repaired create posts as a new transaction under a new key:
    // the old key recorded a refusal and can only ever repeat it.
    expect(repaired.body.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(repaired.body.id).not.toBe(queued.body.id);
    expect(repaired.key).not.toBe(queued.key);
  });
});
