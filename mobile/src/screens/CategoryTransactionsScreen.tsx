/**
 * The category drill-down (E2.2): exactly what web search returns for
 * `account_id` + `include_children` + the selected dates — the same
 * `useTransactionSearch` criteria, same rows, same gross figures. Rows are
 * display-only until E2.4 gives them a detail screen.
 */
import { useMemo } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { usePayees, useT, useTransactionSearch } from "@pymoney/core/hooks";

import { useBookId } from "../book/BookScope";
import { TransactionRow } from "../reports/TransactionRow";
import { useThemedStyles, type Theme } from "../theme";

function createStyles(theme: Theme) {
  return StyleSheet.create({
    container: {
      padding: theme.spacing.xl,
      gap: theme.spacing.md,
      backgroundColor: theme.colors.surface,
    },
    caption: {
      fontSize: 12,
      color: theme.colors.muted,
    },
    row: {
      fontSize: 13,
      color: theme.colors.text,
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

export function CategoryTransactionsScreen({
  accountId,
  start,
  end,
}: {
  accountId: string;
  start: string;
  end: string;
}) {
  const t = useT();
  const styles = useThemedStyles(createStyles);
  const bookId = useBookId();
  const query = useMemo(
    () => ({ account_id: accountId, include_children: true, start, end, limit: 200 }),
    [accountId, start, end],
  );
  const results = useTransactionSearch(bookId, query);
  const payees = usePayees(bookId);
  const payeeNames = useMemo(() => new Map((payees.data ?? []).map((p) => [p.id, p.name])), [payees.data]);
  const count = results.data?.items.length ?? 0;

  return (
    <ScrollView contentContainerStyle={styles.container} testID="category-transactions">
      <Text style={styles.caption}>
        {start} – {end}
      </Text>
      {results.isPending && !results.isError ? <Text style={styles.caption}>{t("Loading…")}</Text> : null}
      {results.error ? <Text style={styles.error}>{results.error.message}</Text> : null}
      {results.data && (
        <Text style={styles.row} testID="category-tx-count">
          {results.data.has_more
            ? t("More than {n} transactions match; showing the newest. Narrow the search.", { n: count })
            : count === 0
              ? t("Nothing matches.")
              : count === 1
                ? t("One transaction matches.")
                : t("{n} transactions match.", { n: count })}
        </Text>
      )}
      <View>
        {results.data?.items.map((tx) => (
          <TransactionRow
            key={tx.id}
            tx={tx}
            payeeName={tx.payee_id ? payeeNames.get(tx.payee_id) : undefined}
            testID={`category-tx-${tx.id}`}
          />
        ))}
      </View>
    </ScrollView>
  );
}
