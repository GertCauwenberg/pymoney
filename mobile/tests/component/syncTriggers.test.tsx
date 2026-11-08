/**
 * E5.1 sync triggers against the real `app/` tree (expo-router + the real
 * `RootLayout` wiring), wire stubbed at `fetch`:
 * - the mount pulls the pinned book from the changelog (`since=0`)
 * - pinning a book from the picker pulls it from zero
 * - connectivity returning pulls; going offline does not
 * - Home's pull-to-refresh pulls (manual trigger)
 * - a failed pull lands in the chip as "Sync failed"
 *
 * No pin means no pull, and a book switch is never a trigger — both
 * asserted in bookSelection.test.tsx as well. App-foreground triggering is
 * exercised in syncProvider.test.tsx with an injectable activity source.
 */
jest.mock("expo-secure-store", () => require("./harness").secureStoreMock);
jest.mock("expo-sqlite", () => require("./expoSqliteMock"));

import { fireEvent, screen } from "@testing-library/react-native";
import { act } from "react-test-renderer";
import { renderRouter } from "expo-router/testing-library";

import { mockKv } from "./expoSqliteMock";
import { mockNetInfo } from "./netinfoMock";

import {
  fetchedUrls,
  handlers,
  json,
  resetHarness,
  signIn,
  stubBooks,
  type Handler,
} from "./harness";

const book = {
  id: "0192a000-0000-7000-8000-0000000000f1",
  name: "Pinned",
  role: "owner",
  base_currency_id: "eur",
  revision: 3,
};
const other = {
  id: "0192a000-0000-7000-8000-0000000000f2",
  name: "Other",
  role: "owner",
  base_currency_id: "eur",
  revision: 5,
};

/** One empty changelog page per call; enough to satisfy the pull loop. */
function stubChanges(bookId: string, page?: unknown): void {
  handlers[`GET /books/${bookId}/changes`] = (): ReturnType<Handler> =>
    json(200, page ?? { batches: [], complete: true, from_revision: 0, to_revision: 0, head: 0 });
}

function changesCalls(bookId: string): string[] {
  return fetchedUrls().filter((u) => u.includes(`/books/${bookId}/changes`));
}

function stubBoth(): void {
  stubBooks([book, other]);
  stubChanges(book.id);
  stubChanges(other.id);
}

beforeEach(() => {
  resetHarness();
  mockNetInfo.reset();
});

describe("sync triggers (E5.1)", () => {
  it("the mount pulls the pinned book from the changelog", async () => {
    signIn();
    mockKv.offlinePinBookId = book.id;
    mockKv.lastOpenedBookId = book.id;
    stubBoth();
    await renderRouter("app", { initialUrl: "/" });
    await screen.findByTestId("home-sync-chip");
    expect(changesCalls(book.id).length).toBeGreaterThan(0);
    expect(changesCalls(book.id)[0]).toContain("since=0");
  });

  it("no pin means no pull", async () => {
    signIn();
    mockKv.lastOpenedBookId = book.id;
    stubBoth();
    await renderRouter("app", { initialUrl: "/" });
    await screen.findByTestId("home-sync-chip");
    expect(changesCalls(book.id)).toEqual([]);
    expect(changesCalls(other.id)).toEqual([]);
  });

  it("pinning a book from the picker pulls it from zero", async () => {
    signIn();
    stubBoth();
    // Two books, nothing remembered: the picker is where we land.
    await renderRouter("app", { initialUrl: "/" });
    await fireEvent(await screen.findByTestId(`book-pin-${book.id}`), "valueChange", true);
    await act(async () => {});
    expect(changesCalls(book.id).length).toBeGreaterThan(0);
    expect(changesCalls(book.id).at(-1)).toContain("since=0");
  });

  it("a connectivity loss does not pull; returning does", async () => {
    signIn();
    mockKv.offlinePinBookId = book.id;
    mockKv.lastOpenedBookId = book.id;
    stubBoth();
    await renderRouter("app", { initialUrl: "/" });
    await screen.findByTestId("home-sync-chip");
    const before = changesCalls(book.id).length;

    mockNetInfo.setConnected(false);
    await act(async () => {});
    expect(changesCalls(book.id).length).toBe(before);

    mockNetInfo.setConnected(true);
    await act(async () => {});
    expect(changesCalls(book.id).length).toBe(before + 1);
  });

  it("Home pull-to-refresh pulls (manual trigger)", async () => {
    signIn();
    mockKv.offlinePinBookId = book.id;
    mockKv.lastOpenedBookId = book.id;
    stubBoth();
    await renderRouter("app", { initialUrl: "/" });
    await screen.findByTestId("home-sync-chip");
    const before = changesCalls(book.id).length;

    // On iOS the RefreshControl is a prop of the ScrollView, not a tree
    // node — pull the handler the way the platform does.
    const scroll = await screen.findByTestId("home-scroll");
    const refreshControl = scroll.props.refreshControl as {
      props: { testID: string; onRefresh: () => void };
    };
    expect(refreshControl.props.testID).toBe("home-refresh");
    await act(async () => {
      refreshControl.props.onRefresh();
    });
    expect(changesCalls(book.id).length).toBe(before + 1);
  });

  it("a failed pull surfaces as the chip's failure state", async () => {
    signIn();
    mockKv.offlinePinBookId = book.id;
    mockKv.lastOpenedBookId = book.id;
    stubBooks([book, other]);
    handlers[`GET /books/${book.id}/changes`] = () => json(500, { error: { message: "boom" } });
    await renderRouter("app", { initialUrl: "/" });
    expect(await screen.findByText("Sync failed")).toBeTruthy();
  });

  it("the chip reads Online when the pull is at head", async () => {
    signIn();
    mockKv.offlinePinBookId = book.id;
    mockKv.lastOpenedBookId = book.id;
    stubBoth();
    await renderRouter("app", { initialUrl: "/" });
    expect(await screen.findByText("Online")).toBeTruthy();
  });

  it("switching to a non-pinned book issues no changelog pull", async () => {
    signIn();
    mockKv.offlinePinBookId = book.id;
    mockKv.lastOpenedBookId = book.id;
    stubBoth();
    await renderRouter("app", { initialUrl: "/" });
    await screen.findByTestId("home-sync-chip");
    const pullsOfPinned = changesCalls(book.id).length;

    await fireEvent.press(await screen.findByText("More"));
    await fireEvent.press(await screen.findByTestId("more-books"));
    await fireEvent.press(await screen.findByTestId(`book-${other.id}`));
    await screen.findByText(other.name);

    expect(changesCalls(book.id).length).toBe(pullsOfPinned);
    expect(changesCalls(other.id)).toEqual([]);
  });
});
