# Replica sync protocol

**Status:** implemented (pull/apply 2026-11; outbox/replay E5.3, 2026-12).
**Implementations:** desktop `desktop/src/pymoney_desktop/{replica,offline}.py`
(reference), `frontend/packages/sync` (`@pymoney/sync`), mobile's expo-sqlite
mirror (`mobile/src/offline/`). **Enforcement:** the conformance fixtures in
[`sync-fixtures/`](sync-fixtures/) run in every implementation's test suite.

A replica (mobile's SQLite mirror) converges to the server's ledger state by
pulling the per-book changelog and applying it. The server is authoritative;
the wire contract is `server/docs/openapi.json` (`SyncPageOut` /
`SyncBatchOut` / `DeletionOut`). Nothing in this document redefines the wire —
it defines what a replica *does* with it.

## 1. Canonical mirror state

A mirror holds the **canonical form** of each entity: the wire entity minus
derived display fields, with optional fields canonicalised to be always
present. Fixtures compare this form (`MirrorState` in `@pymoney/sync/types.ts`):

| Kind | Dropped (derived) | Canonicalised optionals |
|---|---|---|
| any `AmountOut` | `text`, `commodity` | — |
| any `RateOut` | `approx` | — |
| BOOK | — | `role: string \| null` |
| ACCOUNT | `commodity` (code string) | — |
| BUDGET | `currency` (code string) | `months: {}` |
| PRICE | `base`, `quote` (code strings) | — |
| SCHEDULE | `recurrence_text`, `upcoming` | `last_occurrence`/`next_due`/`total_occurrences` → `null` |
| TRANSACTION | `currency` (code string) | splits: `price`/`implied_price` → `null`, `tag_ids` → `[]` |

Money is **never a float**: `minor`/`scale`/`num`/`den` are exact integers and
the mirror stores them as such. Nested schedule structures (`recurrence`,
`template`) are carried verbatim.

The mirror holds **exactly one book** (the user-pinned offline book). Every
write to it is a write to that book's state; `wipe()` drops everything.

## 2. Pull

```
since = watermark(book) or 0
loop:
  page = GET /books/{id}/changes?since=since&limit_rows=2000
  for batch in page.batches: apply(batch)        # one at a time, atomic
  since = max(page.to_revision, since)
  watermark(book) = since                        # after the page's batches
  until page.complete or page.batches is empty
```

- **Watermark** = the revision the mirror has fully applied. It advances only
  after every batch of a page landed; a crash mid-page replays the page
  idempotently. It survives restarts.
- **A revision is never split** across pages (`limit_rows` is a soft cap).
- `since` is `0` for the initial pull of a newly pinned book.

## 3. Applying one batch

`SyncBatchOut` is everything one command changed — the unit of atomicity.
Inside **one store transaction**, matching desktop's `replica.py:apply_batch`:

1. **upserts**, in order:
   `COMMODITY → ACCOUNT → PAYEE → TAG → BUDGET → PRICE → SCHEDULE → TRANSACTION`
   (children after parents),
2. **deletions** (`DeletionOut`: kind + id tombstones), in order:
   `TRANSACTION → SCHEDULE → PRICE → BUDGET → TAG → PAYEE → ACCOUNT → COMMODITY`
   (children before parents),
3. **book settings** (`batch.book`, when present).

Consequences:

- Re-applying a batch is a no-op (upsert by id overwrites the same row;
  removing an absent id does nothing) — the idempotence a crash replay needs.
- A deletion wins over an upsert of the same id in the same batch (it is
  applied last). The server dedupes so this should not occur.
- Upserts replace rows wholesale: a transaction's splits, and a budget's
  month map, are exactly what the entity carries — never merged.
- Tombstones of kinds outside the deletion order (BOOK, unknown future kinds)
  are skipped. Upsert fields a client does not know are ignored: **an old
  replica converges only for the entity kinds it models.**

## 4. Convergence and identity

Entity ids are **client-chosen UUIDv7** on every create (RFC 9562): the same
id written twice is the same row, so optimistic writes (once queued) and their
replay converge on one entity. The server assigns `revision` (per-book,
monotonic, one command = one revision); replicas store it but never compute it.

## 5. Divergence

If `GET /changes?since=N` fails with **422** while `N > 0`, the watermark is
ahead of the server's head (restored backup, wrong book). The replica does
what desktop's rebuild does: **wipe the mirror and re-pull from 0, once.** A
second 422 on the re-pull is an error (fail loud, never loop). Any other
failure (network, 401, 5xx) stops the pull with the watermark untouched —
the next trigger resumes.

## 6. Outbox replay (implemented in E5.3)

Writes that cannot reach the server queue in an outbox (op, method, path,
body, `idempotency_key`, queued_at, summary). One command = one HTTP request.
`Idempotency-Key: mobile-<uuidv7>` (desktop: `desktop-<uuidv7>`) is generated
**once per form instance** and reused on retry, so replay cannot double-post.
Replay sends in queue order and classifies each response:

| Response | Action |
|---|---|
| 2xx | dequeue |
| 400 / 404 / 409 / 422 | **rejection**: dequeue, record `{command, status, server message, at}`, mark the book for rebuild |
| 401 | forget the token, **stop replay**, queue untouched |
| 403 / 408 / 425 / 429 / 5xx / network error | stop replay, queue untouched |

Rejections are **never merged**: after a rejection the book is wiped,
re-pulled to head, and the remaining queue re-applied locally (entries that
now fail locally are rejected too). Every rejection is surfaced with the
server's message verbatim; the user may repair (re-queue with a **new**
idempotency key) or discard — never silently dropped.

## 7. Change history

- 2026-11 — pull/apply specified and implemented (`@pymoney/sync`, mobile
  mirror); replay half specified ahead of E5.3.
- 2026-12 — replay half implemented (E5.3): the outbox and command registry
  in `@pymoney/sync`, the replay state machine with this section's
  classification, and the optimistic mirror effects of queued commands.
  `docs/sync-fixtures/outbox.json` pins the queue-state transitions.
