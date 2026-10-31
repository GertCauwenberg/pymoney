/**
 * E1.1 acceptance against the real `app/` tree (expo-router + the real
 * `RootLayout` wiring), with the wire stubbed at `fetch`:
 * - wrong password shows the server's message verbatim
 * - login persists across restarts (a stored token boots straight into the app)
 * - a mid-session 401 shows "Session expired — sign in to sync" and re-login resumes
 * - the forgot-password request is non-disclosure and links back to login
 * - log out lands on the login screen with the token gone
 *
 * Since E1.2 the signed-in surface is the book shell: the session and log out
 * live on the More tab, and a book name on Home is what "the app resumed"
 * looks like.
 *
 * `renderRouter` switches jest to fake timers and keeps them on: wait with
 * `findBy*` (timer-aware) and interact via `userEvent` with `advanceTimers`.
 */
jest.mock("expo-secure-store", () => require("./harness").secureStoreMock);
jest.mock("expo-sqlite", () => require("./expoSqliteMock"));

import { screen } from "@testing-library/react-native";
import { renderRouter } from "expo-router/testing-library";

import { mockKv } from "./expoSqliteMock";
import {
  actor,
  book,
  CREDENTIALS_KEY,
  handlers,
  json,
  mockFetch,
  mockSecureData,
  resetHarness,
  setHandlers,
  signIn,
  stubBooks,
  user,
} from "./harness";

const session = {
  user,
  token: "tok-live",
  csrf_token: "csrf-live",
  expires_at: "2099-01-01T00:00:00Z",
};

beforeEach(resetHarness);

describe("auth flow (E1.1)", () => {
  it("boots into the app with the stored token — login persists across restarts", async () => {
    signIn("tok-restored");
    stubBooks([book]);
    await renderRouter("app", { initialUrl: "/" });
    expect(await screen.findByText(book.name)).toBeTruthy();
    const me = mockFetch.mock.calls.find(([input]) => String(input).includes("/auth/me"));
    expect(me).toBeTruthy();
    const headers = (me![1] as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer tok-restored");
  });

  it("shows the server's message verbatim when the password is wrong", async () => {
    setHandlers({
      "GET /auth/me": () => json(401, { detail: "Not authenticated" }),
      "POST /auth/login": () => json(401, { detail: "wrong email or password" }),
    });
    await renderRouter("app", { initialUrl: "/" });
    const a = actor();
    await a.type(await screen.findByTestId("login-email"), "gert@example.com");
    await a.type(screen.getByTestId("login-password"), "not-the-password");
    await a.press(screen.getByTestId("login-submit"));
    expect(await screen.findByText("wrong email or password")).toBeTruthy();
    // A failed attempt is the form's error, not a session expiry.
    expect(screen.queryByTestId("session-expired")).toBeNull();
  });

  it("shows the expiry banner on a dead token and re-login resumes", async () => {
    signIn("tok-dead");
    setHandlers({
      "GET /auth/me": () => json(200, user),
      // Mid-session 401: the books read dies on the expired token.
      "GET /books": () => json(401, { detail: "Not authenticated" }),
    });
    await renderRouter("app", { initialUrl: "/" });

    expect(await screen.findByTestId("session-expired")).toBeTruthy();
    expect(screen.getByText("Session expired — sign in to sync")).toBeTruthy();

    stubBooks([book]);
    handlers["POST /auth/login"] = () => json(200, session);
    const a = actor();
    await a.type(await screen.findByTestId("login-email"), "gert@example.com");
    await a.type(screen.getByTestId("login-password"), "correct horse battery");
    await a.press(screen.getByTestId("login-submit"));

    // Resumed: back inside the book shell with live data.
    expect(await screen.findByText(book.name)).toBeTruthy();
    expect(screen.queryByTestId("session-expired")).toBeNull();
  });

  it("requests a reset link without disclosing whether the address exists", async () => {
    setHandlers({
      "GET /auth/me": () => json(401, { detail: "Not authenticated" }),
      "POST /auth/forgot-password": () => json(202, { status: "pending", email: "gert@example.com" }),
    });
    await renderRouter("app", { initialUrl: "/" });
    const a = actor();
    await a.press(await screen.findByTestId("login-forgot-link"));

    await a.type(await screen.findByTestId("forgot-email"), "gert@example.com");
    await a.press(screen.getByTestId("forgot-submit"));

    expect(await screen.findByText("Check your email")).toBeTruthy();
    expect(await screen.findByTestId("forgot-sent-email")).toBeTruthy();
    await a.press(screen.getByTestId("forgot-back"));
    expect(await screen.findByTestId("login-submit")).toBeTruthy();
  });

  it("a re-login as another user never shows the previous user's books", async () => {
    const userB = {
      id: "0192a000-0000-7000-8000-000000000011",
      email: "other@example.com",
      display_name: "Other",
      locale: "en",
    };
    const sessionB = {
      user: userB,
      token: "tok-other",
      csrf_token: "csrf-other",
      expires_at: "2099-01-01T00:00:00Z",
    };
    const bookB = {
      id: "0192a000-0000-7000-8000-000000000012",
      name: "Shared",
      role: "owner",
      base_currency_id: "eur",
      revision: 9,
    };
    signIn("tok-live");
    mockKv.lastOpenedBookId = book.id;
    stubBooks([book]);
    await renderRouter("app", { initialUrl: "/" });
    expect(await screen.findByText(book.name)).toBeTruthy();

    // A dead token surfaces on the next uncached read (the Spending tab's
    // income statement; the More tab's useBook is already cached and fresh).
    handlers[`GET /books/${book.id}/reports/income-statement`] = () =>
      json(401, { detail: "Not authenticated" });
    const a = actor();
    await a.press(await screen.findByText("Spending"));
    expect(await screen.findByTestId("session-expired")).toBeTruthy();

    // Re-login as someone else: their books only — the previous user's books
    // query cache must be gone, not served fresh to the new session.
    stubBooks([bookB]);
    handlers["POST /auth/login"] = () => json(200, sessionB);
    await a.type(await screen.findByTestId("login-email"), userB.email);
    await a.type(screen.getByTestId("login-password"), "correct horse battery");
    await a.press(screen.getByTestId("login-submit"));

    expect(await screen.findByText(bookB.name)).toBeTruthy();
    expect(screen.queryByText(book.name)).toBeNull();
  });

  it("logs out to the login screen and forgets the token", async () => {
    signIn("tok-live");
    stubBooks([book]);
    handlers["POST /auth/logout"] = () => json(204, null);
    await renderRouter("app", { initialUrl: "/" });
    const a = actor();
    await a.press(await screen.findByText("More"));
    await a.press(await screen.findByTestId("logout"));
    expect(await screen.findByTestId("login-submit")).toBeTruthy();
    expect(mockSecureData[CREDENTIALS_KEY]).toBeUndefined();
  });
});
