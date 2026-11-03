/**
 * The EntityPicker behaviour engine (M15). The golden fixture cases at the
 * bottom are the cross-client contract (docs/entity-picker-fixtures.json);
 * the unit tests pin the mechanics around them.
 */
import {
  buildPickerOptions,
  foldText,
  initialPickerState,
  KEYBOARD_MODEL,
  pickerReducer,
  PICKER_DEBOUNCE_MS,
  rankCandidates,
  type PickerAction,
  type PickerOption,
  type PickerState,
  type RecentUse,
} from "../src/picker";
import fixturesJson from "../../../../docs/entity-picker-fixtures.json";

interface Item {
  id: string;
  name: string;
  path?: string;
}

const item = (id: string, name: string, path?: string): Item =>
  path === undefined ? { id, name } : { id, name, path };

const byName = (item: Item) => item.name;

function rankedIds(query: string, items: readonly Item[], recents: readonly RecentUse[] = []): string[] {
  return rankCandidates(query, items, ["name"], recents).map((r) => r.item.id);
}

describe("foldText", () => {
  it("folds case, accents and whitespace runs", () => {
    expect(foldText("Café  Central")).toBe("cafe central");
    expect(foldText("  GAS\tstation \n")).toBe("gas station");
    expect(foldText("Öl-Über")).toBe("ol-uber");
  });

  it("leaves separators alone so paths stay structured", () => {
    expect(foldText("Expenses:Auto:Gas")).toBe("expenses:auto:gas");
  });
});

describe("rankCandidates", () => {
  it("orders exact, prefix, word start, then substring matches", () => {
    const items = [
      item("sub", "Megastar"),
      item("word", "Natural Gas"),
      item("prefix", "Gas Station"),
      item("exact", "Gas"),
    ];
    expect(rankedIds("gas", items)).toEqual(["exact", "prefix", "word", "sub"]);
  });

  it("is case- and accent-insensitive, with match ranges in the source text", () => {
    const [first, second] = rankCandidates("cafe central", [item("hit", "Café Central")], ["name"]);
    expect(first?.item.id).toBe("hit");
    expect(first?.match).toEqual({ text: "Café Central", start: 0, end: 12 });
    expect(second).toBeUndefined();
  });

  it("maps match ranges back through accent folding", () => {
    const [hit] = rankCandidates("fete", [item("a", "Fête forêt")], ["name"]);
    expect(hit?.match).toEqual({ text: "Fête forêt", start: 0, end: 4 });
  });

  it("matches any of the configured keys and keeps the best one", () => {
    const items = [item("leaf", "Gas", "Expenses:Auto:Gas"), item("mid", "Auto", "Expenses:Auto")];
    const ranked = rankCandidates("auto", items, ["name", "path"]);
    expect(ranked.map((r) => r.item.id)).toEqual(["mid", "leaf"]);
    expect(ranked[0]?.score).toBe(400);
    expect(ranked[1]?.score).toBe(200);
  });

  it("treats a path segment after a separator as a word start", () => {
    const [hit] = rankCandidates("auto", [item("leaf", "Gas", "Expenses:Auto:Gas")], ["name", "path"]);
    expect(hit?.match).toEqual({ text: "Expenses:Auto:Gas", start: 9, end: 13 });
  });

  it("requires every token of a multi-token query", () => {
    const items = [item("tokens", "Station Gas"), item("whole", "Gas Station"), item("none", "Fuel Depot")];
    expect(rankedIds("gas sta", items)).toEqual(["whole", "tokens"]);
    expect(rankedIds("gas dep", items)).toEqual([]);
  });

  it("keeps a recent item behind a stronger textual match", () => {
    const items = [item("exact", "Gas"), item("old", "Gaslight")];
    const recents: RecentUse[] = [{ id: "old", useCount: 9 }];
    expect(rankedIds("gas", items, recents)).toEqual(["exact", "old"]);
  });

  it("breaks ties by use count, then recency, then text, then id", () => {
    const items = [item("a", "Gas Works"), item("b", "Gasoline"), item("c", "Gaslight")];
    expect(rankedIds("gas", items, [{ id: "b", useCount: 5 }, { id: "c", useCount: 1 }])).toEqual([
      "b",
      "c",
      "a",
    ]);
    expect(
      rankedIds("gas", items, [
        { id: "a", usedAt: 100 },
        { id: "b", usedAt: 200 },
      ]),
    ).toEqual(["b", "a", "c"]);
    expect(rankedIds("gas", [item("zz", "Gas B"), item("aa", "Gas A")])).toEqual(["aa", "zz"]);
  });

  it("lists everything on an empty query, recents first then alphabetical", () => {
    const items = [item("c", "Charlie"), item("a", "Alpha"), item("b", "Bravo")];
    const ranked = rankCandidates("", items, ["name"], [{ id: "c", useCount: 2 }]);
    expect(ranked.map((r) => r.item.id)).toEqual(["c", "a", "b"]);
    expect(ranked.every((r) => r.match === null && r.score === 0)).toBe(true);
  });

  it("returns no non-matching candidates for a non-empty query", () => {
    expect(rankedIds("zzz", [item("a", "Gas")])).toEqual([]);
  });
});

describe("buildPickerOptions", () => {
  const items = [item("a", "Gas Station")];

  it("appends a create row last, after the matching candidates", () => {
    const options = buildPickerOptions("gas", items, ["name"], { allowCreate: true });
    expect(options).toEqual([
      { kind: "item", item: items[0] },
      { kind: "create", name: "gas" },
    ]);
  });

  it("offers only the create row when nothing matches the query", () => {
    expect(buildPickerOptions("Gas works", items, ["name"], { allowCreate: true })).toEqual([
      { kind: "create", name: "Gas works" },
    ]);
  });

  it("suppresses the create row on an exact match, accents and case aside", () => {
    const options = buildPickerOptions("cafe central", [item("a", "Café Central")], ["name"], {
      allowCreate: true,
    });
    expect(options).toEqual([{ kind: "item", item: { id: "a", name: "Café Central" } }]);
  });

  it("trims the query for the exact check and keeps the create name raw-but-trimmed", () => {
    expect(buildPickerOptions("  Gas  ", [item("a", "Gas")], ["name"], { allowCreate: true })).toEqual([
      { kind: "item", item: { id: "a", name: "Gas" } },
    ]);
    expect(buildPickerOptions("  New Place ", items, ["name"], { allowCreate: true })).toContainEqual({
      kind: "create",
      name: "New Place",
    });
  });

  it("never offers create when it is not allowed", () => {
    expect(buildPickerOptions("zzz", items, ["name"], { allowCreate: false })).toEqual([]);
    expect(buildPickerOptions("zzz", items, ["name"])).toEqual([]);
  });
});

describe("keyboard model", () => {
  it("maps the documented keys", () => {
    expect(KEYBOARD_MODEL).toEqual({
      ArrowDown: "moveDown",
      ArrowUp: "moveUp",
      Enter: "select",
      Escape: "close",
      Home: "first",
      End: "last",
      Backspace: "removeLast",
    });
  });

  it("debounces at 200ms or less", () => {
    expect(PICKER_DEBOUNCE_MS).toBe(200);
  });
});

describe("pickerReducer", () => {
  type S = PickerState<Item>;
  type A = PickerAction<Item>;
  const it_ = (id: string): PickerOption<Item> => ({ kind: "item", item: { id, name: id } });
  const open = (state: S, options: PickerOption<Item>[], key: string): S =>
    pickerReducer(state, { type: "key", key, options });

  const ready = (extra: Partial<S> = {}): S => ({
    ...initialPickerState<Item>(),
    open: true,
    highlight: 0,
    ...extra,
  });

  it("starts closed with nothing highlighted", () => {
    expect(initialPickerState<Item>()).toEqual({
      open: false,
      query: "",
      highlight: -1,
      selected: [],
      multi: false,
      busy: false,
      error: null,
      pendingCreate: null,
    });
    expect(initialPickerState<Item>({ multi: true, selected: [{ id: "x", name: "X" }] })).toMatchObject({
      multi: true,
      selected: [{ id: "x", name: "X" }],
    });
  });

  it("opens with an empty query and closes without touching the selection", () => {
    const selected = [{ id: "x", name: "X" }];
    const opened = pickerReducer(
      { ...initialPickerState<Item>({ selected }), query: "stale" },
      { type: "open" },
    );
    expect(opened).toMatchObject({ open: true, query: "", highlight: 0, selected });
    const closed = pickerReducer({ ...opened, query: "gas", highlight: 2 }, { type: "close" });
    expect(closed).toMatchObject({ open: false, query: "", highlight: -1, selected });
  });

  it("setQuery resets the highlight and clears the error", () => {
    const next = pickerReducer(ready({ highlight: 3, error: "boom" }), { type: "setQuery", query: "ga" });
    expect(next).toMatchObject({ query: "ga", highlight: 0, error: null });
  });

  it("highlight points at one row (touch feedback before a tap selects)", () => {
    expect(pickerReducer(ready({ highlight: 0 }), { type: "highlight", index: 2 }).highlight).toBe(2);
  });

  it("moves the highlight with wrap-around and ignores unknown keys", () => {
    const options = [it_("a"), it_("b"), it_("c")];
    let state = ready({ highlight: 2 });
    state = open(state, options, "ArrowDown");
    expect(state.highlight).toBe(0);
    state = open(state, options, "ArrowUp");
    expect(state.highlight).toBe(2);
    expect(open(state, options, "Tab")).toBe(state);
    const closed = ready({ open: false, highlight: -1 });
    expect(open(closed, options, "ArrowDown")).toBe(closed);
  });

  it("jumps to first and last, and stays unhighlighted with no options", () => {
    const options = [it_("a"), it_("b"), it_("c")];
    expect(open(ready({ highlight: 1 }), options, "End").highlight).toBe(2);
    expect(open(ready({ highlight: 1 }), options, "Home").highlight).toBe(0);
    expect(open(ready({ highlight: 1 }), [], "End").highlight).toBe(-1);
    expect(open(ready({ highlight: 1 }), [], "ArrowDown").highlight).toBe(-1);
  });

  it("selecting an item closes a single-select picker", () => {
    const next = pickerReducer(ready(), { type: "select", option: it_("a") });
    expect(next).toMatchObject({ open: false, selected: [{ id: "a", name: "a" }], query: "", highlight: -1 });
  });

  it("selecting an item appends and stays open in multi mode", () => {
    const next = pickerReducer(ready({ multi: true, query: "x", selected: [{ id: "z", name: "z" }] }), {
      type: "select",
      option: it_("a"),
    });
    expect(next).toMatchObject({
      open: true,
      query: "",
      highlight: 0,
      selected: [
        { id: "z", name: "z" },
        { id: "a", name: "a" },
      ],
    });
  });

  it("re-picking a selected row in multi mode is a no-op", () => {
    const state = ready({ multi: true, selected: [{ id: "a", name: "a" }] });
    expect(pickerReducer(state, { type: "select", option: it_("a") })).toBe(state);
  });

  it("Enter selects the highlighted option and does nothing without a highlight", () => {
    const options = [it_("a"), it_("b")];
    const next = open(ready({ highlight: 1 }), options, "Enter");
    expect(next).toMatchObject({ selected: [{ id: "b", name: "b" }], open: false });
    expect(open(ready({ highlight: -1 }), options, "Enter")).toMatchObject({ selected: [], open: true });
  });

  it("selecting create arms pendingCreate and busy until it resolves or fails", () => {
    const create: PickerOption<Item> = { kind: "create", name: "New Place" };
    const armed = pickerReducer(ready(), { type: "select", option: create });
    expect(armed).toMatchObject({ busy: true, pendingCreate: "New Place", error: null, open: true });

    const resolved = pickerReducer(armed, { type: "resolveCreated", item: { id: "n1", name: "New Place" } });
    expect(resolved).toMatchObject({
      busy: false,
      pendingCreate: null,
      selected: [{ id: "n1", name: "New Place" }],
      open: false,
    });

    const armedMulti = pickerReducer(ready({ multi: true }), { type: "select", option: create });
    const resolvedMulti = pickerReducer(armedMulti, {
      type: "resolveCreated",
      item: { id: "n1", name: "New Place" },
    });
    expect(resolvedMulti).toMatchObject({ open: true, selected: [{ id: "n1", name: "New Place" }], query: "" });

    const failed = pickerReducer(armed, { type: "failCreate", message: "name already taken" });
    expect(failed).toMatchObject({ busy: false, pendingCreate: null, error: "name already taken" });
  });

  it("ignores selection while a create is in flight", () => {
    const armed = ready({ busy: true, pendingCreate: "x" });
    expect(pickerReducer(armed, { type: "select", option: it_("a") })).toBe(armed);
  });

  it("Backspace removes the last chip only in multi mode with an empty query", () => {
    const chips = ready({ multi: true, selected: [item("a", "A"), item("b", "B")], query: "" });
    expect(open(chips, [], "Backspace").selected.map((s) => s.id)).toEqual(["a"]);
    expect(open({ ...chips, query: "x" }, [], "Backspace").selected).toHaveLength(2);
    expect(open({ ...chips, multi: false }, [], "Backspace").selected).toHaveLength(2);
    expect(open(ready({ multi: true, query: "" }), [], "Backspace").selected).toHaveLength(0);
  });

  it("remove drops a chip by id and setSelected syncs from outside", () => {
    const state = ready({ multi: true, selected: [item("a", "A"), item("b", "B")] });
    expect(pickerReducer(state, { type: "remove", id: "a" }).selected.map((s) => s.id)).toEqual(["b"]);
    expect(
      pickerReducer(state, { type: "setSelected", selected: [item("c", "C")] }).selected.map((s) => s.id),
    ).toEqual(["c"]);
  });
});

// -- golden fixtures (docs/entity-picker-fixtures.json) --------------------

interface RankingCase {
  name: string;
  keys: string[];
  items: Item[];
  recents?: RecentUse[];
  query: string;
  expected: string[];
}

interface CreateCase {
  name: string;
  keys: string[];
  items: Item[];
  query: string;
  expectCreate: string | null;
}

const fixtures = fixturesJson as unknown as { ranking: RankingCase[]; create: CreateCase[] };

describe("golden fixtures", () => {
  it("has cases", () => {
    expect(fixtures.ranking.length).toBeGreaterThan(0);
    expect(fixtures.create.length).toBeGreaterThan(0);
  });

  for (const c of fixtures.ranking) {
    it(`ranks: ${c.name}`, () => {
      const ranked = rankCandidates(c.query, c.items, c.keys as (keyof Item & string)[], c.recents ?? []);
      expect(ranked.map((r) => r.item.id)).toEqual(c.expected);
    });
  }

  for (const c of fixtures.create) {
    it(`create row: ${c.name}`, () => {
      const options = buildPickerOptions(c.query, c.items, c.keys as (keyof Item & string)[], {
        allowCreate: true,
      });
      const create = options.filter((o) => o.kind === "create");
      if (c.expectCreate === null) {
        expect(create).toEqual([]);
      } else {
        expect(create).toEqual([{ kind: "create", name: c.expectCreate }]);
        expect(options[options.length - 1]?.kind).toBe("create");
      }
    });
  }
});
