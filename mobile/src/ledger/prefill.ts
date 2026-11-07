/**
 * Filling a fresh draft from the payee (E3.1): the two blanks web's form
 * fills — the category from the payee's default account, the amount from its
 * most recent transaction — and never a field the user has already typed in.
 *
 * Web applies the amount to leg 0 because its form always opens from a
 * register where leg 0 *is* that account. Here the amount may only travel to
 * a leg whose `account_id` equals the split's own: money into an account is
 * positive and out of it negative, so a cross-account fill would flip the
 * sign. On a form that starts with two blank legs that is also what lets the
 * rule fire at all.
 */
import { minorToDecimal } from "@pymoney/core";
import type { Transaction, TransactionDraft } from "@pymoney/core";

/**
 * The category leg: the first leg after the first with no account yet. A
 * `defaultAccountId` the book no longer has is ignored, as on web — writing
 * it would leave the draft blocked on "Unknown account." forever.
 */
export function prefillCategory(
  draft: TransactionDraft,
  defaultAccountId: string | null | undefined,
  known: ReadonlySet<string>,
): TransactionDraft {
  if (!defaultAccountId || !known.has(defaultAccountId)) return draft;
  const index = draft.legs.findIndex((leg, i) => i > 0 && leg.account_id === "");
  if (index < 0) return draft;
  return {
    ...draft,
    legs: draft.legs.map((leg, i) => (i === index ? { ...leg, account_id: defaultAccountId } : leg)),
  };
}

/**
 * The amount of the payee's last transaction, as the exact decimal of its
 * minor units. `defaultAccountId` picks the split (the category the payee
 * usually books to); without a match the first split stands in, as on web.
 */
export function prefillAmount(
  draft: TransactionDraft,
  previous: Transaction,
  defaultAccountId: string | null | undefined,
  currencyId: string,
): TransactionDraft {
  const split = previous.splits.find((s) => s.account_id === defaultAccountId) ?? previous.splits[0];
  if (!split || split.value.commodity_id !== currencyId) return draft;
  const index = draft.legs.findIndex((leg) => leg.account_id === split.account_id && leg.value.trim() === "");
  if (index < 0) return draft;
  const value = minorToDecimal(split.value.minor, split.value.scale);
  return {
    ...draft,
    legs: draft.legs.map((leg, i) => (i === index ? { ...leg, value } : leg)),
  };
}
