# EntityPicker — behaviour contract

**Status:** Implemented (E3.0) · **Companions:** [MOBILE.md](MOBILE.md) §E
(M15), golden fixtures in [entity-picker-fixtures.json](entity-picker-fixtures.json)

One picker for accounts, payees and tags, in every client. The behaviour lives
in `frontend/packages/core/src/picker.ts` (pure, no DOM); the React Native
visual is `frontend/packages/ui/src/EntityPicker.tsx`; mobile wires data
through `mobile/src/components/TypeaheadField.tsx`. Web and desktop converge on
this document and the fixtures later (E10.1) — until then, the fixtures are
already enforced by the core and mobile suites.

## Matching rules (`rankCandidates`)

Matching is **case- and accent-insensitive**: `cafe` finds `Café Central`,
`auto` finds `Expenses:Auto:Gas`. Folded text is only used for comparison;
reported match ranges are offsets into the original text.

The query is folded, trimmed and split on whitespace and `:` (the hierarchy
separator, so `exp:gas` finds `Expenses:Auto:Gas` like `exp gas` does) into
tokens. A candidate
is matched against each of its key texts (payees/tags: `name`; accounts:
`name` and `path`) and keeps the best-scoring key. Tiers, highest first:

| # | Tier | Rule (folded) | Example query `gas` |
|---|---|---|---|
| 4 | exact | key text == query | `Gas` |
| 3 | prefix | key text starts with query | `Gas Station` |
| 2 | word start | query occurs at a word/segment start (` `, `:`, `-`, `_`, `.`, `/`, `(`, `)`, `,`, `&`, quotes) | `Natural Gas`, `Expenses:Auto:Gas` |
| 1 | substring | query occurs anywhere | `Megastar` |
| 0 | tokens | whole query found nothing, but **every** token occurs in the key text | query `gas sta` on `Station Gas` |

A multi-token query where the whole query fits one tier ranks above any
token-only match: `gas sta` ranks `Gas Station` (prefix) before `Station Gas`
(tokens). Token matches are ordered among themselves by how strongly each token
matched (at the front > at a word start > anywhere).

**Tie-breaks inside a tier**, in order:

1. Most used, then most recent (see Recents) — absent recency sorts last.
2. Shorter key text first.
3. Alphabetical on the folded matched text.
4. Id, so the order is fully deterministic.

An **empty query** returns every candidate, recents first, then alphabetical.

## Create row

When creating is allowed (payees and tags — never accounts), the last row is
the create option **iff** the trimmed query is non-empty and no candidate
matches it *exactly* under the folding above. A prefix match does not suppress
it: query `gas` with an existing `Gas Station` still offers to create `gas`;
an existing `Gas` (or `Café Central` for `cafe central`) does not.

The create name is the **trimmed query with its case preserved**. Selecting
the row posts the entity (client-chosen UUIDv7 id) and selects the returned
entity — the picker never completes on a provisional id. A failed create shows
the **server's message verbatim** and keeps the sheet open for a retry.

## Keyboard model (`KEYBOARD_MODEL`)

The table below is data in `picker.ts`; `pickerReducer` interprets it.

| Key | Action | Behaviour |
|---|---|---|
| `ArrowDown` | `moveDown` | Highlight next row, wrapping |
| `ArrowUp` | `moveUp` | Highlight previous row, wrapping |
| `Home` / `End` | `first` / `last` | First / last row |
| `Enter` | `select` | Choose the highlighted row (item or create) |
| `Escape` | `close` | Dismiss without changing the selection |
| `Backspace` | `removeLast` | **Empty query + multi only**: remove the last chip; otherwise the search field edits text |

Highlighting wraps; with no rows there is no highlight and `Enter` does
nothing. In a single-select picker, a choice closes the sheet; in a multi
picker it appends (idempotent — re-picking a selected row is a no-op) and the
sheet stays open for the next chip.

## Debounce policy

`PICKER_DEBOUNCE_MS` (200ms) is the delay between the last keystroke and the
data fetch. Responses for superseded queries must be dropped — a slow response
for `ga` must never overwrite the list for `gas`.

## Recents

Recents are **device-local UI state**, not ledger state: a `picker_usage`
record per kind (payee/tag/account) holding `useCount` and `usedAt`, updated
on every choice, never synced. They only influence ordering as described
above; they cannot make a non-matching candidate appear.

## Data sources

| Kind | Candidates | Filter | Create |
|---|---|---|---|
| payee | `GET /payees?search=` (whole list on an empty query) | engine ranking over `name` | `POST /payees` |
| tag | `GET /tags?search=` (whole list on an empty query) | engine ranking over `name` | `POST /tags` |
| account | `GET /accounts`, cached whole | engine ranking over `name` + `path`; `postableOnly` drops placeholder/closed; optional class filter | never |

Accounts are small and hierarchical, so they are fetched whole and filtered
client-side; the search parameter on payees/tags is a server-side prefilter
(substring of the name), which the engine then ranks. Accents are folded
client-side only — the server prefilter is plain substring, so an accented
name may need its accents in the query when the server filter is in play.

## Fixtures

`entity-picker-fixtures.json` pins `query → ranked order` and the create-row
rule. Both suites consume the same file:

- `frontend/packages/core/test/picker.test.ts` (vitest) — engine level
- `mobile/tests/component/entityPicker.test.tsx` (jest-expo) — through the RN
  listbox, so no client may re-sort or distort the engine's order
