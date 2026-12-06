/**
 * Repairing a refused change (E5.3): the queued command's facts back in the
 * entry form (`src/ledger/repair.ts`), sent again under a **new** idempotency
 * key — the old one recorded a refusal, and replaying it could only repeat
 * it. Saving settles the refused row: the repaired write supersedes it. The
 * amounts stay the exact decimal strings they were queued with.
 */
import { useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text } from "react-native";
import { Stack, useRouter } from "expo-router";

import { draftToTransactionIn, draftToUpdateIn, uuidv7 } from "@pymoney/core";
import type { Account, Commodity, Payee, Tag, TransactionDraft } from "@pymoney/core";
import { useAccounts, useBook, useCommodities, usePayees, useT, useTags } from "@pymoney/core/hooks";
import { createTransactionCommand, updateTransactionCommand, type OutboxEntry } from "@pymoney/sync";

import { useBookId } from "../book/BookScope";
import { DraftForm } from "../ledger/DraftForm";
import { draftFromCommandBody } from "../ledger/repair";
import { useOutbox, useWrite } from "../sync/SyncProvider";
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

/**
 * The form over one refused entry: seeded once from its queued facts, sent
 * again under a fresh key. The refused row is settled when the repair is
 * sent — it cannot come back to life under its old key.
 */
function RepairForm({
  bookId,
  entry,
  currency,
  accounts,
  payees,
  tags,
  commodities,
}: {
  bookId: string;
  entry: OutboxEntry;
  currency: Commodity;
  accounts: readonly Account[];
  payees: readonly Payee[];
  tags: readonly Tag[];
  commodities: ReadonlyMap<string, Commodity>;
}) {
  const t = useT();
  const styles = useThemedStyles(createStyles);
  const router = useRouter();
  const outbox = useOutbox();
  const write = useWrite();
  const [draft, setDraft] = useState<TransactionDraft>(() =>
    draftFromCommandBody(entry.op, entry.body),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    const accountsById = new Map(accounts.map((a) => [a.id, a]));
    const command =
      entry.op === "create_transaction"
        ? // A repaired create posts as a new transaction: the refused one
          // never existed as far as the server is concerned.
          createTransactionCommand(bookId, {
            ...draftToTransactionIn(draft, accountsById, currency),
            id: uuidv7(),
          })
        : updateTransactionCommand(bookId, entry.entityId, draftToUpdateIn(draft, accountsById, currency));
    setSubmitting(true);
    setError(null);
    void write(bookId, command, `mobile-${uuidv7()}`)
      .then(async () => {
        // The repaired write supersedes the refused one.
        await outbox.dequeue(entry.seq);
        router.back();
      })
      .catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : String(caught));
        setSubmitting(false);
      });
  };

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
        commodities={commodities}
        submitting={submitting}
        error={error}
        submitLabel={t("Save")}
        onSubmit={submit}
      />
    </ScrollView>
  );
}

export function SyncRepairScreen({ seq }: { seq: number }) {
  const t = useT();
  const styles = useThemedStyles(createStyles);
  const bookId = useBookId();
  const outbox = useOutbox();
  const book = useBook(bookId);
  const commodities = useCommodities(bookId).data ?? [];
  const accounts = useAccounts(bookId, { include_closed: true }).data ?? [];
  const payees = usePayees(bookId).data ?? [];
  const tags = useTags(bookId).data ?? [];

  const [entry, setEntry] = useState<OutboxEntry | null>(null);
  useEffect(() => {
    let cancelled = false;
    void outbox.list().then((entries) => {
      if (!cancelled) setEntry(entries.find((e) => e.seq === seq) ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [outbox, seq]);

  // The queued facts name their currency for a create; otherwise the book's
  // base stands in (the form's figures are the same decimal strings).
  const currency = commodities.find((c) => c.id === book.data?.base_currency_id);

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Stack.Screen options={{ title: t("Edit & resubmit") }} />
      {entry === null ? (
        <Text style={styles.loading}>{t("Loading…")}</Text>
      ) : entry.op !== "create_transaction" && entry.op !== "update_transaction" ? (
        <Text style={styles.loading}>{t("This change cannot be edited here. Discard it.")}</Text>
      ) : currency === undefined ? (
        <Text style={styles.loading}>{t("Loading…")}</Text>
      ) : (
        <RepairForm
          bookId={bookId}
          entry={entry}
          currency={currency}
          accounts={accounts}
          payees={payees}
          tags={tags}
          commodities={new Map(commodities.map((c) => [c.id, c]))}
        />
      )}
    </ScrollView>
  );
}
