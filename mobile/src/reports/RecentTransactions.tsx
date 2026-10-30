/**
 * The Home recent list (E2.1): the newest transactions in a calendar 30-day
 * window, straight from `useTransactionSearch` (the same list web search
 * shows). Rows are display-only until E2.4 gives them a detail screen.
 */
import { useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";

import { isoDate, today } from "@pymoney/core";
import { usePayees, useT, useTransactionSearch } from "@pymoney/core/hooks";

import { useBookId } from "../book/BookScope";
import { useThemedStyles, type Theme } from "../theme";
import { TransactionRow } from "./TransactionRow";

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
      {results.data?.items.map((tx) => (
        <TransactionRow
          key={tx.id}
          tx={tx}
          payeeName={tx.payee_id ? payeeNames.get(tx.payee_id) : undefined}
          testID={`home-recent-${tx.id}`}
        />
      ))}
    </View>
  );
}
