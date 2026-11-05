/**
 * One transaction as stored (E2.4): the facts web's detail shows (date,
 * number, memo, payee), every split leg with its value as stored — debits
 * positive, credits negative, the one place web does not hide the signs
 * behind natural signs — and web's leg sum ("Balanced" / "Out of balance
 * by"). Attachments are listed read-only until E4 lets them be added; Edit
 * and Delete stay disabled until E3.2 enables them. Reachable by deep link
 * at `/{bookId}/transactions/{id}`, which is where every transaction row in
 * the app points.
 */
import { useMemo } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Stack } from "expo-router";

import type { Amount, Split } from "@pymoney/core";
import { useAccounts, useAttachments, usePayees, useT, useTransaction } from "@pymoney/core/hooks";

import { useBookId } from "../book/BookScope";
import { AmountText } from "../reports/AmountText";
import { useThemedStyles, type Theme } from "../theme";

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
  const bookId = useBookId();
  const tx = useTransaction(bookId, transactionId);
  const accounts = useAccounts(bookId, { include_closed: true });
  const payees = usePayees(bookId);
  const attachments = useAttachments(bookId, transactionId);

  const accountsById = useMemo(() => new Map((accounts.data ?? []).map((a) => [a.id, a])), [accounts.data]);
  const payeeById = useMemo(() => new Map((payees.data ?? []).map((p) => [p.id, p.name])), [payees.data]);

  const stored = tx.data;
  const payee = stored && stored.payee_id ? payeeById.get(stored.payee_id) : undefined;
  const sum = stored ? stored.splits.reduce((acc, s) => acc + s.value.minor, 0) : 0;
  const sumBase: Amount | undefined = stored?.splits[0]?.value;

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

          {/* Enabled by E3.2 (edit + delete transaction). */}
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: true }}
              disabled
              style={[styles.action, styles.actionDisabled]}
              testID="transaction-edit"
            >
              <Text style={[styles.actionText, styles.actionTextDisabled]}>{t("Edit")}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: true }}
              disabled
              style={[styles.action, styles.actionDisabled]}
              testID="transaction-delete"
            >
              <Text style={[styles.actionText, styles.actionTextDisabled]}>{t("Delete")}</Text>
            </Pressable>
          </View>
        </>
      )}
    </ScrollView>
  );
}
