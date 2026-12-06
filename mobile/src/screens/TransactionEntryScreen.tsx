/**
 * The transaction entry screen (E3.1): one `TransactionDraft` on the stack
 * over the tab bar, sent through the write path (E5.3) as
 * `draftToTransactionIn` under a client UUIDv7 id and one `Idempotency-Key`
 * per form instance — a retry after a dropped connection re-sends the same
 * body, so the server replays to the first transaction instead of booking a
 * second. A write the server cannot confirm queues in the outbox and shows
 * at once, marked pending.
 *
 * Picking a payee fills the two blanks web fills (see `src/ledger/prefill.ts`)
 * and nothing else; the lookup is a convenience, so a failure is silent.
 */
import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text } from "react-native";
import { useRouter } from "expo-router";

import { draftToTransactionIn, newDraft, today, uuidv7 } from "@pymoney/core";
import type { TransactionDraft } from "@pymoney/core";
import {
  useAccounts,
  useApi,
  useBook,
  useCommodities,
  usePayees,
  useT,
  useTags,
} from "@pymoney/core/hooks";
import { createTransactionCommand } from "@pymoney/sync";

import { useBookId } from "../book/BookScope";
import { DraftForm } from "../ledger/DraftForm";
import { prefillAmount, prefillCategory } from "../ledger/prefill";
import { useWriteForm } from "../sync/useWriteForm";
import { useThemedStyles, type Theme } from "../theme";

function createStyles(theme: Theme) {
  return StyleSheet.create({
    container: {
      padding: theme.spacing.xl,
      backgroundColor: theme.colors.surface,
    },
    loading: {
      fontSize: 13,
      color: theme.colors.muted,
    },
  });
}

export function TransactionEntryScreen() {
  const t = useT();
  const styles = useThemedStyles(createStyles);
  const router = useRouter();
  const api = useApi();
  const bookId = useBookId();

  const book = useBook(bookId);
  const commodities = useCommodities(bookId).data ?? [];
  const accountsQuery = useAccounts(bookId);
  const payeesQuery = usePayees(bookId);
  const accounts = accountsQuery.data ?? [];
  const payees = payeesQuery.data ?? [];
  const tags = useTags(bookId).data ?? [];

  const [draft, setDraft] = useState<TransactionDraft>(() => newDraft("", today()));
  // One id and one key per form instance: a retry posts once.
  const [clientId] = useState(() => uuidv7());
  const [idempotencyKey] = useState(() => `mobile-${uuidv7()}`);

  const create = useWriteForm(bookId);

  const currency = commodities.find((c) => c.id === book.data?.base_currency_id);
  const commoditiesById = new Map(commodities.map((c) => [c.id, c]));

  // -- payee prefill --------------------------------------------------------
  //
  // Two steps, because the amount comes from the payee's last transaction:
  // the category lands immediately, the amount once the lookup answers. Both
  // write blank fields only, and both read the draft at apply time so typing
  // in the meantime is never clobbered. A payee is pre-filled once per
  // selection — clearing the field arms it again.
  const payeeId = draft.payee_id;
  const prefilled = useRef<string | null>(null);
  useEffect(() => {
    if (payeeId === null) {
      prefilled.current = null;
      return;
    }
    if (payeeId === prefilled.current || currency === undefined) return;
    // Both lists must be resolved before this counts as done: the category
    // fill has to recognise the payee's default account, and depending on
    // `data ?? []` would give the effect a new identity every render while a
    // query is in flight — each re-run's cleanup cancelling the lookup.
    const known = accountsQuery.data;
    const payee = payeesQuery.data?.find((p) => p.id === payeeId);
    if (payee === undefined || known === undefined) return;
    prefilled.current = payeeId;
    const defaultAccountId = payee.default_account_id ?? null;
    setDraft((d) => prefillCategory(d, defaultAccountId, new Set(known.map((a) => a.id))));
    let cancelled = false;
    void (async () => {
      try {
        const found = await api.searchTransactions(bookId, { payee_id: payeeId, limit: 1 });
        const previous = found.items[0];
        if (cancelled || previous === undefined) return;
        setDraft((d) => prefillAmount(d, previous, defaultAccountId, currency.id));
      } catch {
        // A prefill is a convenience; a failed lookup is not an error.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [payeeId, payeesQuery.data, accountsQuery.data, currency, api, bookId]);

  // `DraftForm` only calls this when `validateDraft` is happy. A refused
  // draft keeps the form open with the server's message, verbatim; a queued
  // one resolves at once and shows as pending.
  const submit = () => {
    if (currency === undefined) return;
    void create
      .submit(
        createTransactionCommand(bookId, {
          ...draftToTransactionIn(draft, new Map(accounts.map((a) => [a.id, a])), currency),
          id: clientId,
        }),
        idempotencyKey,
      )
      .then((outcome) =>
        router.replace({
          pathname: "/(book)/[bookId]/transactions/[transactionId]",
          params: { bookId, transactionId: outcome.entityId },
        }),
      )
      .catch(() => undefined);
  };

  if (currency === undefined || book.data === undefined) {
    return (
      <ScrollView contentContainerStyle={styles.container}>
        <Text style={styles.loading}>{t("Loading…")}</Text>
      </ScrollView>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <DraftForm
        bookId={bookId}
        draft={draft}
        onChange={setDraft}
        accounts={accounts}
        payees={payees}
        tags={tags}
        currency={currency}
        commodities={commoditiesById}
        submitting={create.submitting}
        error={create.error}
        onSubmit={submit}
      />
    </ScrollView>
  );
}
