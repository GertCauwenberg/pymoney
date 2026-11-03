/**
 * The EntityPicker behaviour (M15): candidate ranking, create-option
 * synthesis, the keyboard model and the debounce policy. Pure — no DOM, no
 * React Native — so web, desktop and mobile converge on this one engine.
 *
 * The behaviour contract and the golden fixtures this is tested against live
 * in `docs/entity-picker.md` and `docs/entity-picker-fixtures.json`.
 */

/** The typeahead refetch delay. Kept short enough to feel instant. */
export const PICKER_DEBOUNCE_MS = 200;

// -- folding ---------------------------------------------------------------
//
// Matching is case- and accent-insensitive: "cafe" finds "Café", "auto" finds
// "Expenses:Auto:Gas". Folded text is only ever used for comparison; match
// ranges are mapped back to the original string for highlighting.

const COMBINING_MARKS = /[\u0300-\u036f]/g;

function foldUnit(unit: string): string {
  return unit.normalize("NFD").replace(COMBINING_MARKS, "").toLowerCase();
}

/** Fold one string, keeping `map[foldedIndex] = sourceIndex` for range mapping. */
function foldWithMap(input: string): { folded: string; map: number[] } {
  const chars: string[] = [];
  const source: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    for (const ch of foldUnit(input[i] as string)) {
      chars.push(ch);
      source.push(i);
    }
  }
  // Collapse whitespace runs to one space and trim; the map tracks the first
  // source unit of whatever survives.
  let folded = "";
  const map: number[] = [];
  let pendingSpace = false;
  for (let c = 0; c < chars.length; c += 1) {
    const ch = chars[c] as string;
    if (/\s/.test(ch)) {
      pendingSpace = folded.length > 0;
      continue;
    }
    if (pendingSpace) {
      folded += " ";
      map.push(source[c] as number);
      pendingSpace = false;
    }
    folded += ch;
    map.push(source[c] as number);
  }
  return { folded, map };
}

/** Case- and accent-insensitive comparison form of a string. */
export function foldText(input: string): string {
  return foldWithMap(input).folded;
}

// -- ranking ---------------------------------------------------------------

/** One prior use of a candidate, from the device-local picker usage table. */
export interface RecentUse {
  id: string;
  /** How often it was chosen; most-used wins ties. */
  useCount?: number | undefined;
  /** Epoch millis of the last choice; more recent wins ties. */
  usedAt?: number | undefined;
}

/** Where a query matched a key text, in the original (unfolded) text. */
export interface MatchRange {
  text: string;
  /** UTF-16 offset into `text`, inclusive. */
  start: number;
  /** UTF-16 offset into `text`, exclusive. */
  end: number;
}

export interface RankedCandidate<T> {
  item: T;
  /**
   * Match tier × 100 (4 exact, 3 prefix, 2 word start, 1 substring,
   * 0 token AND-match) plus a small refinement that orders token matches.
   */
  score: number;
  /** The best-matching key text and range; null when the query is empty. */
  match: MatchRange | null;
}

/** Which fields of a candidate are matched against the query. */
export type MatchKeys<T> = readonly (keyof T & string)[] | ((item: T) => readonly string[]);

function keyTexts<T>(item: T, keys: MatchKeys<T>): readonly string[] {
  return typeof keys === "function" ? keys(item) : keys.map((key) => String(item[key] ?? ""));
}

const SEPARATORS = new Set([" ", ":", "-", "_", ".", "/", "(", ")", ",", "&", "'", '"']);

function isWordStart(text: string, index: number): boolean {
  return index === 0 || SEPARATORS.has(text[index - 1] as string);
}

/**
 * How one key text matches the (non-empty) folded query:
 * 4 exact, 3 prefix, 2 word start, 1 substring, 0 every query token found.
 */
function matchKey(foldedQuery: string, tokens: readonly string[], text: string): MatchRange | null {
  const { folded, map } = foldWithMap(text);
  const rangeAt = (start: number, length: number): MatchRange => ({
    text,
    start: map[start] as number,
    end: (map[start + length - 1] as number) + 1,
  });
  if (folded === foldedQuery) return rangeAt(0, folded.length);
  const prefix = folded.startsWith(foldedQuery);
  if (prefix) return rangeAt(0, foldedQuery.length);
  const at = folded.indexOf(foldedQuery);
  if (at >= 0) return rangeAt(at, foldedQuery.length);
  // Whole query found nothing; every token must match somewhere.
  if (tokens.length < 2) return null;
  let first: MatchRange | null = null;
  for (const token of tokens) {
    const tokenAt = folded.indexOf(token);
    if (tokenAt < 0) return null;
    const range = rangeAt(tokenAt, token.length);
    if (first === null || range.start < first.start) first = range;
  }
  return first;
}

/** The tier a match belongs to, for sorting. */
function matchScore(foldedQuery: string, tokens: readonly string[], match: MatchRange): number {
  const folded = foldWithMap(match.text).folded;
  if (folded === foldedQuery) return 400;
  if (folded.startsWith(foldedQuery)) return 300;
  const at = folded.indexOf(foldedQuery);
  if (at >= 0) return isWordStart(folded, at) ? 200 : 100;
  // Token AND-match: below every whole-query match, ordered within by how
  // strongly each token matched (at most one token can sit at index 0).
  let sum = 0;
  for (const token of tokens) {
    const tokenAt = folded.indexOf(token);
    if (tokenAt === 0) sum += 4;
    else if (tokenAt > 0 && isWordStart(folded, tokenAt)) sum += 2;
    else sum += 1;
  }
  return Math.min(sum, 99);
}

function recentOf(id: string, recents: ReadonlyMap<string, RecentUse>): RecentUse | undefined {
  return recents.get(id);
}

/** Order within one score tier: most used, then most recent, then shortest key. */
function compareRecent(a: RecentUse | undefined, b: RecentUse | undefined): number {
  if (a === undefined && b === undefined) return 0;
  if (a === undefined) return 1;
  if (b === undefined) return -1;
  const count = (b.useCount ?? 0) - (a.useCount ?? 0);
  if (count !== 0) return count;
  return (b.usedAt ?? 0) - (a.usedAt ?? 0);
}

/**
 * Rank `candidates` for `query`: prefix boost over substring, accent- and
 * case-insensitive, every query token must match when the whole query does
 * not. Recents break ties inside a tier (and float to the top on an empty
 * query); the order is deterministic otherwise.
 */
export function rankCandidates<T extends { id: string }>(
  query: string,
  candidates: readonly T[],
  keys: MatchKeys<T>,
  recents: readonly RecentUse[] = [],
): RankedCandidate<T>[] {
  const foldedQuery = foldText(query);
  // Tokens split on whitespace and `:` — the hierarchy separator — so
  // "exp:gas" finds "Expenses:Auto:Gas" the way "exp gas" does.
  const tokens = foldedQuery === "" ? [] : foldedQuery.split(/[\s:]+/).filter((t) => t !== "");
  const recentMap = new Map(recents.map((r) => [r.id, r]));
  interface Work extends RankedCandidate<T> {
    /** What the alphabetical tie-break compares: matched or primary key text. */
    sortText: string;
  }
  const ranked: Work[] = [];
  for (const item of candidates) {
    const texts = keyTexts(item, keys);
    let best: Work | null = null;
    if (foldedQuery === "") {
      best = { item, score: 0, match: null, sortText: foldText(texts[0] ?? "") };
    } else {
      for (const text of texts) {
        const match = matchKey(foldedQuery, tokens, text);
        if (match === null) continue;
        const score = matchScore(foldedQuery, tokens, match);
        // Best tier wins; earlier keys win a tier tie.
        if (best === null || score > best.score) {
          best = { item, score, match, sortText: foldText(text) };
        }
      }
    }
    if (best !== null) ranked.push(best);
  }
  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const recent = compareRecent(recentOf(a.item.id, recentMap), recentOf(b.item.id, recentMap));
    if (recent !== 0) return recent;
    const aLength = a.match === null ? a.sortText.length : a.match.text.length;
    const bLength = b.match === null ? b.sortText.length : b.match.text.length;
    if (aLength !== bLength) return aLength - bLength;
    if (a.sortText !== b.sortText) return a.sortText < b.sortText ? -1 : 1;
    return a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0;
  });
  return ranked.map(({ item, score, match }) => ({ item, score, match }));
}

// -- options ---------------------------------------------------------------

/** One row of the picker listbox. */
export type PickerOption<T> =
  | { kind: "item"; item: T }
  /** The "New …" row: creating `name` is offered, not selected. */
  | { kind: "create"; name: string };

export interface OptionConfig {
  recents?: readonly RecentUse[] | undefined;
  /** Offer a create row (payees and tags: yes; accounts: never). */
  allowCreate?: boolean | undefined;
}

/**
 * The rows to render: matching candidates, ranked, with a create row last
 * when the trimmed query names something that does not exist yet (no
 * candidate matches it exactly, accents and case aside).
 */
export function buildPickerOptions<T extends { id: string }>(
  query: string,
  candidates: readonly T[],
  keys: MatchKeys<T>,
  config: OptionConfig = {},
): PickerOption<T>[] {
  const options: PickerOption<T>[] = rankCandidates(query, candidates, keys, config.recents).map(
    (ranked) => ({ kind: "item", item: ranked.item }),
  );
  const name = query.trim();
  if (config.allowCreate && name !== "") {
    const folded = foldText(name);
    const taken = candidates.some((item) => keyTexts(item, keys).some((text) => foldText(text) === folded));
    if (!taken) options.push({ kind: "create", name });
  }
  return options;
}

// -- keyboard model + state machine ----------------------------------------

/** What a key means to the picker; the reducer interprets this table. */
export type KeyAction = "moveDown" | "moveUp" | "select" | "close" | "first" | "last" | "removeLast";

export const KEYBOARD_MODEL: Readonly<Record<string, KeyAction>> = {
  ArrowDown: "moveDown",
  ArrowUp: "moveUp",
  Enter: "select",
  Escape: "close",
  Home: "first",
  End: "last",
  Backspace: "removeLast",
};

export interface PickerState<T extends { id: string }> {
  open: boolean;
  query: string;
  /** Index into the current option list; -1 when nothing is highlighted. */
  highlight: number;
  selected: readonly T[];
  /** Tag-style pickers: keep open after a choice and carry chips. */
  multi: boolean;
  /** A create is in flight; input is ignored until it resolves. */
  busy: boolean;
  /** The server's verbatim message from a failed create. */
  error: string | null;
  /** The name the app must POST right now (see the reducer's create flow). */
  pendingCreate: string | null;
}

export function initialPickerState<T extends { id: string }>(
  init: { multi?: boolean; selected?: readonly T[] } = {},
): PickerState<T> {
  return {
    open: false,
    query: "",
    highlight: -1,
    selected: init.selected ?? [],
    multi: init.multi ?? false,
    busy: false,
    error: null,
    pendingCreate: null,
  };
}

export type PickerAction<T extends { id: string }> =
  | { type: "open" }
  | { type: "close" }
  | { type: "setQuery"; query: string }
  | { type: "highlight"; index: number }
  | { type: "key"; key: string; options: readonly PickerOption<T>[] }
  | { type: "select"; option: PickerOption<T> }
  | { type: "setSelected"; selected: readonly T[] }
  /** The POST behind `pendingCreate` returned the real entity. */
  | { type: "resolveCreated"; item: T }
  /** The POST behind `pendingCreate` failed; `message` is shown verbatim. */
  | { type: "failCreate"; message: string }
  | { type: "remove"; id: string };

function applySelect<T extends { id: string }>(
  state: PickerState<T>,
  option: PickerOption<T>,
): PickerState<T> {
  if (state.busy) return state;
  if (option.kind === "create") {
    return { ...state, busy: true, error: null, pendingCreate: option.name };
  }
  const { item } = option;
  if (state.multi) {
    if (state.selected.some((s) => s.id === item.id)) return state;
    return { ...state, selected: [...state.selected, item], query: "", highlight: 0 };
  }
  return { ...state, selected: [item], open: false, query: "", highlight: -1, error: null };
}

export function pickerReducer<T extends { id: string }>(
  state: PickerState<T>,
  action: PickerAction<T>,
): PickerState<T> {
  switch (action.type) {
    case "open":
      return { ...state, open: true, query: "", highlight: 0, busy: false, error: null, pendingCreate: null };
    case "close":
      return { ...state, open: false, query: "", highlight: -1, busy: false, error: null, pendingCreate: null };
    case "setQuery":
      return { ...state, query: action.query, highlight: 0, error: null };
    case "highlight":
      return { ...state, highlight: action.index };
    case "setSelected":
      return { ...state, selected: action.selected };
    case "select":
      return applySelect(state, action.option);
    case "resolveCreated": {
      const settled: PickerState<T> = {
        ...state,
        busy: false,
        pendingCreate: null,
        error: null,
      };
      return applySelect(settled, { kind: "item", item: action.item });
    }
    case "failCreate":
      return { ...state, busy: false, pendingCreate: null, error: action.message };
    case "remove":
      return { ...state, selected: state.selected.filter((s) => s.id !== action.id) };
    case "key": {
      const effect = KEYBOARD_MODEL[action.key];
      if (effect === undefined || !state.open) return state;
      const { options } = action;
      const count = options.length;
      switch (effect) {
        case "moveDown":
          return { ...state, highlight: count === 0 ? -1 : state.highlight < 0 ? 0 : (state.highlight + 1) % count };
        case "moveUp":
          return {
            ...state,
            highlight: count === 0 ? -1 : state.highlight < 0 ? count - 1 : (state.highlight - 1 + count) % count,
          };
        case "first":
          return { ...state, highlight: count === 0 ? -1 : 0 };
        case "last":
          return { ...state, highlight: count - 1 };
        case "select": {
          const option = state.highlight >= 0 ? options[state.highlight] : undefined;
          return option === undefined ? state : applySelect(state, option);
        }
        case "close":
          return pickerReducer(state, { type: "close" });
        case "removeLast": {
          // Backspace only clears chips once the query is already empty;
          // otherwise the search field is still editing text.
          if (state.query !== "" || !state.multi || state.selected.length === 0) return state;
          return { ...state, selected: state.selected.slice(0, -1) };
        }
      }
    }
  }
}
