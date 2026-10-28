/**
 * The Home recent list (E2.1): the newest transactions in a calendar 30-day
 * window, straight from `useTransactionSearch` (the same list web search
 * shows). Amounts are the sum of the credit legs through `formatAmount` —
 * web's convention for a transaction's gross figure. Rows are display-only
 * until E2.4 gives them a detail screen.
 */
import { useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";

import { isoDate, today } from "@pymoney/core";
import type { Amount, Transaction } from "@pymoney/core";
import { usePayees, useT, useTransactionSearch } from "@pymoney/core/hooks";

import { useBookId } from "../book/BookScope";
import { useThemedStyles, type Theme } from "../theme";
import { AmountText } from "./AmountText";

function createStyles(theme: Theme) {
  return StyleSheet.create({
    card: {
      backgroundColor: theme.colors.surfaceRaised,
      borderRadius: theme.radius.md,
      padding: theme.spacing.lg,
      gap: theme.spacing.sm,
    },
    header: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "baseline",
    },
    title: {
      fontSize: 16,
      fontWeight: "700",
      color: theme.colors.text,
    },
    window: {
      fontSize: 12,
      color: theme.colors.muted,
    },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing.md,
    },
    when: {
      fontSize: 12,
      color: theme.colors.muted,
      width: 88,
    },
    what: {
      flex: 1,
      gap: 2,
    },
    payee: {
      fontSize: 14,
      color: theme.colors.text,
    },
    memo: {
      fontSize: 12,
      color: theme.colors.muted,
    },
    empty: {
      fontSize: 13,
      color: theme.colors.muted,
    },
    error: {
      fontSize: 13,
      color: theme.colors.negative,
    },
  });
}

/** The transaction's gross figure: the sum of its credit legs (web's rule). */
function grossAmount(tx: Transaction): Amount | null {
  const first = tx.splits[0];
  if (!first) return null;
  const debits = tx.splits.reduce((acc, s) => acc + Math.max(0, s.value.minor), 0);
  return { ...first.value, minor: debits };
}

export function RecentTransactions() {
  const t = useT();
  const styles = useThemedStyles(createStyles);
  const bookId = useBookId();
  const query = useMemo(() => {
    const now = new Date();
    return {
      start: isoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 30)),
      end: today(now),
      limit: 10,
    };
  }, []);
  const results = useTransactionSearch(bookId, query);
  const payees = usePayees(bookId);
  const payeeNames = useMemo(() => new Map((payees.data ?? []).map((p) => [p.id, p.name])), [payees.data]);

  return (
    <View style={styles.card} testID="home-recent">
      <View style={styles.header}>
        <Text style={styles.title}>{t("Recent transactions")}</Text>
        <Text style={styles.window}>{t("Last 30 days")}</Text>
      </View>
      {results.isPending && !results.isError ? <Text style={styles.window}>{t("Loading…")}</Text> : null}
      {results.error ? <Text style={styles.error}>{results.error.message}</Text> : null}
      {results.data && results.data.items.length === 0 ? (
        <Text style={styles.empty}>{t("No transactions in the last 30 days.")}</Text>
      ) : null}
      {results.data?.items.map((tx) => {
        const payee = tx.payee_id ? payeeNames.get(tx.payee_id) : undefined;
        return (
          <View key={tx.id} style={styles.row} testID={`home-recent-${tx.id}`}>
            <Text style={styles.when}>{tx.date}</Text>
            <View style={styles.what}>
              <Text style={styles.payee} numberOfLines={1}>
                {payee ?? (tx.memo || t("(no memo)"))}
              </Text>
              {payee && tx.memo ? (
                <Text style={styles.memo} numberOfLines={1}>
                  {tx.memo}
                </Text>
              ) : null}
            </View>
            <AmountText amount={grossAmount(tx)} withCommodity />
          </View>
        );
      })}
    </View>
  );
}
