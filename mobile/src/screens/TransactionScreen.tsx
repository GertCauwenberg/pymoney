/**
 * One transaction as stored (E2.4): the facts web's detail shows (date,
 * number, memo, payee), every split leg with its value as stored — debits
 * positive, credits negative, the one place web does not hide the signs
 * behind natural signs — and web's leg sum ("Balanced" / "Out of balance
 * by"). Attachments are listed read-only until E4 lets them be added. Edit
 * and Delete (E3.2) are web's actions on a phone: a writer may edit or
 * delete unless a split is reconciled — then both stay disabled and say why
 * — and a stock split is recorded, not edited, but can still be deleted.
 * Delete asks first. Reachable by deep link at `/{bookId}/transactions/{id}`,
 * which is where every transaction row in the app points.
 */
import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Stack, useRouter } from "expo-router";

import { uuidv7 } from "@pymoney/core";
import type { Amount, Split } from "@pymoney/core";
import {
  useAccounts,
  useAttachments,
  useBook,
  usePayees,
  useT,
  useTransaction,
} from "@pymoney/core/hooks";
import { deleteTransactionCommand } from "@pymoney/sync";

import { useBookId } from "../book/BookScope";
import { AmountText } from "../reports/AmountText";
import { useWriteForm } from "../sync/useWriteForm";
import { useThemedStyles, type Theme } from "../theme";

const CAN_WRITE = new Set(["editor", "owner"]);

function createStyles(theme: Theme) {
  return StyleSheet.create({
    container: {
      padding: theme.spacing.xl,
      gap: theme.spacing.md,
      backgroundColor: theme.colors.surface,
    },
    heading: {
      fontSize: 18,
      fontWeight: "700",
      color: theme.colors.text,
    },
    facts: {
      gap: theme.spacing.sm,
    },
    fact: {
      flexDirection: "row",
      justifyContent: "space-between",
      gap: theme.spacing.md,
    },
    factLabel: {
      fontSize: 13,
      color: theme.colors.muted,
    },
    factValue: {
      fontSize: 13,
      color: theme.colors.text,
      flexShrink: 1,
      textAlign: "right",
    },
    sectionTitle: {
      fontSize: 16,
      fontWeight: "700",
      color: theme.colors.text,
      marginTop: theme.spacing.sm,
    },
    leg: {
      flexDirection: "row",
      justifyContent: "space-between",
      gap: theme.spacing.md,
    },
    legWhat: {
      flex: 1,
      gap: 2,
    },
    account: {
      fontSize: 14,
      color: theme.colors.text,
    },
    legMemo: {
      fontSize: 12,
      color: theme.colors.muted,
    },
    quantity: {
      flexDirection: "row",
      gap: theme.spacing.sm,
      alignItems: "baseline",
    },
    sumRow: {
      flexDirection: "row",
      justifyContent: "space-between",
      gap: theme.spacing.md,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.muted,
      paddingTop: theme.spacing.sm,
    },
    empty: {
      fontSize: 13,
      color: theme.colors.muted,
    },
    error: {
      fontSize: 13,
      color: theme.colors.negative,
    },
    actions: {
      flexDirection: "row",
      gap: theme.spacing.md,
      marginTop: theme.spacing.sm,
    },
    action: {
      flexGrow: 1,
      alignItems: "center",
      paddingVertical: theme.spacing.md,
      borderRadius: theme.radius.md,
      backgroundColor: theme.colors.accent,
    },
    actionDisabled: {
      backgroundColor: theme.colors.surfaceRaised,
    },
    actionText: {
      fontSize: 15,
      fontWeight: "700",
      color: theme.colors.accentText,
    },
    actionTextDisabled: {
      color: theme.colors.muted,
    },
    confirm: {
      flexGrow: 1,
      gap: theme.spacing.sm,
    },
    confirmText: {
      fontSize: 13,
      color: theme.colors.text,
    },
    confirmActions: {
      flexDirection: "row",
      gap: theme.spacing.lg,
    },
    dangerText: {
      fontSize: 15,
      fontWeight: "700",
      color: theme.colors.negative,
    },
  });
}

function Fact({ label, value }: { label: string; value: string }) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.fact}>
      <Text style={styles.factLabel}>{label}</Text>
      <Text style={styles.factValue}>{value}</Text>
    </View>
  );
}

/**
 * One leg as stored. The quantity is shown only when it is booked in another
 * commodity than the transaction's own — web's foreign-leg rule, which keeps
 * the two figures of a currency conversion side by side.
 */
function LegRow({ split, accountPath }: { split: Split; accountPath: string }) {
  const t = useT();
  const styles = useThemedStyles(createStyles);
  const foreign = split.quantity.commodity_id !== split.value.commodity_id;
  return (
    <View style={styles.leg} testID={`transaction-leg-${split.id}`}>
      <View style={styles.legWhat}>
        <Text style={styles.account}>{accountPath}</Text>
        {split.memo ? <Text style={styles.legMemo}>{split.memo}</Text> : null}
        {foreign ? (
          <View style={styles.quantity}>
            <Text style={styles.legMemo}>{t("Quantity")}</Text>
            <AmountText amount={split.quantity} withCommodity style={styles.legMemo} />
          </View>
        ) : null}
      </View>
      <AmountText amount={split.value} withCommodity />
    </View>
  );
}

export function TransactionScreen({ transactionId }: { transactionId: string }) {
  const t = useT();
  const styles = useThemedStyles(createStyles);
  const router = useRouter();
  const bookId = useBookId();
  const tx = useTransaction(bookId, transactionId);
  const book = useBook(bookId);
  const write = useWriteForm(bookId);
  const accounts = useAccounts(bookId, { include_closed: true });
  const payees = usePayees(bookId);
  const attachments = useAttachments(bookId, transactionId);
  const [confirming, setConfirming] = useState(false);
  // One key per detail instance: a retry after a dropped connection deletes once.
  const [idempotencyKey] = useState(() => `mobile-${uuidv7()}`);

  const accountsById = useMemo(() => new Map((accounts.data ?? []).map((a) => [a.id, a])), [accounts.data]);
  const payeeById = useMemo(() => new Map((payees.data ?? []).map((p) => [p.id, p.name])), [payees.data]);

  const stored = tx.data;
  const payee = stored && stored.payee_id ? payeeById.get(stored.payee_id) : undefined;
  const sum = stored ? stored.splits.reduce((acc, s) => acc + s.value.minor, 0) : 0;
  const sumBase: Amount | undefined = stored?.splits[0]?.value;

  // Web's action guards: a writer edits or deletes unless a split is
  // reconciled — then the actions say why — and a stock split is recorded,
  // not edited, but deleting one is how you undo it.
  const role = book.data?.role ?? null;
  const canWrite = role !== null && CAN_WRITE.has(role);
  const lockedHint = stored?.locked
    ? t("A reconciled transaction cannot be changed; unreconcile its splits first.")
    : null;
  const noEdit = (stored?.locked ?? false) || (stored?.is_stock_split ?? false);
  const noEditHint =
    lockedHint ??
    (stored?.is_stock_split
      ? t("A stock split is recorded, not edited. Delete it and record it again if the ratio was wrong.")
      : null);

  const onDelete = () => {
    void write
      .submit(
        // The summary the Sync Issues row shows if the server refuses.
        deleteTransactionCommand(bookId, transactionId, { date: stored?.date, memo: stored?.memo }),
        idempotencyKey,
      )
      .then(() => {
        // Back to the list the transaction came from; a deep link straight
        // to the detail has nothing to go back to — the book's Home.
        if (router.canGoBack()) router.back();
        else router.replace({ pathname: "/(book)/[bookId]", params: { bookId } });
      })
      .catch(() => undefined);
  };

  return (
    <ScrollView contentContainerStyle={styles.container} testID="transaction-detail">
      <Stack.Screen options={{ title: payee ?? (stored?.memo || t("Transaction")) }} />
      {tx.isPending && !tx.isError ? <Text style={styles.empty}>{t("Loading the transaction…")}</Text> : null}
      {tx.error ? <Text style={styles.error}>{tx.error.message}</Text> : null}
      {stored && (
        <>
          <Text style={styles.heading} testID="transaction-heading">
            {payee ?? (stored.memo || t("Transaction"))}
          </Text>
          <View style={styles.facts} testID="transaction-facts">
            <Fact label={t("Date")} value={stored.date} />
            <Fact label={t("Payee")} value={payee ?? "—"} />
            <Fact label={t("Memo")} value={stored.memo || "—"} />
            <Fact label={t("Number")} value={stored.number || "—"} />
          </View>

          <Text style={styles.sectionTitle}>{t("Splits")}</Text>
          {stored.splits.map((s) => (
            <LegRow key={s.id} split={s} accountPath={accountsById.get(s.account_id)?.path ?? s.account_id} />
          ))}
          <View style={styles.sumRow} testID="transaction-sum">
            <Text style={styles.factLabel}>{sum === 0 ? t("Balanced") : t("Out of balance by")}</Text>
            {sumBase ? <AmountText amount={{ ...sumBase, minor: sum }} strong withCommodity /> : null}
          </View>

          <Text style={styles.sectionTitle}>{t("Attachments")}</Text>
          <View testID="transaction-attachments">
            {(attachments.data ?? []).length === 0 ? (
              <Text style={styles.empty}>{t("No receipts or invoices attached yet.")}</Text>
            ) : (
              (attachments.data ?? []).map((a) => (
                <Text key={a.id} style={styles.account}>
                  {a.filename}
                </Text>
              ))
            )}
          </View>

          {canWrite && (
            <>
              <View style={styles.actions}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ disabled: noEdit }}
                  accessibilityHint={noEditHint ?? undefined}
                  disabled={noEdit}
                  onPress={() =>
                    router.push({
                      pathname: "/(book)/[bookId]/transactions/[transactionId]/edit",
                      params: { bookId, transactionId },
                    })
                  }
                  style={[styles.action, noEdit && styles.actionDisabled]}
                  testID="transaction-edit"
                >
                  <Text style={[styles.actionText, noEdit && styles.actionTextDisabled]}>{t("Edit")}</Text>
                </Pressable>
                {confirming ? null : (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ disabled: lockedHint !== null }}
                    accessibilityHint={lockedHint ?? undefined}
                    disabled={lockedHint !== null}
                    onPress={() => setConfirming(true)}
                    style={[styles.action, lockedHint !== null && styles.actionDisabled]}
                    testID="transaction-delete"
                  >
                    <Text style={[styles.actionText, lockedHint !== null && styles.actionTextDisabled]}>
                      {t("Delete")}
                    </Text>
                  </Pressable>
                )}
              </View>
              {noEditHint ? (
                <Text style={styles.empty} testID="transaction-action-hint">
                  {noEditHint}
                </Text>
              ) : null}
              {confirming ? (
                <View style={styles.confirm} testID="transaction-delete-confirm">
                  <Text style={styles.confirmText}>{t("Delete this transaction?")}</Text>
                  <View style={styles.confirmActions}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ disabled: write.submitting }}
                      disabled={write.submitting}
                      onPress={onDelete}
                      hitSlop={8}
                      testID="transaction-delete-yes"
                    >
                      <Text style={styles.dangerText}>{t("Yes, delete")}</Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => setConfirming(false)}
                      hitSlop={8}
                      testID="transaction-delete-no"
                    >
                      <Text style={styles.actionText}>{t("No")}</Text>
                    </Pressable>
                  </View>
                </View>
              ) : null}
              {write.error ? <Text style={styles.error}>{write.error}</Text> : null}
            </>
          )}
        </>
      )}
    </ScrollView>
  );
}
