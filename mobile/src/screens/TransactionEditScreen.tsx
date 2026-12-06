/**
 * Editing a transaction (E3.2): the entry form over the stored facts, seeded
 * with `draftFromTransaction` — every figure comes back as the exact decimal
 * of its minor unit, so a save without edits re-sends the stored figures. The
 * body is `draftToUpdateIn`, web's edit body, sent through the write path
 * (E5.3) under one `Idempotency-Key` per form instance — a retry after a
 * dropped connection re-sends the same body and patches once. A write the
 * server cannot confirm queues in the outbox and shows at once, marked
 * pending. No payee prefill here: the lookup fills blanks in a fresh draft,
 * never a stored one.
 */
import { useState } from "react";
import { ScrollView, StyleSheet, Text } from "react-native";
import { Stack, useRouter } from "expo-router";

import { draftFromTransaction, draftToUpdateIn, uuidv7 } from "@pymoney/core";
import type { Account, Commodity, Payee, Tag, Transaction, TransactionDraft } from "@pymoney/core";
import {
  useAccounts,
  useCommodities,
  usePayees,
  useT,
  useTags,
  useTransaction,
} from "@pymoney/core/hooks";
import { updateTransactionCommand } from "@pymoney/sync";

import { useBookId } from "../book/BookScope";
import { DraftForm } from "../ledger/DraftForm";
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
    error: {
      fontSize: 13,
      color: theme.colors.negative,
    },
  });
}

/**
 * The form itself, mounted once the transaction is loaded: the draft seeds
 * from the stored figures exactly once, so a background refetch never clobbers
 * what the user is typing.
 */
function EditForm({
  bookId,
  tx,
  currency,
  accounts,
  payees,
  tags,
  commodities,
}: {
  bookId: string;
  tx: Transaction;
  currency: Commodity;
  accounts: readonly Account[];
  payees: readonly Payee[];
  tags: readonly Tag[];
  commodities: ReadonlyMap<string, Commodity>;
}) {
  const t = useT();
  const router = useRouter();
  const [draft, setDraft] = useState<TransactionDraft>(() => draftFromTransaction(tx, currency.id));
  // One key per form instance: a retry patches once.
  const [idempotencyKey] = useState(() => `mobile-${uuidv7()}`);
  const update = useWriteForm(bookId);

  const submit = () => {
    void update
      .submit(
        updateTransactionCommand(bookId, tx.id, draftToUpdateIn(draft, new Map(accounts.map((a) => [a.id, a])), currency)),
        idempotencyKey,
      )
      .then(() => {
        // Back to the detail underneath (the usual path); a deep link
        // straight to the form has nothing to go back to.
        if (router.canGoBack()) router.back();
        else
          router.replace({
            pathname: "/(book)/[bookId]/transactions/[transactionId]",
            params: { bookId, transactionId: tx.id },
          });
      })
      .catch(() => undefined);
  };

  return (
    <DraftForm
      bookId={bookId}
      draft={draft}
      onChange={setDraft}
      accounts={accounts}
      payees={payees}
      tags={tags}
      currency={currency}
      commodities={commodities}
      submitting={update.submitting}
      error={update.error}
      submitLabel={t("Save")}
      onSubmit={submit}
    />
  );
}

export function TransactionEditScreen({ transactionId }: { transactionId: string }) {
  const t = useT();
  const styles = useThemedStyles(createStyles);
  const bookId = useBookId();
  const tx = useTransaction(bookId, transactionId);
  const commodities = useCommodities(bookId).data ?? [];
  // `include_closed`, like web: a stored leg may post to an account closed
  // since, and the form must still show it.
  const accounts = useAccounts(bookId, { include_closed: true }).data ?? [];
  const payees = usePayees(bookId).data ?? [];
  const tags = useTags(bookId).data ?? [];

  const stored = tx.data;
  // The transaction's own currency — fixed once posted, like web.
  const currency = stored ? commodities.find((c) => c.id === stored.currency_id) : undefined;

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Stack.Screen options={{ title: t("Edit transaction") }} />
      {tx.isPending && !tx.isError ? <Text style={styles.loading}>{t("Loading the transaction…")}</Text> : null}
      {tx.error ? <Text style={styles.error}>{tx.error.message}</Text> : null}
      {stored && currency ? (
        <EditForm
          bookId={bookId}
          tx={stored}
          currency={currency}
          accounts={accounts}
          payees={payees}
          tags={tags}
          commodities={new Map(commodities.map((c) => [c.id, c]))}
        />
      ) : null}
    </ScrollView>
  );
}
