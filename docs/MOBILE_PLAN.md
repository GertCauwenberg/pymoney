# PyMoney Mobile — Implementation Plan

**Status:** implemented up to E3.2 + E5.1–E5.3 (E3.3 partial: Home quick-add in, its Add tab and prefill params pending); E9.1 flows partially landed
**Last Updated:** 2026-12-06 (E5.3 outbox + rejections landed; all open questions decided — see §5 Decided)
**Companion:** [MOBILE.md](MOBILE.md) — architecture design and ADRs (M1–M15)

Phased work breakdown for the mobile client (Android + iOS). The plan serves
the six on-the-go scenarios first; parity with web/desktop is explicitly out of
scope. Size legend: **S** ≤ 2 days · **M** ≈ 3–5 days · **L** ≈ 1–2 weeks ·
**XL** ≈ 2–4 weeks.

Architecture stances this plan assumes are recorded in MOBILE.md. Decisions
locked in: **Expo-managed React Native** (M1) and **TestFlight + Play internal
only** for v1. Two stances the work breakdown depends on most:

- **Offline = sync-to-local-cache** (wire mirror + outbox + report cache),
  reusing desktop's proven sync semantics; *not* a port of `pymoney.core.Book`.
  **One user-pinned book** offline; others online-only (not last-used).
- **Budgets = the shipped server domain** (`Budget` per account,
  `YYYY-MM` → minor units, `GET …/reports/budget`). Mobile displays and
  **month-PATCH-edits** that plan — no device-local limits, no "spending vs
  usual" proxy. Full-plan `PUT`/`DELETE` stay web/desktop in v1. See E6 and M10.

---

## 1. Work breakdown

### E0 — Foundations

**E0.0 Technical spike — BigInt/Hermes + Metro monorepo + Query on RN** (S)
Throwaway screen in `mobile/`.
- Prove `money.ts`/`ledger.ts` (`parseDecimal`, `formatAmount`, `draftBalance`)
  run on Hermes on both platforms; prove Metro resolves `@pymoney/core` from the
  workspace (`metro.config.js` `watchFolders` + `nodeModulesPaths`); prove
  TanStack Query + bearer `fetch` works; pick expo-router vs React Navigation.
- Deps: none — **first task of the project**.
- Unblocks: everything. If Hermes BigInt fails, the fallback decision (JSC vs a
  decimal-string shim inside `money.ts`) is made *before* E0.1.
- Acceptance: spike screen renders `formatAmount(AmountOut)` correctly on iOS +
  Android simulators; spike notes committed.

**E0.1 Workspace + Expo scaffold** (M) — `mobile/`
- `package.json` (`@pymoney/mobile`), `app.config.ts` (bundle ids
  **`org.pymoney.mobile`**, camera/photo permission strings, splash/icons),
  `metro.config.js`, `babel.config.js`, `tsconfig.json`; Makefile targets
  `mobile-dev`, `mobile-ios`, `mobile-android`, `mobile-check`, `mobile-e2e`,
  `mobile-build` in `mobile/Makefile`. Device floor **iOS 16+ / Android 10+**
  (decided); phone widths only.
- Deps: E0.0. Unblocks: all mobile work, CI wiring.
- Acceptance: `make -C mobile mobile-dev` boots on both simulators;
  `npm run typecheck` runs without errors in `mobile`; shell renders en + nl.

**E0.2 ApiClient + secure auth store** (S) — `src/api/secureAuthStore.ts`, `src/api/client.ts`
- `AuthStore` on expo-secure-store (README contract #1), `ApiClient` with
  `credentials: "omit"` (bearer = no CSRF), `<ApiProvider>` at `app/_layout.tsx`,
  `onUnauthorized` hook point.
- Deps: E0.1. Unblocks: E1, E2, E5.
- Acceptance: `useSession`/`useBooks` render live data; token survives restart.

**E0.3 Design tokens package** (M) — `frontend/packages/tokens/`, `src/theme/`
- Light + dark semantic tables matching `styles.css` (accent `#0b62b8`,
  negative `#bc4700`, positive `#00664f`, ink gradient stops, radii, spacing,
  shadows, font stack); RN StyleSheet factory; drift test against
  `apps/web/src/styles.css` and `desktop/src/pymoney_desktop/ui/theme.py`.
- Deps: E0.1 (parallel with E0.2). Unblocks: all styling; E8 dark mode.
- Acceptance: mobile themes render from `@pymoney/tokens`; drift test fails CI on
  one-sided token changes.

**E0.4 i18n wiring** (S) — `scripts/i18n.py`
- Add `mobile/src/**/*.ts(x)` (and later `packages/ui`, `packages/sync`)
  to `all_keys()` globs; mobile uses `t()` from `@pymoney/core/i18n` +
  `generated/nl.json`.
- Deps: E0.1. Unblocks: every user-visible string.
- Acceptance: `make i18n-check` fails on a mobile string missing Dutch; nl
  renders Dutch in-app. **Rule: the glob lands in the same PR as the first
  mobile screen.**

**E0.5 Test harness** (M) — `mobile/tests/`, jest/vitest config
- Pure-logic tests in the existing root vitest run (no RN imports); component
  tests via jest-expo + `@testing-library/react-native`; `mobile-check` =
  typecheck + both layers, wired into `make -C mobile check`.
- Deps: E0.1. Unblocks: test-first work everywhere; E9.
- Acceptance: a failing mobile test fails `make check`; green on a Linux CI runner.

### E1 — Auth + navigation shell + book selection

**E1.1 Login/session flow** (M) — `app/(auth)/login.tsx`, `src/auth/`
- Email/password via `useLogin`; server error messages verbatim; logout; token →
  `SecureAuthStore`; minimal "forgot password" (`POST /auth/forgot-password`);
  register/activation stay web-only. 401 → banner + route to login, outbox
  untouched.
- Deps: E0.2, E0.4. Unblocks: M0; everything authenticated.
- Acceptance: wrong password shows the server message; login persists across
  restarts; simulated 401 shows "session expired — sign in to sync" and
  re-login resumes.

**E1.2 Navigation shell + book selection** (M) — `app/(tabs)/…`, `app/books.tsx`
- Five-slot tab shell (Home · Search · **Add** (primary) · Spending · More) +
  per-tab stacks; book picker (`useBooks`); **"Keep this book offline" pin**
  (at most one book — see E5.1); last *opened* book id in `expo-sqlite` kv for
  relaunch UX only (never the cache policy); empty state links to web onboarding.
- Deps: E1.1. Unblocks: all per-book screens.
- Acceptance: switching books reloads tabs **without** triggering a mirror
  re-pull (online = live API for non-pinned books); last opened book restored
  on relaunch; pin is visible and only one can be set; correct safe-area
  behaviour on both platforms.

**E1.3 Account deletion + auth edge cases** (S) — `app/settings/account.tsx`
- `DELETE /auth/me` with typed confirmation (store-review requirement); wipe
  local DB + secure storage; shared session-expiry banner.
- Deps: E1.1. Unblocks: E9 store submission.

### E2 — Read-only screens

**E2.1 Home dashboard** (M) — `src/screens/HomeScreen.tsx`, `src/reports/`
- Balances from `useBalanceSheet` + `sectionRows`/`formatAmount`; quick actions
  (Add transaction, Scan receipt — disabled until E4); recent transactions
  (30-day window); sync status chip (hooks for E5); `BudgetCard` slot (E6).
- Deps: E1.2, E0.3. Unblocks: M1; scenario 2.
- Acceptance: balances byte-match the web balance sheet for the same book/date;
  every figure through `formatAmount`; warm-cache render <300ms after E5.

**E2.2 Spending by category** (M) — `src/screens/SpendingScreen.tsx`, `src/reports/CategoryBreakdown.tsx`, `src/screens/CategoryTransactionsScreen.tsx`
- Period presets from `periods.ts` + custom range; data from `usePeriodTable`/
  `useIncomeStatement`; tap category → drill-down via `useTransactionSearch`
  (`account_id` + `include_children` + dates).
- Deps: E2.1. Unblocks: scenario 1; E6 drill-down.
- Acceptance: "gas, last 30 days" in ≤3 taps; totals match the web report;
  drill-down lists exactly the transactions web search returns.

**E2.3 Transaction search** (M) — `src/screens/SearchScreen.tsx`, `src/search/`
- Every criterion: `q` (labelled honestly "Memo or number" — it does **not**
  match payee/account names), `amount_min/max`, `start/end`, `account_id`
  (+`include_children`), `payee_id`, `tag_id`; typeahead pickers (E3.0).
- Deps: E3.0, E2.1. Unblocks: scenario 3.
- Acceptance: all criteria settable; filter state shareable; empty/error/loading
  states; results match web search for identical criteria.

**E2.4 Transaction detail** (S) — `src/screens/TransactionScreen.tsx`
- Date, number, memo, payee, every split leg as stored; attachments list
  (read-only until E4); Edit/Delete (enabled by E3.2); deep link
  `…/transactions/{id}`.
- Deps: E2.3, E2.1. Unblocks: E4, E3.2.
- Acceptance: leg sums match web detail.

### E3 — Transaction entry (the big one)

**E3.0 Typeahead engine + picker** (M) — `frontend/packages/core/src/typeahead.ts` (or `picker.ts`), `mobile/src/components/TypeaheadField.tsx`, `@pymoney/ui`
- Pure `rankCandidates(query, items, keys)` in core (prefix boost, substring,
  accent-insensitive, no DOM) + RN picker: ≤200ms debounce, `GET /payees?search=`
  / `GET /tags?search=`, accounts filtered client-side via `useAccounts` +
  `postableAccounts`; create-on-the-fly (`useCreatePayee`, `useCreateTag`)
  resolving to real new ids; a11y labels, keyboard navigation.
- Deps: E0.2, E0.5. Unblocks: E2.3, E3.1, E6 category picker; E10.
- Acceptance: filter-as-you-type everywhere; created payee/tag resolves to its
  server id; core ranking unit-tested; **typeahead is the only picker pattern
  for account/payee/tag in the app**.

**E3.1 Entry form + draft validation** (L) — `src/screens/TransactionEntryScreen.tsx`, `src/ledger/DraftForm.tsx`
- Date (default today), payee typeahead, memo/number, tag chips, legs list
  (add/remove, account typeahead, amounts through `parseDecimal`), live balance
  pill via `draftBalance`, `validateDraft` problems inline; submit
  `useCreateTransaction` + `draftToTransactionIn` with client UUIDv7 and
  `Idempotency-Key`; server rejection message verbatim.
- Deps: E3.0, E2.2. Unblocks: scenario 4; M3; E5.3 (writes must exist).
- Acceptance: a two-leg expense with payee + category recorded in <30s user
  time; unbalanced/blank-leg/placeholder-account drafts blocked with the same
  messages as web; round-trip values are exact BigInt strings.

**E3.2 Edit + delete transaction** (M) — `draftFromTransaction`, `useUpdateTransaction`, `useDeleteTransaction`
- **In v1 (decided)** — typo fixes and offline rejection repair need them; not
  create-only. Edit preserves ids; delete behind a confirm sheet. Same
  `Idempotency-Key` / outbox rules as create (E5.3).
- Deps: E3.1, E2.4. Unblocks: offline rejection recovery (edit a rejected draft).
- Acceptance: edit round-trips identical amounts; delete confirm is explicit;
  both work offline through the outbox with the usual rejection/repair flow.

**E3.3 Quick-add entry point + prefill seam** (S) — `app/(tabs)/add.tsx`
- Center tab opens entry focused on payee with today's date;
  `prefill: {payee?, amount?, date?, memo?}` route params — the OCR seam (E7).
- Deps: E3.1. Unblocks: scenario 4 speed; E7.
- Acceptance: one tap from Home to a ready form; prefill params documented.

### E4 — Attachments

**E4.1 Camera + gallery capture** (M) — `src/attachments/capture.ts`
- `expo-image-picker` + `expo-image-manipulator`; permission strings in
  `app.config.ts`; **HEIC → JPEG transcode + downscale** to ≲10MB before upload
  (server cap 25MB); multi-photo batch.
- Deps: E2.4. Unblocks: scenario 6.
- Acceptance: capture from camera and gallery; an iOS HEIC photo uploads and
  previews; >25MB blocked client-side with a friendly message.

**E4.2 Upload / download / preview** (M) — `src/attachments/`
- `useAddAttachment` (multipart), `useAttachments`, `useDeleteAttachment`;
  preview via bearer download to an `expo-file-system` disk cache (LRU-bounded)
  because RN `<Image>` cannot attach headers; PDFs via platform viewer.
- Deps: E4.1, E2.4. Unblocks: scenario 6.
- Acceptance: attach → upload → list → preview → delete works online; server
  mime/size errors verbatim; repeat preview works offline from cache.

**E4.3 Offline-queued attachment upload** (S/M) — `src/offline/`, `src/attachments/staging.ts`
- Stage files under `FileSystem.documentDirectory/attachments-staging`; outbox
  rows of kind `attachment`; uploaded when online; reconciled to the transaction.
  Send **`Idempotency-Key`** on `POST …/attachments` (accepted server change —
  until the endpoint honours it: one in-flight upload per attachment id, retry
  only on definite failures).
- Deps: E4.2, E5.3. Unblocks: scenario 6 offline ("snap now, sync later").
- Acceptance: photo taken in airplane mode uploads on reconnect and appears on
  the transaction; staged files cleaned up after success/rejection; retried
  upload does not duplicate when the key is honoured.

### E5 — Offline

**E5.1 Entity mirror + pull sync** (L) — `src/offline/db.ts`, `mirror.ts`, `sync.ts`; `@pymoney/sync`
- **One offline book only** (decided): the mirror, outbox, and report cache hold
  exactly one book — the one the user **pins** ("Keep this book offline"), not
  the last-opened book. Switching books while online does **not** re-pull or
  re-mirror the new book (no sync traffic on every tab switch). Other books are
  online-only live API; offline they show an explicit "not available offline"
  state. Changing the pin wipes the previous book's mirror and pulls the new
  one to head.
- expo-sqlite schema (mirror tables including `mirror_budget` /
  `mirror_budget_month`, plus `sync_state` + `outbox` + `report_cache` per
  MOBILE.md B); pull loop over `GET /books/{id}/changes?since=N` (tombstones
  delete, batches atomic); watermark tracking; triggers: foreground, post-write,
  manual refresh (pinned book only); network state via netinfo. Apply order
  matches `replica.py:apply_batch` (budgets after tags, before prices;
  `BUDGET` deletions after `PRICE`).
- Deps: E0.2 (**start in parallel with E2** — develops against fixtures).
- Unblocks: E5.2, E5.3, M5.
- Acceptance: mirror converges to the server's revision after a pull (tested
  against the real API with seeded changes); amounts never pass through float;
  watermark survives restart; switching to a non-pinned book online issues no
  changelog pull.

**E5.2 Offline read paths** (M) — `src/offline/offlineClient.ts`
- Reads served from mirror/report_cache offline **for the pinned book only**:
  accounts, payees, tags, transactions, books, **budgets**; **local transaction
  search** over mirrored rows (memo/number LIKE + amount/date/account/payee/tag
  filters — faithful to server `q` semantics); point balances computed from
  `mirror_split` (exact minor units); same-currency budget remaining from
  `mirror_budget_month` + `mirror_split`; multi-commodity reports (incl.
  **budget report**) from `report_cache` with "as of \<time\>" stamp;
  server-only actions visibly disabled offline. Non-pinned books offline →
  empty state "this book is not kept offline".
- Deps: E5.1, E2, E3.0. Unblocks: scenarios 1–3, 5 offline (pinned book).
- Acceptance: golden test — identical results online (server) vs offline (local)
  for the supported criteria on a fixture book; every screen shows stale/
  disabled states rather than spinners or errors when offline.
- **Watch (2026-10-30 review):** `useAuthFlag` reads a failed `GET /auth/me`
  probe (network error) as signed-out; offline boot with a valid token must
  keep the session and show cached state — 401 forgets the token, network
  errors do not (M7).

**E5.3 Outbox + optimistic writes + rejections UI** (L) — `src/offline/outbox.ts`, `src/screens/SyncIssuesScreen.tsx`
- `outbox(seq, op, payload, entity_id, idempotency_key, state, error, created_at)`;
  writes apply optimistically with a `pending` marker (client UUIDv7 +
  `Idempotency-Key`); ordered replay; 401 pauses replay until re-login;
  **rejection policy = desktop's**: never merge → mark rejected with the server
  message, wipe the book's mirror and re-pull; pending/rejected counts in app
  chrome; Sync Issues screen with "edit & resubmit" (E3.2) and "discard".
  Command registry includes budget **month patches** only: `patch_budget`
  (see E6.2). `set_budget` / `delete_budget` are not on-device in v1.
- Deps: E5.1, E3.1, E3.2. Unblocks: M5; E4.3; E6.2 offline.
- Acceptance: airplane-mode entry shows instantly, syncs with the same entity id
  on reconnect, survives forced double-replay; a crafted invalid op lands in
  Sync Issues with the verbatim server message and the mirror re-pulls clean; no
  lost writes across app kill.

### E6 — Budgets (real domain; replaces the old "Spending vs usual" proxy)

The server domain has shipped: one `Budget` per account (`YYYY-MM` → positive
allowance, absent month = unbudgeted), `SetBudget`/`DeleteBudget` in the
changelog, `GET …/reports/budget` (`BudgetTableOut`), and client helpers in
`@pymoney/core` (`useBudgetReport`, `useSetBudgetMonths`, `useDeleteBudget`,
`budgetRemaining`, `sumAmounts`). Web edits the plan inline in the report and
draws a budget ring on the expense pie; desktop has `ui/budget.py`. Mobile v1
answers scenario 5 with those same numbers.

**E6.1 Budget display + Home card** (M) — `src/screens/HomeScreen.tsx` (card), `src/reports/BudgetStrip.tsx`
- `BudgetCard` on Home: this month's budgeted categories from `useBudgetReport`
  (`start`/`end` = `periodFor("this-month")`), each row spent vs allowed vs
  `budgetRemaining`; totals via `sumAmounts` (the wire sends no total column);
  over-budget styled `.money--negative`; tap → E2.2-style filtered register
  (`account_id` + `include_children` + dates).
- Spending tab budget strip beside the category cards (shared figures — one
  mental model for scenarios 1 and 5).
- Offline: `report_cache` copy of `BudgetTableOut` (stale stamp); same-currency
  "left this month" may be derived from `mirror_budget_month` + `mirror_split`
  for a fresher card. Every figure through `formatAmount` / `formatMinor` —
  never floats.
- Deps: E2.2, E0.3, E5.1 (offline freshness). Unblocks: scenario 5 (literal).
- Acceptance: "budget left for food?" answerable in ≤2 taps; remaining
  byte-matches the web budget report for the same book/period; works offline
  from cache with "as of" stamp.

**E6.2 Budget month editing (PATCH)** (M) — `src/screens/BudgetEditSheet.tsx`, `useSetBudgetMonths`
- The mobile-native write: one cell is a one-entry `BudgetMonthsIn` patch
  (`months: {"2026-10": "45.00"}` / `null` to clear). Long-press a budget row or
  open the edit sheet; account via E3.0 typeahead if creating a plan for a new
  account; "same every month" fills the months on screen with **explicit**
  figures (there is no template in the domain).
- Idempotency-Key + client UUIDv7 like every write; offline → outbox op
  `patch_budget` (optimistic pending chip, rejection/repair flow from E5.3).
  **v1 write scope is month `PATCH` only** (decided): `PUT` (replace whole
  plan) and `DELETE` are **not** on-device — wholesale replace / plan removal
  stay web/desktop. A later product change can add them (backlog).
- Placeholder/closed accounts are not budgetable (server enforces; UI greys the
  row as web/desktop do).
- Deps: E6.1, E3.0, E5.3 (for offline). Unblocks: budgets editable without
  desktop; M8 budget write scope.
- Acceptance: edit one month online and offline; clear a month removes just
  that entry; rejected patch appears in Sync Issues with the verbatim server
  message; amounts round-trip as exact minor-unit strings.

### E7 — OCR pre-fill (NOT in v1 — post-v1, server-side)

**Decided (2026-10-16):** OCR is postponed past v1. When it ships, it is a
**server-side** `POST /attachments/{id}/ocr` (not on-device ML Kit/Vision).
The client keeps the `OcrProvider` / pre-fill seam (E3.3) so it can plug in
without redesign.

**E7.0 Server OCR endpoint** (M, post-v1 — server work first) — `server/` + OpenAPI
- `POST /attachments/{id}/ocr` → structured hint (`payee`, `amountText`, `date`,
  `currency`, `rawText`, `confidence`). All clients benefit; images already on
  the server once attached. Accurate amount/date/merchant on nl + en receipts
  (target ≥80% on a 20-receipt spike set per locale before any UI ships).
- Deps: v1 shipped; attachment bytes already on server.
- Unblocks: E7.1. Acceptance: endpoint + generated types + accuracy notes.

**E7.1 Pre-fill pipeline** (M, post-v1) — `src/ocr/prefill.ts`
- After capture/upload, call the server OCR; parse amount/date/merchant with
  **locale-aware** separators (nl `12,34` vs en `12.34` vs `1.234,56`),
  fuzzy-match payees via the typeahead ranking, fill `TransactionEntryScreen`
  `prefill` params — every field a suggestion the user confirms; never
  auto-submit; amount through `parseDecimal` → exact BigInt minor units.
- Deps: E7.0, E4.1, E3.3.
- Acceptance: ≥80% correct amount prefill on the spike set per locale; a wrong
  prefill can never silently corrupt a draft.

*Not built:* on-device OCR as the primary path (second implementation, offline
hint not required). The provider interface stays pluggable if that changes.

### E8 — Polish

**E8.1 Dark mode + theming pass** (S/M) — system preference + manual override;
audit both themes against `@pymoney/tokens` dark variants; no hardcoded colours
outside the theme module.
**E8.2 Accessibility audit** (M) — Dynamic Type, screen-reader labels/focus
order, ≥44pt targets, AA contrast both themes, reduced-motion; run the
`accessibility` skill checklist on both platforms; VoiceOver + TalkBack pass on
the six scenarios.
**E8.3 Empty/error/offline states + motion + store assets** (M) — state matrix
per screen (loading/empty/error/offline/stale), skeletons, transitions, app
icons, splash, store metadata in en + nl.

### E9 — Testing + CI + release

**E9.1 E2E flows (Maestro)** (M) — `mobile/e2e/*.yaml`
- 6–8 happy-path flows mapped 1:1 to the target scenarios (login, balances,
  spending drill-down, search, quick-add, offline-queue-and-reconnect, capture),
  run against the real API (reuse the `frontend/e2e` boot pattern) on iOS
  simulator + Android emulator.
- Acceptance: one flow file runs on both OSes; green on a macOS CI job.

**E9.2 CI integration** (S/M) — `mobile/Makefile`, CI config
- Linux job runs `mobile-check` inside `make check` (`make i18n-check` unchanged);
  macOS job runs `mobile-e2e` nightly + before releases; coverage floor matching
  `apps/web`'s gate (90% on `@pymoney/sync`, 85% on app/ui).
- Acceptance: `make check` remains the single entry point; mobile regressions
  block CI.

**E9.3 Release pipeline** (M) — EAS
- EAS Build profiles (`dev`, `internal`, `release`), `eas submit` → **TestFlight
  + Google Play internal track only** (decided for v1); git-tag versioning;
  privacy manifest / data-safety declarations (**no crash reporting / analytics
  in v1** — decided); public store launch is a later release, not a v1 gate.
- Acceptance: installable builds on real devices from both internal tracks;
  reproducible build from a tag.
- **Watch (2026-10-30 review):** release builds must refuse a non-`https`
  `EXPO_PUBLIC_API_BASE` (the export-compliance claim assumes HTTPS-only);
  trim Android permissions to the minimum for store review — drop
  `READ_EXTERNAL_STORAGE` / `WRITE_EXTERNAL_STORAGE`, keep camera +
  `READ_MEDIA_IMAGES` (E4.1).

### E10 — Backlog: converge web/desktop (OPTIONAL, never blocking)

- **E10.1 Typeahead everywhere** (M/L): web replaces ad-hoc datalists with a
  picker driven by `core/picker.ts`; desktop `QCompleter` adopts the same
  ranking rules (golden fixtures shared across TS/Python).
- **E10.2 Token generation** (M): generate `styles.css` `:root` and `theme.py`
  from `@pymoney/tokens`, retiring the drift test.
- **E10.3 Server improvements** (M each, each needs its own design decision):
  `limit`/`cursor` on `GET /transactions/search` (today: unbounded,
  client-sliced); device/refresh tokens (**v2 priority** — not in v1).
  *Attachment `Idempotency-Key` is accepted work (E4.3), not an open item.*

---

## 2. Implementation order

```
Week 1        E0.0 spike → E0.1 → E0.2 ─┬─ E0.3, E0.4, E0.5 (parallel)
                                        │
Track A (UI)          E1.1 → E1.2 → E2.1 → E2.2 ─┐
Track B (offline)     E5.1 ──────────────────────┤ (parallel from here)
Track C (kit)         E3.0 ←─────────────────────┤
                                                  ▼
                          E2.3 → E2.4 → E3.1 → E3.2 → E3.3
                                   │           │
                                   ▼           ▼
                                 E4.1 → E4.2 → E5.3 → E4.3
                                          │
                          E6.1 → E6.2 ────┤   E7 ∥ post-v1 (server OCR → prefill)
                                          ▼
                            E8.1–E8.3 (continuous + final pass)
                                          ▼
                            E9.1 → E9.2 → E9.3   …  E10 (never blocking)
```

**Strictly sequential:** E0.0 → E0.1 → E0.2 → E1.1 → E1.2 (every screen needs
auth + book context); E3.1 → E5.3 (the outbox needs writes to queue); E5.3 →
E4.3 (queued uploads ride the outbox).

**Parallel-safe:** E5.1 (offline engine) starts as soon as E0.2 lands — it
develops against fixtures and needs no screens; E0.3/E0.4/E0.5 fan out over E1;
E3.0 can be pulled forward to unblock E2.3; E6.1 is independent of E3/E4 given
E2.2 and only needs the shipped budget hooks; **E7 is post-v1 and must never
block the critical path**; E8 polish accrues with each
screen and gets one final pass.

### Critical path

`E0.0 → E0.1 → E0.2 → E1.1 → E1.2 → E2.1 → E3.0 → E3.1 → E5.3 → E9.3`
(Foundations → auth shell → dashboard → typeahead → entry → offline writes →
release.) Pulling E5.1 left and starting E3.0 early shortens it; E4 and E6 hang
off it but don't extend it if staffing allows one parallel track.

### Milestones (demo-able)

| Milestone | After | Demo outcome |
|---|---|---|
| **M0** | E0 + E1 | Installable build on both simulators: log in, pick book, see the shell |
| **M1** | + E2.1 | *"First installable build that can log in and show balances"* — start internal distribution. Scenario 2 |
| **M2** | + E2.2, E2.3, E2.4, E3.0 | Search + spending-by-category + detail online. Scenarios 1–3 |
| **M3** | + E3 | Record a transaction with typeahead everywhere. Scenario 4 |
| **M4** | + E4 | Photograph a bill and attach it. Scenario 6 online |
| **M5** | + E5 | Airplane-mode demo: cached balances, offline search, queued entry, reconnect sync, Sync Issues rejection UI |
| **M6** | + E6, E8, E9 | Real budget left / spent / remaining; month PATCH edits; polish; store submission. **v1.0** |

---

## 3. Risk register

| # | Risk | Impact | Mitigation |
|---|---|---|---|
| 1 | **Budget feature creep** (envelopes, rollover, multi-period, inventing limits the domain does not have) | Medium | E6 is display + PATCH of the shipped `Budget` only; anything beyond monthly per-account plans needs a **server domain change first** (separate design doc); device-local limits stay rejected |
| 2 | **Offline sync complexity** (desktop needed ~1900 lines) | High | Mobile does **not** port `Book`: mirror + report cache + outbox; reuse desktop's semantics verbatim (watermark, UUIDv7, `Idempotency-Key`, ordered replay, rejection = wipe + re-pull); E5.1 starts early and is integration-tested against the real `GET /books/{id}/changes` |
| 3 | **BigInt on Hermes** (`money.ts` is BigInt-native; engines vary) | High | E0.0 spike is the *first* task; pin a RN/Hermes version proven to run `formatAmount`/`parseDecimal` on both platforms; fallback: JSC or a decimal-string shim behind existing `money.ts` signatures — **never floats** |
| 4 | **Camera/HEIC/25MB pipeline** (iOS HEIC; huge photos; RN Image can't send `Authorization`) | Medium | HEIC→JPEG transcode + downscale to ≲10MB (E4.1); pre-upload size guard; preview via bearer download to disk cache (E4.2); e2e with a real HEIC fixture |
| 5 | **OCR accuracy + locale decimals** (nl `12,34` vs en `12.34`, receipt noise) | Low (post-v1) | OCR not in v1; when it ships it is server-side with its own accuracy gate (≥80% on 20 receipts/locale); every prefill is a confirmed suggestion; parsing via `parseDecimal` with explicit locale |
| 6 | **App store review** (camera/photo permissions, privacy manifest, account deletion, export compliance) | Medium | Permission strings + privacy manifest in `app.config.ts` from E0.1; `DELETE /auth/me` flow (E1.3, endpoint exists); TestFlight + Play **internal only** for v1 (decided — public launch later); HTTPS-only → standard export exemption |
| 7 | **Token expiry without refresh** (14d/7d; offline users hit 401) | Medium | Accepted for v1 (decided): 401 pauses the outbox with "sign in to sync"; re-login resumes replay — idempotency keys make retries safe. Refresh/device tokens are a **v2 priority** (E10.3), not a v1 gate |
| 8 | **Three clients' i18n goes red** | Medium | `scripts/i18n.py` glob in the **same PR as the first mobile screen** (E0.4); every mobile string lands with its Dutch key; `make i18n-check` stays the gate |
| 9 | **2-platform testing matrix / flaky device e2e** | Medium | One shared JS suite; Maestro (single YAML per scenario, both OSes); cap e2e at 6–8 happy paths, nightly macOS job; camera paths on a short manual device checklist |
| 10 | **Full-parity temptation** ("just add the CSV wizard…") | High (socially) | The OUT list below is normative; acceptance criteria are scenario-shaped; parity requests go to E10/backlog and need explicit approval |

*Watch-list:* Metro monorepo resolution (E0.0/E0.1 acceptance); attachments
absent from the changelog (separate channel — E4.3/E5); `transactions/search`
has no cursor/limit (client-slice recent lists; E10.3); optimistic-mirror drift
on rejection (covered by wipe-and-re-pull).

---

## 4. Scope guardrails

### OUT of scope for mobile v1 (normative)

- **CSV import wizard** and **KMyMoney import** — desk work
- **Quotes / prices / investments**: price editor, quote providers, fetch-quotes,
  holdings, net-worth report, stock splits
- **Schedules** administration (list, create, edit) — except the one-tap
  "post the due bill" from the Home due strip
- **Sharing & book admin**: grants UI, book create/delete, account create/rename/
  move/merge/close, payee merge, tag/commodity editors (beyond create-on-the-fly
  payee/tag in the entry form), import-mapping
- **Reconciliation** (`/accounts/{id}/reconcile`, split reconcile marks) and the
  full **register with running balances** (a filtered transaction list suffices)
- **Account lifecycle & audit**: history viewer, integrity check
- **Auth beyond login/logout**: registration, activation, resend-activation (web
  links instead; minimal "forgot password" *request* is in)
- **Reports beyond** balance glance + spending-by-category + **budget
  left/spent/remaining**: net worth, holdings, amortisation, strict/lenient
  valuation toggles
- **Budget concepts the domain does not have**: envelopes, rollover,
  multi-period plans, device-local "limits on this phone"
- **Platform extras**: Face ID/app lock, widgets, watch app, share extension,
  iPad/tablet layouts (phone only — iOS 16+ / Android 10+,
  `org.pymoney.mobile`), **multi-book offline cache**
  (v1 = one user-pinned book only — see Decided)
- **Budget concepts the domain does not have**: envelopes, rollover,
  multi-period plans, device-local "limits on this phone"
- **On-device OCR** — not chosen; post-v1 OCR is **server-side** (decided)
- **Crash reporting / analytics** — none in v1 (decided)
- **Refresh/device tokens** — v2 priority, not v1 (decided)
- **Server changes of any kind** except **attachment `Idempotency-Key`**
  (accepted — small change, ships with/for E4.3) and later E10.3 items.
  The budget domain itself is **done** and is not a mobile work item.

### Later (ordered backlog)

1. **E7 OCR pre-fill** (post-v1; **server** `POST /attachments/{id}/ocr` first)
2. **Budget UX polish** (not new domain): expense-pie budget ring (web's
   `CategoryPieReport`); `useBudgetReport` drill presets; **optional later**
   full-plan `PUT`/`DELETE` sheet (out of v1 — PATCH is enough)
3. **E10**: shared typeahead on web/desktop; token generation for `styles.css`/
   `theme.py`
4. CSV export of reports (`rowsToCsv` in core is nearly free if requested)
5. Server: **refresh/device tokens (v2 priority)**; `limit`/`cursor` on
   transaction search. *(Attachment `Idempotency-Key` is accepted work, not
   backlog — see E4.3.)*
6. Share extension ("share a receipt to PyMoney"), widgets, app lock
7. Schedules "post due occurrence" polish; reconciliation glance
8. In-app registration; multi-book offline cache (beyond one pinned book); tablet layouts

---

## 5. Open questions for the human

*All questions decided as of 2026-10-16 — see **Decided** below.*

### Decided

| # | Question | Decision | When |
|---|---|---|---|
| — | **Framework** (was #1) | **Expo-managed React Native** at `mobile` (dev-client / prebuild, pinned SDK — M1). Reuses `@pymoney/core` unchanged; bare RN / non-RN rejected. | 2026-10-16 |
| — | **Distribution target** (was #2) | **TestFlight + Google Play internal only for v1.** Public store launch is a later release, not a v1 gate (E9.3 sized for internal tracks). | 2026-10-16 |
| — | **Budget editing depth** (was #2 of an earlier list) | **Month `PATCH` only in v1.** Display (E6.1) + one-cell `BudgetMonthsIn` patches (E6.2). Full-plan `PUT` / `DELETE` stay web/desktop; optional later in backlog. | 2026-10-16 |
| — | **Offline book scope** (was #4) | **One user-pinned book** is mirrored ("Keep this book offline"). Not last-used — switching books while online must not re-pull. Other books are online-only; offline they show "not kept offline". Multi-book cache stays out. | 2026-10-16 |
| — | **Transaction edit/delete** (was #3) | **In v1.** Create/edit/delete transactions; not create-only. Rejections and typo fixes need E3.2; offline via the same outbox. | 2026-10-16 |
| — | **Session lifetime** (was #2) | **v1: 7-day idle / 14-day absolute, no refresh token.** Re-login pauses sync; outbox preserved. **Refresh/device tokens are a v2 priority**, not a v1 gate (stay E10.3 until then). | 2026-10-16 |
| — | **Crash reporting / analytics** (was #3) | **None in v1** (privacy-maximal). No Sentry, no platform analytics. Store privacy / data-safety forms claim none. Platform crash vitals only if the store requires them later. | 2026-10-16 |
| — | **OCR placement** (was #1) | **Not in v1.** Post-v1 it is **server-side** `POST /attachments/{id}/ocr` (not on-device). Offline capture still stages photos; hints wait for the API. | 2026-10-16 |
| — | **Device floor & naming** (was #2) | **iOS 16+ / Android 10+**; **no iPad/tablet in v1** (phone widths only); bundle ids **`org.pymoney.mobile`**. | 2026-10-16 |
| — | **Attachment upload idempotency** (was #3) | **Yes — accept `Idempotency-Key` on `POST …/attachments`.** Small server change; benefits desktop too. E4.3 sends it; until then one in-flight upload per id. | 2026-10-16 |

---

## Related areas

- [MOBILE.md](MOBILE.md) — architecture design and ADRs (M1–M15)
- [CODEMAPS/INDEX.md](CODEMAPS/INDEX.md) — current codebase navigation
- `frontend/README.md` — "Adding a mobile or desktop app" contract
- Root `README.md` — install and configuration; design decisions in `docs/DESIGN.md`
