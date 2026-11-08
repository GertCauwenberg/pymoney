/**
 * Wire entity → canonical mirror entity. The mirror keeps exact minor units
 * and ids; derived display fields (`text`, `approx`, code strings that merely
 * repeat an id's commodity) are dropped — they are recomputed at render time.
 * Fixtures in `docs/sync-fixtures/` are written in this shape.
 */
import type { Amount, Rate, Split, Transaction } from "@pymoney/core";

import type {
  EntityKind,
  EntityMap,
  MirrorAmount,
  MirrorBudget,
  MirrorRate,
  MirrorSplit,
  MirrorStateOf,
  MirrorTransaction,
} from "./types";

function amount(a: Amount): MirrorAmount {
  return { commodity_id: a.commodity_id, minor: a.minor, scale: a.scale };
}

function rate(r: Rate): MirrorRate {
  return { num: r.num, den: r.den };
}

function maybeRate(r: Rate | null | undefined): MirrorRate | null {
  return r == null ? null : rate(r);
}

function split(s: Split): MirrorSplit {
  return {
    id: s.id,
    account_id: s.account_id,
    action: s.action,
    memo: s.memo,
    number: s.number,
    payee_id: s.payee_id,
    reconcile_date: s.reconcile_date,
    reconcile_state: s.reconcile_state,
    price: maybeRate(s.price),
    implied_price: maybeRate(s.implied_price),
    quantity: amount(s.quantity),
    value: amount(s.value),
    tag_ids: [...(s.tag_ids ?? [])],
  };
}

function transaction(t: Transaction): MirrorTransaction {
  const { currency: _currency, splits, ...rest } = t;
  return { ...rest, splits: splits.map(split) };
}

function budget(b: EntityMap["BUDGET"]): MirrorBudget {
  const { currency: _currency, months, ...rest } = b;
  const out: Record<string, MirrorAmount> = {};
  for (const [ym, value] of Object.entries(months ?? {})) out[ym] = amount(value);
  return { ...rest, months: out };
}

/** The canonical form of one upserted entity. Idempotent: normalise ∘ normalise = normalise. */
export function normaliseEntity<K extends EntityKind>(kind: K, entity: EntityMap[K]): MirrorStateOf<K> {
  switch (kind) {
    case "BOOK": {
      const b = entity as EntityMap["BOOK"];
      return { ...b, role: b.role ?? null } as unknown as MirrorStateOf<K>;
    }
    case "COMMODITY":
    case "PAYEE":
    case "TAG":
      return { ...entity } as unknown as MirrorStateOf<K>;
    case "ACCOUNT": {
      const { commodity: _commodity, ...rest } = entity as EntityMap["ACCOUNT"];
      return rest as unknown as MirrorStateOf<K>;
    }
    case "BUDGET":
      return budget(entity as EntityMap["BUDGET"]) as unknown as MirrorStateOf<K>;
    case "PRICE": {
      const { base: _base, quote: _quote, ...rest } = entity as EntityMap["PRICE"];
      return { ...rest, rate: rate((entity as EntityMap["PRICE"]).rate) } as unknown as MirrorStateOf<K>;
    }
    case "SCHEDULE": {
      const { recurrence_text: _text, upcoming: _upcoming, ...rest } = entity as EntityMap["SCHEDULE"];
      return {
        ...rest,
        last_occurrence: rest.last_occurrence ?? null,
        next_due: rest.next_due ?? null,
        total_occurrences: rest.total_occurrences ?? null,
      } as unknown as MirrorStateOf<K>;
    }
    case "TRANSACTION":
      return transaction(entity as EntityMap["TRANSACTION"]) as unknown as MirrorStateOf<K>;
  }
}
