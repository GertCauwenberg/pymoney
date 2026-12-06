/**
 * Repairing a refused change (E5.3): the queued command's body back into a
 * `TransactionDraft`, so "Edit & resubmit" opens the very facts that were
 * refused and the user can fix them. Values travel as the wire's exact
 * decimal strings — nothing here round-trips through a number.
 */
import { newLegKey, today } from "@pymoney/core";
import type { LegIn, TransactionDraft } from "@pymoney/core";
import type { CommandOp } from "@pymoney/sync";

interface WireBody {
  date?: string;
  memo?: string | null;
  number?: string | null;
  payee_id?: string | null;
  legs?: readonly LegIn[];
}

/** A draft with two blank legs — a queued body without legs is unheard of. */
function blankLeg(): LegIn {
  return {
    account_id: "",
    value: null,
    quantity: null,
    memo: "",
    number: "",
    action: "",
    payee_id: null,
    reconcile_state: "NOT_RECONCILED",
    reconcile_date: null,
    tag_ids: [],
  };
}

/** A queued create/update body as a draft. Only creates and updates have one. */
export function draftFromCommandBody(op: CommandOp, body: unknown): TransactionDraft {
  const wire = (body ?? {}) as WireBody;
  const legs = wire.legs ?? [blankLeg(), blankLeg()];
  return {
    date: wire.date ?? today(),
    payee_id: wire.payee_id ?? null,
    memo: wire.memo ?? "",
    number: wire.number ?? "",
    legs: legs.map((leg) => ({
      key: newLegKey(),
      account_id: leg.account_id,
      // A blank value was the residual leg and stays blank.
      value: leg.value == null ? "" : String(leg.value),
      quantity: leg.quantity == null ? "" : String(leg.quantity),
      memo: leg.memo ?? "",
      tag_ids: [...(leg.tag_ids ?? [])],
      new_tag_names: [],
      keep: {
        reconcile_state: leg.reconcile_state ?? "NOT_RECONCILED",
        reconcile_date: leg.reconcile_date ?? null,
        action: leg.action ?? "",
        number: leg.number ?? "",
        payee_id: leg.payee_id ?? null,
      },
    })),
  };
}
