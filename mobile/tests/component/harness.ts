/**
 * Shared component-test harness (E1.1→): the stubbed wire (`json`, `handlers`,
 * `mockFetch`), the in-memory `expo-secure-store`, and the signed-in fixtures
 * every router-level file boots from. Arrange each test with `signIn` /
 * `stubBooks` / `setHandlers` on top of a `resetHarness` `beforeEach`.
 *
 * The module mocks stay in each test file — `jest.mock` must be hoisted per
 * file, so every file that touches the wire keeps these two lines:
 *
 *   jest.mock("expo-secure-store", () => require("./harness").secureStoreMock);
 *   jest.mock("expo-sqlite", () => require("./expoSqliteMock"));
 */
import { userEvent } from "@testing-library/react-native";

import type { Book, User } from "@pymoney/core";

import { mockKv } from "./expoSqliteMock";

export const CREDENTIALS_KEY = "pymoney.credentials";

/** The keychain/keystore stand-in: `secureStoreMock` reads and writes this. */
export const mockSecureData: Record<string, string> = {};

/** The module `jest.mock("expo-secure-store", …)` delegates to. */
export const secureStoreMock = {
  getItemAsync: jest.fn(async (key: string) =>
    key in mockSecureData ? mockSecureData[key] : null,
  ),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecureData[key] = value;
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    delete mockSecureData[key];
  }),
};

export const user: User = {
  id: "0192a000-0000-7000-8000-000000000001",
  email: "gert@example.com",
  display_name: "Gert",
  locale: "en",
};

export const book: Book = {
  id: "0192a000-0000-7000-8000-000000000002",
  name: "Personal",
  role: "owner",
  base_currency_id: "eur",
  revision: 4,
};

export function json(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: "",
    headers: { get: () => null },
    json: async () => body,
  } as unknown as Response;
}

export type Handler = () => Response;

/** `mockFetch` stubs, keyed `"<METHOD> <pathname>"`. */
export const handlers: Record<string, Handler> = {};

/** Replace the whole stub table, as opposed to patching `handlers` in place. */
export function setHandlers(next: Record<string, Handler>): void {
  for (const key of Object.keys(handlers)) delete handlers[key];
  Object.assign(handlers, next);
}

export const mockFetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const method = (init?.method ?? "GET").toUpperCase();
  const path = new URL(String(input)).pathname;
  const handler = handlers[`${method} ${path}`];
  if (!handler) throw new Error(`no stub for ${method} ${path}`);
  return handler();
});

/** Every URL `mockFetch` saw, in call order. */
export function fetchedUrls(): string[] {
  return mockFetch.mock.calls.map(([input]) => String(input));
}

/** `userEvent` wired to jest's fake timers (`renderRouter` keeps them on). */
export function actor() {
  return userEvent.setup({ advanceTimers: (ms) => jest.advanceTimersByTime(ms) });
}

/** Wipe the in-memory secure-store. */
export function resetSecureData(): void {
  for (const key of Object.keys(mockSecureData)) delete mockSecureData[key];
}

/** Full reset between tests: both stores, the stub table, and the wire itself. */
export function resetHarness(): void {
  resetSecureData();
  for (const key of Object.keys(mockKv)) delete mockKv[key];
  setHandlers({});
  mockFetch.mockClear();
  globalThis.fetch = mockFetch as unknown as typeof fetch;
}

/** Boot signed in: a stored bearer token, as an earlier run would have left it. */
export function signIn(bearer = "tok-live"): void {
  mockSecureData[CREDENTIALS_KEY] = JSON.stringify({ bearer });
}

/** The Home dashboard's (E2.1) reads, empty — keeps other files about their own subject. */
export function emptyHomeReads(bookId: string): Record<string, Handler> {
  return {
    [`GET /books/${bookId}/accounts`]: () => json(200, []),
    [`GET /books/${bookId}/reports/balance-sheet`]: () =>
      json(200, {
        as_of: "2026-01-15",
        assets: { commodity_id: "eur", commodity: "EUR", minor: 0, scale: 100, text: "0.00" },
        liabilities_owed: { commodity_id: "eur", commodity: "EUR", minor: 0, scale: 100, text: "0.00" },
        net_worth: { commodity_id: "eur", commodity: "EUR", minor: 0, scale: 100, text: "0.00" },
        liabilities: { commodity_id: "eur", commodity: "EUR", minor: 0, scale: 100, text: "0.00" },
        equity: { commodity_id: "eur", commodity: "EUR", minor: 0, scale: 100, text: "0.00" },
        conversions: [],
        unpriced: [],
        target: "EUR",
        rows: [],
      }),
    [`GET /books/${bookId}/transactions/search`]: () =>
      json(200, { has_more: false, items: [], limit: 10 }),
    [`GET /books/${bookId}/payees`]: () => json(200, []),
  };
}

/** Signed-in fixture: session plus the given books, each readable by id. */
export function stubBooks(books: Book[]): void {
  setHandlers({
    "GET /auth/me": () => json(200, user),
    "GET /books": () => json(200, books),
  });
  for (const b of books) {
    handlers[`GET /books/${b.id}`] = () => json(200, b);
    Object.assign(handlers, emptyHomeReads(b.id));
  }
}
