/**
 * E3.0 acceptance through the real `TypeaheadField` + `@pymoney/ui`
 * EntityPicker: the golden fixtures (docs/entity-picker-fixtures.json) ranked
 * exactly as the engine says, *through the RN listbox* — no client may
 * re-sort or distort the order. Plus create-on-the-fly resolving to the
 * server's id, the 200ms debounce policy, and the combobox/list a11y
 * roles.
 *
 * Interactions follow the house convention: `actor()` (userEvent) with fake
 * timers on — `fireEvent` only for `changeText` where exact timer control
 * matters.
 */
jest.mock("expo-secure-store", () => require("./harness").secureStoreMock);
jest.mock("expo-sqlite", () => require("./expoSqliteMock"));

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
// jest-expo renders through react-test-renderer; RNTL v14's own `act` does not
// flush timer-driven state against it (the known v14 mismatch), so timer
// advances wrap in this one.
import { act } from "react-test-renderer";

import { ApiProvider, I18nProvider, createQueryClient } from "@pymoney/core/hooks";

import { createApiClient } from "../../src/api/client";
import { TypeaheadField, type TypeaheadKind, type TypeaheadFieldProps } from "../../src/components/TypeaheadField";
import { MemoryKvStore } from "../../src/data/kv";
import { PickerUsage } from "../../src/data/pickerUsage";
import { PickerUsageProvider } from "../../src/data/PickerUsageProvider";
import { actor, book, fetchedUrls, json, mockFetch, resetHarness, setHandlers, signIn } from "./harness";
import fixturesJson from "../../../docs/entity-picker-fixtures.json";

interface FixtureItem {
  id: string;
  name: string;
  path?: string;
}

interface RankingCase {
  name: string;
  keys: string[];
  items: FixtureItem[];
  recents?: { id: string; useCount?: number }[];
  query: string;
  expected: string[];
}

const fixtures = fixturesJson as unknown as { ranking: RankingCase[] };

/** The kv backing the picker usage, so tests can seed recents. */
let kv: MemoryKvStore;

async function renderField(overrides: Partial<TypeaheadFieldProps> = {}) {
  const client = createApiClient();
  const usage = new PickerUsage(kv);
  const onChange = jest.fn();
  await render(
    <ApiProvider client={client} queryClient={createQueryClient()}>
      <PickerUsageProvider usage={usage}>
        <I18nProvider locale="en" onChange={() => undefined}>
          <TypeaheadField
            kind="payee"
            bookId={book.id}
            label="Payee"
            selected={[]}
            onChange={onChange}
            {...overrides}
          />
        </I18nProvider>
      </PickerUsageProvider>
    </ApiProvider>,
  );
  return { onChange, usage };
}

async function openPicker(kind: TypeaheadKind): Promise<void> {
  await actor().press(screen.getByTestId(`typeahead-${kind}`));
  await screen.findByRole("combobox");
}

/** Entity rows in listbox order (the create row is not a candidate). */
function rowIds(): string[] {
  return screen
    .getAllByTestId(/^picker-option-/)
    .map((element) => String(element.props.testID).replace("picker-option-", ""))
    .filter((id) => id !== "create");
}

beforeEach(() => {
  jest.useFakeTimers();
  resetHarness();
  signIn();
  kv = new MemoryKvStore();
});

afterEach(() => {
  jest.useRealTimers();
});

describe("golden fixtures through the listbox", () => {
  for (const c of fixtures.ranking) {
    it(`ranks: ${c.name}`, async () => {
      const isAccount = c.keys.includes("path");
      const kind: TypeaheadKind = isAccount ? "account" : "payee";
      const path = isAccount ? "accounts" : "payees";
      setHandlers({ [`GET /books/${book.id}/${path}`]: () => json(200, c.items) });
      if (c.recents) {
        await kv.set(
          `pickerUsage:${kind}`,
          JSON.stringify(
            Object.fromEntries(
              c.recents.map((r, index) => [r.id, { usedAt: 1000 + index, useCount: r.useCount ?? 1 }]),
            ),
          ),
        );
      }

      await renderField({ kind });
      await openPicker(kind);
      if (c.query !== "") {
        await fireEvent(screen.getByRole("combobox"), "changeText", c.query);
      }
      await waitFor(() => expect(rowIds()).toEqual(c.expected));
    }, 15_000);
  }
});

describe("create-on-the-fly", () => {
  function stubCreate(path: string, entity: { id: string; name: string }) {
    setHandlers({
      [`GET /books/${book.id}/${path}`]: () => json(200, []),
      [`POST /books/${book.id}/${path}`]: () => json(201, entity),
    });
  }

  function postedBodies(): Record<string, unknown>[] {
    return mockFetch.mock.calls
      .filter(([input, init]) => String(input).includes("/books/") && (init?.method ?? "GET") === "POST")
      .map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);
  }

  it("creates a payee and selects the server's entity", async () => {
    stubCreate("payees", { id: "payee-42", name: "New Place" });
    const { onChange } = await renderField();
    await openPicker("payee");
    await fireEvent(screen.getByRole("combobox"), "changeText", "New Place");
    await actor().press(await screen.findByTestId("picker-option-create"));

    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith([{ id: "payee-42", label: "New Place" }]);
    });
    const body = postedBodies()[0];
    expect(body?.name).toBe("New Place");
    // Client-chosen UUIDv7 (version 7, variant 10) on every create.
    expect(String(body?.id)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  }, 15_000);

  it("creates a tag with the same flow", async () => {
    stubCreate("tags", { id: "tag-7", name: "holiday" });
    const { onChange } = await renderField({ kind: "tag", label: "Tag", multi: true });
    await openPicker("tag");
    await fireEvent(screen.getByRole("combobox"), "changeText", "holiday");
    await actor().press(await screen.findByTestId("picker-option-create"));

    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith([{ id: "tag-7", label: "holiday" }]);
    });
    expect(postedBodies()[0]).toMatchObject({ name: "holiday", closed: false });
  }, 15_000);
});

describe("debounce policy", () => {
  it("fetches the debounced query after 200ms and not before", async () => {
    setHandlers({ [`GET /books/${book.id}/payees`]: () => json(200, []) });
    await renderField();
    await openPicker("payee");
    await fireEvent(screen.getByRole("combobox"), "changeText", "gas");
    act(() => {
      jest.advanceTimersByTime(199);
    });
    expect(fetchedUrls().some((url) => url.includes("search=gas"))).toBe(false);
    act(() => {
      jest.advanceTimersByTime(1);
    });
    await waitFor(() => {
      expect(fetchedUrls().some((url) => url.includes("search=gas"))).toBe(true);
    });
  }, 15_000);
});

describe("accessibility", () => {
  it("exposes a combobox field over a list of individually reachable rows", async () => {
    setHandlers({
      [`GET /books/${book.id}/payees`]: () => json(200, [{ id: "p", name: "Gas Station" }]),
    });
    await renderField();
    await openPicker("payee");
    expect(screen.getByRole("combobox")).toBeTruthy();
    // The container is deliberately not `accessible` — that would
    // merge its rows into one VoiceOver element — so `getByRole` cannot see
    // it; the documented role is asserted on the element instead. ("list",
    // not "listbox": RN rejects the ARIA-only name on Android.)
    const list = screen.getByTestId("picker-listbox");
    expect(list.props.accessibilityRole).toBe("list");
    expect(screen.getAllByRole("button", { name: "Gas Station" })).toHaveLength(1);
  }, 15_000);
});

describe("clearable filter use (E2.3)", () => {
  it("shows an incoming selection without echoing onChange back at the form", async () => {
    setHandlers({ [`GET /books/${book.id}/payees`]: () => json(200, []) });
    const { onChange } = await renderField({
      clearable: true,
      selected: [{ id: "pay-1", label: "Gas Station" }],
    });
    expect(within(screen.getByTestId("typeahead-payee")).getByText("Gas Station")).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  }, 15_000);

  it("offers a clear button on a selection and empties the field in one change", async () => {
    setHandlers({ [`GET /books/${book.id}/payees`]: () => json(200, []) });
    const { onChange } = await renderField({
      clearable: true,
      selected: [{ id: "pay-1", label: "Gas Station" }],
    });
    await actor().press(screen.getByTestId("typeahead-payee-clear"));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith([]));
    expect(onChange).toHaveBeenCalledTimes(1);
  }, 15_000);

  it("no clear button without the opt-in", async () => {
    setHandlers({ [`GET /books/${book.id}/payees`]: () => json(200, []) });
    await renderField({ selected: [{ id: "pay-1", label: "Gas Station" }] });
    expect(screen.queryAllByTestId("typeahead-payee-clear")).toHaveLength(0);
  }, 15_000);

  it("no clear button on an empty field", async () => {
    setHandlers({ [`GET /books/${book.id}/payees`]: () => json(200, []) });
    await renderField({ clearable: true, selected: [] });
    expect(screen.queryAllByTestId("typeahead-payee-clear")).toHaveLength(0);
  }, 15_000);
});
