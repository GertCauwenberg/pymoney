# PyMoney Mobile — Architecture Design

**Status:** Proposed (design only — nothing implemented)
**Last Updated:** 2026-10-16 (all plan questions decided — OCR post-v1 server-side; attachment idempotency accepted)
**Companion:** [MOBILE_PLAN.md](MOBILE_PLAN.md) — phased work breakdown and implementation order

A third client for PyMoney, targeting Android and iOS from one codebase, focused
on on-the-go scenarios rather than full parity with web and desktop. This
document records the technology choices, the offline design, the
image/OCR pipeline, the screen mapping, and the architectural decisions (the
mobile series M1–M15, continuing the README's "decisions, and where they live"
convention).

Constraints honoured throughout: money is never a float (integer minor units /
BigInt); every write carries an `Idempotency-Key` and a client-chosen UUIDv7 id;
the server is authoritative; every user-visible string is `t("…")` keyed by
English and needs a Dutch translation; the wire contract is
`server/docs/openapi.json` and nothing hand-writes wire types.

---

## A. Technology choice: Android + iOS from one codebase

### Evaluation

| Option | Reuse of `@pymoney/core` | Offline/SQLite | Camera/OCR | Fit with repo skills | Verdict |
|---|---|---|---|---|---|
| **1. React Native + Expo** | **Full**: API client, BigInt money, drafts, reports, React Query hooks, i18n | expo-sqlite (solid) | image-picker + ML Kit/Vision | TypeScript already load-bearing | **Recommend** |
| 2. Flutter (Dart) | Zero — a second port of money math, drafts, hooks | sqflite/drift, good | google_mlkit_text_recognition, good | New language | Reject: re-implements logic the repo keeps in one place |
| 3. Kotlin Multiplatform / Compose | Zero (same problem) | SQLDelight, good | **Best** (direct Vision/ML Kit) | Kotlin not in repo | Runner-up if money-reuse drops; best native/OCR |
| 4. PWA / responsive web | Full (it *is* the web app) | IndexedDB/OPFS, weaker; no real background sync | Web camera APIs adequate | Zero new stack | Runner-up as *phase 0*, not the endpoint — no real iOS store presence |
| 5. MAUI / native ×2 | Zero | fine | fine | Not in skill set | Reject (cost, skills) |

### Decision: **React Native + Expo in `mobile`** *(confirmed 2026-10-16)*

1. **Code reuse is a correctness argument.** `money.ts` (BigInt minor units),
   `ledger.ts` (`validateDraft`, `draftBalance`, `draftToTransactionIn`),
   `periods.ts`, `reports.ts`, and the generated OpenAPI types must not diverge
   on a third platform. `frontend/README.md` already states the integration
   contract ("A React Native app (Expo) … imports the same client, the same
   hooks, the same formatting"; "Nothing in `packages/core` imports from
   `react-dom`, `react-router` or the DOM types").
2. **Skills.** The repo is Python + TypeScript + a little Qt. Flutter or KMP
   adds a third language *and* a second money implementation — the KMyMoney
   rounding story is a standing warning about what happens when money logic
   exists twice.
3. **Ecosystem** for offline SQLite and receipt OCR is adequate in RN.

Honest trade-offs:

- **Hermes engine gaps.** `money.ts` uses `Intl.NumberFormat.formatToParts`,
  `signDisplay` and `10n ** BigInt(n)`. Hermes has BigInt but its ECMA-402 has
  lagged. **Spike item #1** (M6): run core's money tests on Hermes iOS + Android
  before any commitment. Mitigations live inside `money.ts` (scale lookup table,
  static separator table, or `@formatjs/intl`).
- **React version matrix.** Web is on React 19; RN must peer with it (RN ≥ 0.81
  territory). Spike item #2.
- **Two native toolchains** (EAS Build / Xcode / Gradle), store review, native
  module upgrades.
- **"Same engine" is not literally true.** RN reuses the *client logic*, not the
  domain engine the desktop embeds (see B). Deliberate and documented.
- **Background execution on iOS is best-effort** and must be designed around.

Runner-up: **PWA first** (enhance `apps/web`) if the goal becomes "works on
phones" with no store presence. **KMP/Compose** if the reuse constraint is ever
dropped — then run the same sync spec (B) over a Kotlin replica.

### Pinned stack

| Concern | Choice |
|---|---|
| SDK | Current stable Expo SDK, pinned to one version |
| Build mode | Expo dev-client / prebuild (`ios/`, `android/` generated) — *not* Expo Go |
| Routing | expo-router (typed routes, deep links) |
| Data layer | TanStack Query via `@pymoney/core/hooks` + a `LocalLedger` facade; no Redux |
| SQLite | expo-sqlite behind a `ReplicaStore` interface in `@pymoney/sync` |
| Token storage | expo-secure-store (Keychain/Keystore), `credentials: "omit"` |
| CSPRNG | `react-native-get-random-values`, imported first in `app/_layout.tsx` — Hermes ships no `crypto.getRandomValues`, which `uuidv7` needs |
| Camera | expo-image-picker; expo-camera reserved for a framed viewfinder later |
| Files | expo-file-system (staging dir + upload queue) |
| Background sync | expo-background-task + expo-task-manager (best-effort) |
| OCR | Post-v1: server `POST /attachments/{id}/ocr` behind `OcrProvider` (none in v1) |
| i18n | `@pymoney/core/i18n` `t("…")`; extend `scripts/i18n.py` globs |
| Tests | vitest + `@testing-library/react-native`; **Maestro** for e2e |

---

## B. Offline-first architecture

### Options considered

- **Embed the domain** — (a) re-implement `pymoney.core.Book` in TS: a third
  money implementation (zero-sum allocator, banker's rounding with per-txn
  override, bitemporal prices, valuation policies). **Rejected.**
  (b) run `pymoney.core` on-device via Chaquopy/BeeWare: Chaquopy is Android-only
  and has no React Native composition; BeeWare replaces the whole UI stack.
  **Rejected — but this is the only option that would honour "same engine"
  literally.** Documented as such.
- **Sync-to-local-cache** — mirror wire entities into mobile SQLite, apply
  revision batches idempotently, serve reads from the mirror, queue writes in an
  outbox. Local guardrails from `@pymoney/core/ledger.ts`.
- **Online-first + read cache + write queue** — strictly weaker than the above
  for the same cost.

### Decision: sync-to-local-cache with a documented validation gap

Desktop's principle — "refused in the living room, not on the train" — earned a
full local `Book`, where the user posts hundreds of transactions including
merges, stock splits and reconciliations. **Mobile's write surface is narrow by
design** (M8): create/edit/delete *transactions* (**in v1**, decided), create
*payees* and *tags*.
For that surface `validateDraft` already catches the common refusals (missing
account, too many decimals, two blank legs, placeholder/closed account) and
`draftBalance` enforces legs summing to zero with at most one blank.

**Accepted residual risk:** rounding-policy overrides, cross-commodity
quantity/price rules and split-reconciliation state are *not* validated offline.
Mitigations: (a) exotic forms (quantity/price legs, stock splits, reconciliation)
are hidden or disabled offline in v1; (b) a queued command rejected at replay is
never lost — the rejection/repair flow below is desktop's answer too.

### The sync layer: spec + TS package + shared fixtures

Desktop's `offline.py` is the reference implementation. Mobile must not grow a
folklore third copy. Three artifacts:

1. **`docs/sync-protocol.md`** — language-neutral spec: watermark, batch
   atomicity, apply order, tombstones, UUIDv7 convergence, `Idempotency-Key`
   replay policy, status classification table.
2. **`frontend/packages/sync` → `@pymoney/sync`** — TypeScript: `outbox.ts`,
   `watermark.ts`, `applyBatch.ts`, `replay.ts`, `ReplicaStore` interface,
   typed `Rejection`/`ConnectionStatus`.
3. **`docs/sync-fixtures/*.json`** — conformance fixtures (revision batch →
   expected mirror state; outbox + HTTP status → expected queue state), consumed
   by **both** desktop's pytest suites and `@pymoney/sync` vitest. The fixtures
   are the enforcement mechanism; the spec alone will rot.

Apply order (matching `replica.py:apply_batch`):

```
upserts:   commodities → accounts → payees → tags → budgets → prices → schedules
           → transactions → book settings
deletions: TRANSACTION → SCHEDULE → PRICE → BUDGET → TAG → PAYEE → ACCOUNT → COMMODITY
```

each batch in **one SQLite transaction**, then the watermark advances — a crash
mid-batch replays idempotently (upsert semantics: same client UUIDv7 = same row).

### Mobile mirror schema (read-optimized, not the server schema)

Desktop runs the server's schema because it runs the engine. Mobile mirrors
**wire entities** into purpose-built tables (`book_id` on every table):

```
mirror_book / mirror_commodity / mirror_account / mirror_payee / mirror_tag
mirror_price / mirror_schedule
mirror_budget(id, book_id, account_id, currency_id, revision)
mirror_budget_month(budget_id, ym, amount_minor, amount_scale)  -- YYYY-MM rows
mirror_transaction(id, book_id, date, memo, number, …)
mirror_split(id, book_id, transaction_id, account_id, post_date,
             quantity_minor, quantity_scale, value_minor, value_scale,
             payee_id, reconcile_state, …)      -- the hot read model
mirror_split_tag(split_id, tag_id)
sync_state(book_id, watermark, pulled_at)
outbox(id, book_id, method, path, body_json, idempotency_key, queued_at, summary)
attachment(id, book_id, transaction_id, local_uri, filename, content_type,
           sha256, bytes, state, error)
report_cache(key, json, fetched_at)              -- see report strategy below
picker_usage(kind, entity_id, used_at, use_count) -- device-local, see E
```

Budgets mirror the wire shape (`BudgetOut.months` is `YYYY-MM` → `AmountOut`);
`mirror_budget_month` keeps the plan queryable in exact minor units — "is this
month budgeted?" is one indexed lookup, not a JSON parse. A month that is absent
is unbudgeted (no default).

### Offline book scope: one user-pinned book

The mirror holds **exactly one book** — the one the user marks **"Keep this
book offline"**. Not the last-opened book: switching books while online must
not trigger a changelog pull or rewrite the mirror (that would turn a book
tab-switch into a full sync). Other books are **online-only** live API; offline
they show "this book is not kept offline". Changing the pin drops the previous
book's mirror/outbox/report cache and pulls the new book to head. Multi-book
offline cache is out of scope.

`mirror_split` copies the server's insight ("post_date denormalised onto
splits"): balances and registers become `SUM(quantity_minor) … WHERE account_id
AND post_date ≤ ?` with no join — exact minor-unit arithmetic, never floats.

### Report strategy (reconciled decision)

Two families of reads, deliberately different:

- **Point queries computed locally from the mirror** — account balances as-of a
  date, transaction search, register listings. These are plain aggregates over
  `mirror_split` and can be exact offline. This covers mobile scenarios 2 and 3
  fully offline with no staleness.
- **Multi-commodity reports served from a stale-stamped `report_cache`** —
  balance-sheet, income-statement, period-table, net-worth, holdings,
  **budget-table**. These carry a `ValuationPolicy` (decision #12) with rate
  conversion, unpriced handling and `conversions[]` provenance.
  Re-implementing that in TypeScript would be exactly the second money
  implementation M2/M6 exist to prevent. Cached payloads are refreshed on every
  successful sync and stamped "as of \<time\>"; offline screens show the stamp.
  This covers scenario 1 offline (spending-by-category is a period-table row)
  and scenario 5 offline (budget remaining is `budgetRemaining` over the cached
  budget table) with bounded staleness and identical numbers to web when last
  synced.
- **Same-currency budget remaining can also be derived locally** from
  `mirror_budget_month` + `mirror_split` for the single-category "this month"
  card when the plan and the spend share the report currency — exact, no
  staleness. Where currencies differ, fall back to the cached budget report
  (the plan is converted under the valuation policy).

### Protocol details

- **Watermark** per book in `sync_state`; `GET /books/{id}/changes?since=N&limit_rows=2000`;
  apply each `RevisionBatch` atomically; watermark = `page.to_revision`; loop
  until `page.complete`. A revision is never split.
- **Client UUIDv7 ids** on every create. Mobile needs a UUIDv7 helper — **new in
  `@pymoney/core`** (`ids.ts`, ~20 lines from timestamp +
  `crypto.getRandomValues`). Hermes has no `crypto`, so the app installs
  `react-native-get-random-values` and imports it first in `app/_layout.tsx`;
  `ids.ts` refuses to mint ids without a CSPRNG rather than fall back to
  `Math.random`.
- **Outbox + replay policy** (desktop `offline.py:_replay` is normative):
  - `Idempotency-Key: mobile-<uuidv7>`, generated **once per form instance**,
    stored with the outbox row.
  - **2xx** → dequeue.
  - **4xx that judges the command** (400/404/409/422) → **rejection**: dequeue,
    record `Rejection{command, status, server message, at}`, mark the book for
    rebuild. Rejections are *never merged*.
  - **401** → forget the token, **stop replay, queue untouched** ("discarding a
    queued write because a session expired would be silent data loss").
  - **403 / 408 / 425 / 429 / 5xx / network** → stop replay, queue stays.
  - **Rebuild after rejection**: wipe the book's mirror, re-pull to head,
    re-apply remaining outbox entries locally; entries that now fail locally are
    rejected too — desktop's exact cascade.
- **Rejections surfaced**: a `.banner` on Home + a Sync section in More, with the
  server message shown verbatim ("Errors are the server's"), **Repair** (open
  the draft prefilled from the queued command → re-queue with a *new* idempotency
  key) and **Discard**. Nothing is dropped silently.
- **Sync triggers**: app foreground; pull-to-refresh; after a successful write;
  `expo-background-task` (best-effort — every screen must be correct if it never
  runs); explicit "Sync now".

### Attachments offline (the photo on the train)

Attachments are **not in the changelog**, so they cannot ride the revision
protocol. Separate, smaller queue:

1. Capture → compress → file in `FileSystem.documentDirectory/attachments/<uuid>.jpg`
   (document dir, not cache — it must survive eviction until uploaded).
2. `attachment` row `state: staged`, linked to the transaction's **client
   UUIDv7** immediately — no id rewrite later.
3. `attachment_outbox` drains after the command outbox for the same book
   (`POST /books/{id}/transactions/{tx}/attachments` multipart). Same status
   classification as the outbox.
4. **Idempotency-Key on upload (accepted):** `POST …/attachments` will accept
   `Idempotency-Key` like every other write (small server change, benefits
   desktop too). Until it lands, at most one in-flight upload per attachment id
   and retry only on definite failures. Mobile E4.3 sends the key as soon as
   the endpoint honours it.
5. Thumbnails generated on-device (expo-image-manipulator); full bytes fetched
   on demand when online.

---

## C. Image capture + OCR (nice-to-have, pluggable)

### Capture → attach pipeline

```
FAB / transaction form → "Photo of bill"
  → expo-image-picker (camera or gallery; permissions handled)
  → preview (thumbnail, retake; multi-page for PDFs later)
  → compress: expo-image-manipulator, long edge ≤ 2048px, JPEG q≈0.8
     (HEIC → JPEG here; ≤25MB hard guard before upload)
  → stage locally → link to transaction (client UUIDv7) → upload when online
```

Compression is derived display/upload data only — never touches money. Server
constraints honoured exactly: `image/jpeg|png|gif|webp|heic|heif|tiff|pdf`,
≤25MB, magic-byte sniffed so bytes must match the declared type.

### OCR design (post-v1; server-side when it ships)

**OCR is not in mobile v1** (decided 2026-10-16). When it comes, it is a
**server-side endpoint** — `POST /attachments/{id}/ocr` — not an on-device
model. Once the photo is attached the bytes already live on the server; one
implementation benefits every client (web/desktop can pre-fill too). Capture
without network still stages the image; the *hint* simply waits until online.
Possibly reconsider this - you can't attach an image before you have the
transaction, you can't create the transaction without e.g. the amount which
is in the image. So server-side OCR could create a awkward workflow.

```ts
interface OcrProvider {
  recognize(imageUri: string): Promise<OcrResult>;   // blocks/lines + confidence
}
type OcrDraftHint = {
  payee?: string; amountText?: string; date?: string; currency?: string;
  rawText: string; confidence: number;
};
```

| Option | Where | Privacy | Offline | Quality | Verdict |
|---|---|---|---|---|---|
| Server-side `POST /attachments/{id}/ocr` | server | attached bytes only | no (needs the API) | good; all clients benefit | **chosen post-v1 path** |
| Apple Vision / ML Kit via `@react-native-ml-kit/text-recognition` | device | best | yes | good | not chosen (second implementation; offline hint not required) |
| Tesseract | device | best | yes | mediocre | drop |
| Cloud OCR API (third party) | third party | poor for finance | no | best | reject |

`OcrProvider` stays pluggable so a later client-side provider is still possible;
v1 ships no provider at all. The pre-fill contract below is unchanged whenever
OCR lands.

**Extraction → pre-fill (never authoritative):**

- **Amount**: candidate tokens matching decimal shapes; resolve locale ambiguity
  ("12,34" / "12.34" / "1.234,56") by scoring both parse directions against
  `money.ts:separators` + magnitude plausibility + proximity to total keywords
  (NL/EN: "Totaal", "Total", "Incl.", "BTW", "Te betalen"). Winner goes through
  `ledger.ts:parseDecimal` → **exact BigInt minor units** — never `parseFloat`.
  ≤0.5 confidence → leave blank.
- **Payee**: leading merchant-ish lines, fuzzy-matched against `mirror_payee`
  names → pre-select in the EntityPicker; "Create payee \"…\"" offered.
- **Date**: ISO first, then locale formats; ambiguous → blank.
- **Currency**: symbol/code hints; default to book base currency.

The form shows a "From your photo — please check" tint on pre-filled fields (raw
recognized text one tap away). User confirmation is mandatory; OCR output is a
hint, never a command. OCR failures are silent (form starts blank).

---

## D. Scenario → screen mapping

Navigation skeleton (expo-router):

```
app/(auth)/login.tsx | register.tsx | forgot.tsx
app/(books)/index.tsx                        # book picker
app/(book)/[bookId]/(tabs)/index.tsx         # Home / dashboard
app/(book)/[bookId]/(tabs)/spending.tsx      # spending by category
app/(book)/[bookId]/(tabs)/search.tsx        # transaction search
app/(book)/[bookId]/(tabs)/more.tsx          # sync status, settings, language
app/(book)/[bookId]/transactions/new.tsx     # quick add (also a bottom sheet)
app/(book)/[bookId]/transactions/[txId].tsx  # detail + attachments + edit/delete
app/(book)/[bookId]/accounts/[accountId].tsx # register
app/(book)/[bookId]/attachments/capture.tsx  # camera flow
```

Cross-cutting patterns: pull-to-refresh on every list; **FAB "Add transaction"**
on all tabs; bottom sheets for filters/pickers; `Banner` for sync/rejection
state under a mobile topbar with the 4px gradient ribbon; `.money--negative` /
positive conventions; system dark mode.

| # | Scenario | Screen | Endpoints | Offline |
|---|---|---|---|---|
| 1 | "Spent on gas lately?" | **Spending tab**: period chips (this/last month, 3/12 mo, custom), category cards + bar/pie (Okabe-Ito), tap → filtered register | `GET /reports/period-table?start&end&interval=month`; drill-in `GET /transactions/search?account_id&include_children&start&end` | Full (report cache + local drill-in) |
| 2 | "Current balance" | **Home**: net-worth line, asset/liability cards, favourite accounts, due strip | `GET /reports/balance-sheet`; `GET /accounts/{id}/balance` | **Full, computed locally** |
| 3 | "Find that transaction" | **Search tab**: query + filter sheet (dates, amount range, account + include-children, payee, tag) → detail | `GET /transactions/search?q&amount_min&amount_max&start&end&account_id&include_children&payee_id&tag_id` | **Full, computed locally**. `q` is labelled honestly "Memo or number" — it does not match payee/account names; those are picker filters |
| 4 | "Record this new transaction" | **Quick Add** (FAB → bottom sheet for the 30-second case; full screen for splits): date, payee picker (create-on-the-fly), two legs, one amount typed, second auto-balances via `draftBalance`, tags | `POST /transactions` with `Idempotency-Key` + client UUIDv7; `POST /payees` | **Optimistic**: `validateDraft`, write to mirror as pending, enqueue outbox; "Pending" chip until replayed |
| 5 | "Budget left for food?" | **Home card + Budget section** — real plans from the budget report; tap → filtered register | `GET /reports/budget?start&end`; drill-in `GET /transactions/search?account_id&include_children&start&end` | Full (report cache + `mirror_budget_month`; local drill-in) |
| 6 | "Picture of this bill" | **Capture flow** (C) | `POST …/attachments` multipart; `GET`/`DELETE` attachments | **Staged offline** (B) |

### Budgets — first-class domain (M10)

When this design was first written the domain had no budgets and mobile was
planned to ship a "Spending vs usual" proxy. **Budgets have since shipped as a
real ledger entity** (`core/budget.py`, `SetBudget`/`DeleteBudget`,
`EntityKind.BUDGET` in the changelog, `budget_table` report). Mobile v1
answers the literal question with the same numbers as web and desktop.

**Wire surface (already generated in `@pymoney/core`):**

| Concern | Endpoint / API | Client |
|---|---|---|
| List plans | `GET /books/{id}/budgets` | `api.budgets` |
| One plan | `GET /books/{id}/accounts/{aid}/budget` (404 = none) | `api.budget` |
| Replace whole plan | `PUT …/accounts/{aid}/budget` (`BudgetIn`, `replace=True`) | `api.setBudget` |
| Merge named months | `PATCH …/accounts/{aid}/budget` (`BudgetMonthsIn`; `null` clears a month) | `api.setBudgetMonths` |
| Remove plan | `DELETE …/accounts/{aid}/budget` | `api.deleteBudget` |
| Budget report | `GET /books/{id}/reports/budget?start&end…` | `useBudgetReport` → `BudgetTable` |

Semantics the UI must honour (they are the domain's, not a mobile choice):

- **One plan per account**, `YYYY-MM` → positive allowance in the account's
  natural sign. **Absent month = unbudgeted** — there is no default.
- **`PATCH` is the mobile-friendly write**: one cell is a one-entry patch;
  "same every month" fills explicit months, it does not set a template.
- **Remaining is derived, not carried**: `budgetRemaining(budget, spent)` /
  class-level `budget − spent` from `BudgetTableOut`; no total column is sent —
  `sumAmounts` closes a column walk.
- Placeholder and closed accounts take no budget. Deleting or merging the
  account takes the plan with it.

**v1 UI:**

1. **Home `BudgetCard`** — this month's budgeted categories: spent vs allowed
   vs remaining (`budgetRemaining`), over-budget in `.money--negative`. Tap →
   E2.2-style filtered register. Source: `useBudgetReport` online /
   `report_cache` offline; same-currency remaining may come from
   `mirror_budget_month` for a fresher card.
2. **Spending tab budget strip** — the same figures beside the category cards
   so scenario 1 and scenario 5 share one mental model.
3. **Month editor** (PATCH) — long-press a category or open the budget sheet:
   type a figure → `useSetBudgetMonths` with a one-entry `months` map; clear →
   `null`. Offline: outbox op `patch_budget`, optimistic pending chip, same
   rejection/repair flow as transactions.

**Rejected as end states** (unchanged): device-local limits that fork the
ledger's story; a "budget" label on a 3-month average. Envelopes, rollover and
multi-period plans are **not** in the domain and stay out of mobile scope.

**v1 write scope: month `PATCH` only.** Full-plan `PUT` (replace) and `DELETE`
exist on the generated client and in desktop's outbox, but mobile v1 does not
surface them — "raise food by €50 this month" and "clear October" are the
on-the-go edits; wholesale plan replace / remove stay web/desktop. Offline
writes are therefore `patch_budget` only (M8).

### Additional mobile-first scenarios (beyond the six)

1. **"Split the bill at the table"** — guided equal/unequal split across N
   people in Quick Add, remainder handling exact (the allocator's 334/333/333
   story), live `draftBalance` check. Offline: same as scenario 4.
2. **"Has this charge already been booked?"** — dupe check while queuing at the
   till: warn if a same-amount ±1-day transaction with the same payee exists
   (one mirror query).
3. **"Post the bill that's due today"** — Home's due strip from
   `GET /schedules/due` → one-tap Post/Skip. (Schedules are otherwise out of
   scope for v1; this is the one-tap exception.)
4. **"Photograph the receipt before I lose it"** — capture-first: photo staged
   as an **unassigned receipt**, attached later or "create transaction from this
   receipt" (OCR pre-fill seam). No capture-first path exists in web/desktop.

---

## E. Typeahead everywhere — one EntityPicker

`@pymoney/core` is non-DOM by law, so the component cannot live there — but the
ranking and state machine can and should.

| Layer | Package | Contents |
|---|---|---|
| Behaviour | `@pymoney/core` → `src/picker.ts` | `pickerReducer`, `rankCandidates(input, candidates, recents)` (prefix boost, substring, accent-insensitive), create-option synthesis, keyboard model as data, debounce policy. Fully unit-tested |
| RN visuals | `@pymoney/ui` → `EntityPicker.tsx` | Modal bottom sheet: search `Field`, virtualised listbox, chips, "New payee \"…\"" row, recents. `accessibilityRole="combobox"/"listbox"`, live-region counts, 44pt targets |
| Web (converge later) | `apps/web/src/components/EntityPicker.tsx` | Same reducer + ranking; replaces today's `<datalist>` and search filters' plain `<select>` |
| Desktop (later) | `ui/` QCompleter driven by the same ranking fixtures | Convergence by fixtures |

Data sources (identical online/offline): payees via `GET /payees?search=` /
mirror; tags via `GET /tags?search=` / mirror; accounts via `GET /accounts`
(small, cached whole) filtered client-side by name **and hierarchical `path`**
(`Expenses:Auto:Gas`), `postableOnly` for leg pickers, optional class filter.
Recents/most-used from a device-local `picker_usage` table (UI state, not ledger
state — deliberately not syncable).

**Convergence plan for web/desktop:** `docs/entity-picker.md` (keyboard model +
ranking rules + create-row contract) with golden fixtures (`query → ranked
results`) consumed by both the web vitest suite and `@pymoney/ui` tests.

---

## F. Shared design tokens

Today `frontend/apps/web/src/styles.css` `:root` (light + dark) and
`desktop/src/pymoney_desktop/ui/theme.py` hand-duplicate hex values — and
`theme.py` is **light-only, so the duplication has already drifted**. A third
copy guarantees more drift.

**Recommendation: `@pymoney/tokens` — one JSON source, generated consumers, CI
drift check** (the same pattern as `openapi.json` and `nl.json`):

```
frontend/packages/tokens/
  src/tokens.json        # THE source: colors (light/dark), spacing, radii,
                         # gradient stops, chart palette (Okabe-Ito), type
  src/tokens.ts          # generated: typed consts + RN buildStyle helper
  scripts/generate.mjs   # emits tokens.ts, tokens.css, and theme.py
  tokens.css             # generated: :root + prefers-color-scheme dark
```

- **Web**: `styles.css` imports `tokens.css`; keeps only hand-written rules.
- **Mobile**: `import { tokens, buildStyle } from "@pymoney/tokens"`; ribbon via
  `expo-linear-gradient`.
- **Desktop**: `theme.py` generated (light **and** dark — fixing today's gap).
- **CI**: `npm run tokens && git diff --exit-code` in `make check`.

Rejected: CSS as the source (fragile); a third hand-copy (proven to drift); a
full design-system package (out of scope — tokens only).

---

## G. Architectural decision records (mobile series)

Continuing the README's "decisions, and where they live" convention:

| # | Decision | Where |
|---|---|---|
| M1 | React Native + Expo (dev-client, pinned SDK) is the mobile client — **decided** | `mobile` |
| M2 | `@pymoney/core` reused unchanged; no Dart/Kotlin re-implementation of money/drafts/hooks | `frontend/packages/core` |
| M3 | Offline is sync-to-local-cache (wire mirror + outbox), guarded by `ledger.ts`, not the embedded domain engine | `mobile/src/data`, `@pymoney/sync` |
| M4 | Sync/outbox protocol lives in `@pymoney/sync` + a language-neutral spec + shared conformance fixtures | `frontend/packages/sync`, `docs/sync-protocol.md`, `docs/sync-fixtures/` |
| M5 | expo-sqlite behind a `ReplicaStore` interface; read-optimized mirror schema, not the server schema | `@pymoney/sync/store.ts` |
| M6 | Money stays BigInt minor-unit strings on Hermes; a pre-commit spike proves `**` and `Intl` on both platforms | `@pymoney/core/money.ts` (+ tiny shims) |
| M7 | Bearer token in expo-secure-store (`AuthStore`, `credentials: "omit"`); 401 preserves the outbox and prompts re-login; v1 keeps 14d/7d with no refresh (refresh = v2) | `mobile/src/auth/SecureAuthStore.ts` |
| M8 | Offline write scope v1: transactions, payees, tags, **budget month patches** (`PATCH` budget only — no on-device `PUT`/`DELETE`). Accounts/commodities/prices/schedules admin/reconcile/merges/CSV are online-only screens | `mobile` screens + `@pymoney/sync` command registry |
| M9 | Attachments staged on-device, uploaded by a separate queue (not the changelog); **OCR is post-v1 and server-side** (`POST /attachments/{id}/ocr`), never authoritative; `Idempotency-Key` on attachment upload is accepted | `mobile` capture queue; future server OCR endpoint |
| M10 | Budgets are the server domain (`Budget`, changelog `BUDGET`, `…/reports/budget`); mobile shows and month-PATCH-edits that plan (no on-device `PUT`/`DELETE` in v1) — no device-local limits, no "spending vs usual" proxy | `mobile` Home/Spending budget UI; `@pymoney/core` budget client/hooks; `mirror_budget*` |
| M11 | Design tokens: `@pymoney/tokens` JSON single source, generated CSS/TS/`theme.py`, CI drift check | `frontend/packages/tokens` |
| M12 | i18n reuses `t()` + the server catalogue; `scripts/i18n.py` globs extended; every string gets Dutch; sync-layer errors are typed codes translated at render time | `scripts/i18n.py`, `server/src/pymoney/i18n/nl.json` |
| M13 | Testing: vitest + RN Testing Library; sync conformance fixtures shared with desktop pytest; Maestro e2e against the real API; 90% coverage on `@pymoney/sync`, 85% on app/ui | `mobile/tests`, `frontend/packages/sync/tests` |
| M14 | expo-router + TanStack Query reading through the replica; no Redux; `useSyncStatus` context | `mobile/app`, `src/sync` |
| M15 | EntityPicker: headless reducer in `@pymoney/core/picker.ts`, RN component in `@pymoney/ui`, web converges on the same fixtures | `packages/core/src/picker.ts`, `packages/ui` |

### Full records

**M1 — React Native + Expo.** *Context:* one codebase for both stores; repo is
Python + TS + Qt; `frontend/README.md` anticipates RN. *Decision:* Expo with a
development client (prebuild), pinned SDK, EAS Build for releases. *Positive:*
massive reuse (M2), TS skill match, OTA JS updates. *Negative:* Hermes gaps
(M6), native toolchain tax, iOS background limits. *Alternatives:* Flutter
(rejects reuse), KMP (best native/OCR but new language), PWA (if store presence
is unneeded), MAUI/native×2 (cost). *Status:* **Accepted** (2026-10-16) — Expo-managed RN confirmed.

**M2 — Reuse `@pymoney/core` unchanged.** *Context:* money math, drafts, report
helpers and generated types must not diverge. *Decision:* mobile imports
`@pymoney/core` as-is (workspaces already `packages/*` + `apps/*`); only
additive non-DOM changes allowed (`picker.ts`, `ids.ts`). *Negative:* core is a
shared blast radius — its test discipline must hold. *Alternatives:* fork
(rejected — drift).

**M3 — Offline: sync-to-local-cache.** *Context:* desktop runs `pymoney.core.Book`
locally; Python-on-device is infeasible under M1 (Chaquopy Android-only, BeeWare
abandons M1). *Decision:* mirror wire entities, serve reads locally, validate
writes with `ledger.ts`, queue in the outbox. **One user-pinned book** is
mirrored (not last-used — book switches while online must not re-pull). *Positive:*
offline for the real phone scenarios at a fraction of the cost. *Negative:* no
local enforcement of rounding/valuation/reconciliation — rejected at replay with
Repair; non-pinned books are online-only. *Also documented:* reports beyond
point queries come from a stale-stamped `report_cache` rather than a TS
re-implementation of the valuation policy.

**M4 — Sync logic in `@pymoney/sync` + spec + fixtures.** *Context:* desktop is
the reference; a third ad-hoc copy would rot. *Decision:* TS package + language-
neutral spec + JSON conformance fixtures run in **both** pytest and vitest.
*Negative:* fixtures need maintenance when the wire changes (acceptable — the
wire is CI-checked). *Alternatives:* share Python via Chaquopy (no); a purely
documented spec (unenforceable).

**M5 — expo-sqlite + mirror schema.** *Decision:* expo-sqlite behind
`ReplicaStore`; mirror tables as listed in B. *Alternatives:* WatermelonDB
(second model layer + own sync idiom), the server's SQLAlchemy schema (implies
the engine we chose not to embed), op-sqlite (drop-in later).

**M6 — BigInt money on Hermes (spike-gated).** *Context:* `money.ts` uses
`10n ** n`, BigInt division, `Intl.NumberFormat.formatToParts`/`signDisplay`.
*Decision:* keep BigInt string math as the single money implementation; **before
commit**, run core's money tests on Hermes iOS+Android; if gaps appear, fix
inside `money.ts`. Also: `AmountOut.minor` is a JSON integer — convert to
`BigInt` at the client boundary, never arithmetic on the number form.

**M7 — Auth: secure-store bearer.** *Context:* 32-byte tokens, 14d absolute /
7d idle, no refresh; bearer needs no CSRF. *Decision:* `SecureAuthStore
implements AuthStore` (expo-secure-store); never cookies; on 401 clear the
token, **keep the outbox**, prompt re-login. **v1 accepts this lifetime as-is**
(decided 2026-10-16): re-login pauses sync; **refresh/device tokens are a v2
priority**, not a v1 gate. *Negative:* periodic re-login — product accepts it
for v1.

**M8 — Narrow offline write scope.** *Decision:* v1 offline writes =
transactions + payees + tags + budget **month patches** (`patch_budget` only;
`set_budget`/`delete_budget` are not on-device in v1 — full-plan replace and
plan removal stay web/desktop). Everything else online-only UI. *Positive:*
shrinks the invariant surface and the outbox command registry while covering
the on-the-go edits the scenarios actually need.

**M9 — Attachments + OCR pipeline.** *Decision:* separate attachment queue over
`expo-file-system` staging; uploads keyed to client UUIDv7 transaction ids;
`Idempotency-Key` accepted on attachment upload (server change). **OCR is not
in v1**; when it ships it is **server-side** `POST /attachments/{id}/ocr`
(decided 2026-10-16) behind the same `OcrProvider` / `OcrDraftHint` contract —
hints only (through `parseDecimal` → BigInt minor units; user confirms), never
authoritative. *Rejected:* on-device OCR as the primary path (second
implementation; offline hint not a v1 requirement).

**M10 — Budgets: first-class domain; mobile is just another client.**
*Context:* this design once planned a "Spending vs usual" proxy because the
domain had no budgets. Budgets have shipped: `Budget` (one plan per account,
`YYYY-MM` → minor units, absent = unbudgeted), `SetBudget` (merge months /
`replace=True`) and `DeleteBudget`, changelog `EntityKind.BUDGET`, and
`GET /books/{id}/reports/budget` (`budget_table` = period table + allowance +
derived remaining). *Decision:* mobile displays and PATCH-edits that same plan;
`useBudgetReport` / `budgetRemaining` / `sumAmounts` from `@pymoney/core` are
the only budget maths; offline reads come from `report_cache` (and
`mirror_budget_month` for same-currency remaining), offline writes ride the
outbox as `patch_budget` (v1 write scope is month patches only — no on-device
`PUT`/`DELETE`). *Rejected:* device-local limits (forks the ledger); labelling a
3-month average "budget". *Negative:*
multi-commodity budget figures offline are stale-stamped like every other
report. Envelopes/rollover are not in the domain and stay out of scope.

**M11 — `@pymoney/tokens`.** *Decision:* JSON single source → generated
`tokens.ts`, `tokens.css`, `theme.py` (both schemes), CI drift check.
*Alternatives:* third hand-copy (proven to drift).

**M12 — i18n integration.** *Decision:* `t("…")` from `@pymoney/core/hooks`;
catalogue stays `server/src/pymoney/i18n/nl.json` keyed by English;
`scripts/i18n.py` globs add `mobile/src/**/*.{ts,tsx}`,
`frontend/packages/ui/src/**`, `frontend/packages/sync/src/**`; `make
i18n-check` keeps gating; **sync-layer errors are typed codes, translated at
render time**.

**M13 — Testing strategy.** *Decision:* vitest + `@testing-library/react-native`
(`@pymoney/sync` at 90% — money-adjacent protocol code; app/ui at 85%, matching
desktop); **Maestro** e2e walkthroughs (login, quick-add, offline-queue-and-
reconnect, search, capture) against the real API in the `frontend/e2e` spirit;
sync fixtures run against expo-sqlite via the `ReplicaStore` interface.
*Alternatives:* Detox (brittle).

**M14 — Navigation + data.** *Decision:* expo-router; TanStack Query with
`queryFn`s reading through `LocalLedger` (mirror) and revalidating on sync
events; mutations call the outbox; no Redux. *Positive:* `@pymoney/core/hooks`
work almost verbatim; one cache invalidation story.

**M15 — EntityPicker boundary.** *Decision:* headless reducer + ranking in
`@pymoney/core/picker.ts`; RN visuals in `@pymoney/ui`; web/desktop converge on
`docs/entity-picker.md` + golden fixtures. *Positive:* one behaviour, three
skins; `@pymoney/core` stays non-DOM.

---

## Concrete layout

```
frontend/                              # npm workspaces: packages/*, apps/*
  packages/
    core/        @pymoney/core         # + src/picker.ts, src/ids.ts (UUIDv7); still no DOM
    sync/        @pymoney/sync         # NEW: outbox.ts, replay.ts, watermark.ts,
                                       #      applyBatch.ts, store.ts (ReplicaStore),
                                       #      commands.ts, status.ts
    tokens/      @pymoney/tokens       # NEW: src/tokens.json → tokens.ts, tokens.css, theme.py
    ui/          @pymoney/ui           # NEW (RN): EntityPicker, Money, Card, Field, Banner,
                                       #      Sheet, TagChip, FAB, Screen, SyncBar
  apps/
    web/         @pymoney/web          # unchanged; later adopts picker.ts + tokens.css
mobile/      @pymoney/mobile       # NEW: Expo app
  app/                             # expo-router screens (see D)
  src/
    auth/SecureAuthStore.ts
    data/                          # LocalLedger, mirror migrations, queryFn wiring
    sync/SyncProvider.tsx          # triggers, useSyncStatus, rejection banner data
    ocr/                           # OcrProvider, mlkitProvider.ts, hints.ts
    i18n/AppI18n.tsx
    theme/                         # tokens consumption, scheme hook
  tests/
  e2e/                             # Maestro flows
docs/
  MOBILE.md                            # this document
  MOBILE_PLAN.md                       # phased implementation plan
  sync-protocol.md                     # NEW: language-neutral wire semantics
  sync-fixtures/                       # NEW: conformance JSON (pytest + vitest)
  entity-picker.md                     # NEW: picker behaviour contract
```

Metro notes: workspace TS compiled by `babel-preset-expo`; `@pymoney/core` needs
a `react-native`/`exports` entry pointing at source (it already avoids DOM, so
it typechecks under RN's tsconfig base); `generated/*.json` imports work under
Metro.

---

## Related areas

- [MOBILE_PLAN.md](MOBILE_PLAN.md) — work breakdown, milestones, risks, scope
- [CODEMAPS/ARCHITECTURE.md](CODEMAPS/ARCHITECTURE.md) — current system overview
- `frontend/README.md` — "Adding a mobile or desktop app" contract
- `docs/DESIGN.md` — the existing design decisions
