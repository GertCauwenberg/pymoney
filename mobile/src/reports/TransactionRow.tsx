/**
 * One transaction in a list (E2.1/E2.2): date, payee/memo, and the gross
 * figure through `formatAmount` — the sum of the credit legs, web's rule for
 * a transaction's amount. Shared by the Home recent list and the category
 * drill-down; rows are display-only until E2.4 gives them a detail screen.
 */
import { StyleSheet, Text, View } from "react-native";

import type { Amount, Transaction } from "@pymoney/core";

import { useT } from "@pymoney/core/hooks";

import { useThemedStyles, type Theme } from "../theme";
import { AmountText } from "./AmountText";

function createStyles(theme: Theme) {
  return StyleSheet.create({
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
  });
}

/** The transaction's gross figure: the sum of its credit legs (web's rule). */
export function grossAmount(tx: Transaction): Amount | null {
  const first = tx.splits[0];
  if (!first) return null;
  const debits = tx.splits.reduce((acc, s) => acc + Math.max(0, s.value.minor), 0);
  return { ...first.value, minor: debits };
}

export function TransactionRow({
  tx,
  payeeName,
  testID,
}: {
  tx: Transaction;
  payeeName: string | undefined;
  testID: string;
}) {
  const t = useT();
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.row} testID={testID}>
      <Text style={styles.when}>{tx.date}</Text>
      <View style={styles.what}>
        <Text style={styles.payee} numberOfLines={1}>
          {payeeName ?? (tx.memo || t("(no memo)"))}
        </Text>
        {payeeName && tx.memo ? (
          <Text style={styles.memo} numberOfLines={1}>
            {tx.memo}
          </Text>
        ) : null}
      </View>
      <AmountText amount={grossAmount(tx)} withCommodity />
    </View>
  );
}
