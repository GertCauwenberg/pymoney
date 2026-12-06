/**
 * The optimistic mirror effect of a queued command (E5.3): what the write
 * makes the mirror show before the server has confirmed it. Pure builders —
 * the caller reads the base rows and applies the effect to the store.
 *
 * Money never becomes a float here: a leg's exact decimal string is parsed
 * into integer minor units (`parseDecimal`), and the residual leg of a
 * balanced draft gets the negated sum, exactly as the server books it. When
 * the mirror cannot value a command (a commodity or account it has not
 * pulled) the builders answer `null` — show nothing extra and let the pull
 * after the replay converge, never an invented figure. An update or delete
 * whose transaction is gone answers `"gone"`: it depended on what the server
 * refused, so it is refused too — desktop's rebuild cascade (MOBILE.md B).
 */
import { minorToDecimal, parseDecimal } from "@pymoney/core";
import type { BudgetMonthsIn, LegIn, TransactionIn, TransactionUpdateIn } from "@pymoney/core";

import type { MirrorAmount, MirrorBudget, MirrorSplit, MirrorTransaction } from "./types";
import type { OutboxEntry } from "./outbox";

/** What the builders need to know about the book to value a command. */
export interface OptimisticRefs {
  /** The book's base commodity, for commands that omit `currency_id`. */
  baseCurrencyId: string | null;
  /** `minor_unit_factor` by commodity id. */
  factors: ReadonlyMap<string, number>;
  /** `commodity_id` by account id. */
  accountCommodity: ReadonlyMap<string, string>;
}

export type OptimisticEffect =
  | { entityKind: "TRANSACTION"; action: "upsert"; entity: MirrorTransaction }
  | { entityKind: "TRANSACTION"; action: "remove"; id: string }
  | { entityKind: "BUDGET"; action: "upsert"; entity: MirrorBudget };

/** What one queued command does to the mirror. */
export type OptimisticOutcome =
  | { kind: "effect"; effect: OptimisticEffect | null }
  | { kind: "gone" };

function amountFrom(text: string, commodityId: string, factor: number): MirrorAmount | null {
  const minor = parseDecimal(text, factor);
  return minor === null ? null : { commodity_id: commodityId, minor: Number(minor), scale: factor };
}

/**
 * Legs as mirror splits. One blank value is the residual leg — it receives
 * the negated sum of the rest, exactly as the server books it. Anything the
 * mirror cannot value fails the whole build: a half-valued transaction is
 * worse than none.
 */
function splitsFromLegs(
  legs: readonly LegIn[],
  currencyId: string,
  refs: OptimisticRefs,
  mintSplitId: () => string,
): MirrorSplit[] | null {
  const factor = refs.factors.get(currencyId);
  if (factor === undefined) return null;

  const values: (MirrorAmount | null)[] = [];
  let sum = 0n;
  for (const leg of legs) {
    if (leg.value == null) {
      values.push(null);
      continue;
    }
    const amount = amountFrom(String(leg.value), currencyId, factor);
    if (amount === null) return null;
    values.push(amount);
    sum += BigInt(amount.minor);
  }
  const residual = values.filter((v) => v === null).length;
  if (residual > 1) return null;

  const splits: MirrorSplit[] = [];
  for (const [i, leg] of legs.entries()) {
    const accountCommodity = refs.accountCommodity.get(leg.account_id);
    if (accountCommodity === undefined) return null;
    const accountFactor = refs.factors.get(accountCommodity);
    if (accountFactor === undefined) return null;

    let value = values[i] ?? null;
    if (value === null) {
      const minor = -sum;
      value = { commodity_id: currencyId, minor: Number(minor), scale: factor };
    }
    // A foreign leg's quantity is its own commodity's figure. When the wire
    // leaves it blank the server values the leg from the price history; here
    // the value's decimal stands in — an estimate the pull replaces.
    const quantityText =
      accountCommodity === currencyId
        ? minorToDecimal(value.minor, factor)
        : String(leg.quantity ?? minorToDecimal(value.minor, factor));
    const quantity = amountFrom(quantityText, accountCommodity, accountFactor);
    if (quantity === null) return null;

    splits.push({
      id: mintSplitId(),
      account_id: leg.account_id,
      action: leg.action ?? "",
      memo: leg.memo ?? "",
      number: leg.number ?? "",
      payee_id: leg.payee_id ?? null,
      reconcile_date: leg.reconcile_date ?? null,
      reconcile_state: leg.reconcile_state ?? "NOT_RECONCILED",
      // The v1 write surface never sends a price; the pull carries the real one.
      price: null,
      implied_price: null,
      quantity,
      value,
      tag_ids: [...(leg.tag_ids ?? [])],
    });
  }
  return splits;
}

/** A posted transaction as the mirror shows it before the server confirms. */
export function optimisticTransactionCreate(
  body: TransactionIn,
  refs: OptimisticRefs,
  mintSplitId: () => string,
  now: string,
): MirrorTransaction | null {
  const currencyId = body.currency_id ?? refs.baseCurrencyId;
  if (body.id == null || currencyId === null) return null;
  const splits = splitsFromLegs(body.legs ?? [], currencyId, refs, mintSplitId);
  if (splits === null) return null;
  return {
    id: body.id,
    date: body.date,
    memo: body.memo ?? "",
    number: body.number ?? "",
    payee_id: body.payee_id ?? null,
    currency_id: currencyId,
    rounding: body.rounding ?? "HALF_EVEN",
    entered_at: now,
    imported_id: body.imported_id ?? null,
    reconcile_state: "NOT_RECONCILED",
    locked: false,
    is_stock_split: false,
    revision: 0,
    splits,
  };
}

/**
 * An edited transaction as the mirror shows it before the server confirms:
 * the facts the body carries over the stored row, legs wholesale when given —
 * never a merge of the two leg sets.
 */
export function optimisticTransactionUpdate(
  base: MirrorTransaction,
  body: TransactionUpdateIn,
  refs: OptimisticRefs,
  mintSplitId: () => string,
): MirrorTransaction | null {
  const next: MirrorTransaction = {
    ...base,
    splits: base.splits.map((s) => ({ ...s, tag_ids: [...s.tag_ids] })),
    date: body.date ?? base.date,
    memo: body.memo ?? base.memo,
    number: body.number ?? base.number,
    payee_id: body.payee_id !== undefined ? body.payee_id : base.payee_id,
  };
  if (body.legs != null) {
    const splits = splitsFromLegs(body.legs, base.currency_id, refs, mintSplitId);
    if (splits === null) return null;
    next.splits = splits;
  }
  return next;
}

/**
 * The months of one plan as the mirror shows them: the patched cells, in
 * exact minor units; `null` clears a month. A plan the mirror does not have
 * answers `null` — the pull after the replay carries it (the server assigns
 * the budget id, so a brand-new plan cannot be mirrored faithfully).
 */
export function optimisticBudgetMonths(
  base: MirrorBudget,
  body: BudgetMonthsIn,
  refs: OptimisticRefs,
): MirrorBudget | null {
  if (body.currency_id != null && body.currency_id !== base.currency_id) return null;
  const factor = refs.factors.get(base.currency_id);
  if (factor === undefined) return null;
  const months: MirrorBudget["months"] = { ...base.months };
  for (const [ym, amount] of Object.entries(body.months)) {
    if (amount == null) {
      delete months[ym];
      continue;
    }
    const value = amountFrom(String(amount), base.currency_id, factor);
    if (value === null) return null;
    months[ym] = value;
  }
  return { ...base, months };
}

/**
 * One queued command's effect on the mirror. `base` is what the mirror holds
 * for the command's target (its transaction, its plan) — read it before
 * calling, in queue order, so a queued create feeds the update after it.
 */
export function optimisticEffect(
  entry: OutboxEntry,
  base: { transaction: MirrorTransaction | null; budget: MirrorBudget | null },
  refs: OptimisticRefs,
  mintSplitId: () => string,
  now: string,
): OptimisticOutcome {
  switch (entry.op) {
    case "create_transaction": {
      const entity = optimisticTransactionCreate(entry.body as TransactionIn, refs, mintSplitId, now);
      return { kind: "effect", effect: entity === null ? null : { entityKind: "TRANSACTION", action: "upsert", entity } };
    }
    case "update_transaction": {
      if (base.transaction === null) return { kind: "gone" };
      const entity = optimisticTransactionUpdate(base.transaction, entry.body as TransactionUpdateIn, refs, mintSplitId);
      return { kind: "effect", effect: entity === null ? null : { entityKind: "TRANSACTION", action: "upsert", entity } };
    }
    case "delete_transaction":
      return base.transaction === null
        ? { kind: "gone" }
        : { kind: "effect", effect: { entityKind: "TRANSACTION", action: "remove", id: entry.entityId } };
    case "patch_budget": {
      if (base.budget === null) return { kind: "effect", effect: null };
      const entity = optimisticBudgetMonths(base.budget, entry.body as BudgetMonthsIn, refs);
      return { kind: "effect", effect: entity === null ? null : { entityKind: "BUDGET", action: "upsert", entity } };
    }
  }
}
