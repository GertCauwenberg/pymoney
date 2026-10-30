/**
 * Spending by category (E2.2 / scenario 1): the same `useIncomeStatement`
 * figures that `categorySlices` turns into the web expense pie — same slices,
 * same numbers, only drawn as cards with a share bar in the Okabe-Ito palette.
 * Slivers under 2% fold into "Other" exactly as the pie folds them, and
 * "Other" is a summary row, not a category (web links it nowhere either).
 * Tapping a category opens its drill-down.
 */
import { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { categorySlices, sumAmounts } from "@pymoney/core";
import type { Account, Amount, IncomeStatement, PieSlice } from "@pymoney/core";
import { useAccounts, useIncomeStatement, useT } from "@pymoney/core/hooks";

import { useBookId } from "../book/BookScope";
import { useTheme, useThemedStyles, type Theme } from "../theme";
import { AmountText } from "./AmountText";

export interface Category {
  key: string;
  label: string;
  amount: Amount;
  /** 0..1 share of the shown total. */
  share: number;
  /** Absent for the folded "Other" row, which drills into nothing. */
  accountId: string | null;
}

function createStyles(theme: Theme) {
  return StyleSheet.create({
    card: {
      backgroundColor: theme.colors.surfaceRaised,
      borderRadius: theme.radius.md,
      padding: theme.spacing.lg,
      gap: theme.spacing.md,
    },
    bar: {
      flexDirection: "row",
      height: 12,
      borderRadius: theme.radius.full,
      overflow: "hidden",
    },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing.md,
    },
    swatch: {
      width: 12,
      height: 12,
      borderRadius: 3,
      flexShrink: 0,
    },
    label: {
      flex: 1,
      fontSize: 14,
      color: theme.colors.text,
    },
    labelPlain: {
      color: theme.colors.muted,
    },
    share: {
      fontSize: 12,
      color: theme.colors.muted,
      width: 44,
      textAlign: "right",
    },
    totalRow: {
      borderTopWidth: 1,
      borderTopColor: theme.colors.border,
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
    loading: {
      fontSize: 12,
      color: theme.colors.muted,
    },
  });
}

/** The web pie's slices, kept as rows with an Amount for `formatAmount`. */
function categoriesOf(report: IncomeStatement, accounts: readonly Account[], otherLabel: string): Category[] {
  const rowsById = new Map(report.rows.map((r) => [r.account_id, r]));
  const seed = report.rows[0]?.own_value;
  return categorySlices(report.rows, accounts, "EXPENSE", otherLabel).map((slice: PieSlice) => ({
    key: slice.accountId ?? "other",
    label: slice.label,
    amount: slice.accountId
      ? { ...rowsById.get(slice.accountId)!.own_value, minor: slice.minor }
      : {
          commodity_id: seed?.commodity_id ?? "",
          commodity: report.target,
          minor: slice.minor,
          scale: seed?.scale ?? 100,
          text: "",
        },
    share: slice.share,
    accountId: slice.accountId ?? null,
  }));
}

export function CategoryBreakdown({
  period,
  onSelect,
}: {
  period: { start: string; end: string };
  onSelect: (category: { accountId: string; label: string }) => void;
}) {
  const t = useT();
  const styles = useThemedStyles(createStyles);
  const palette = useTheme().chart.palette;
  const bookId = useBookId();
  const query = useMemo(
    () => ({ start: period.start, end: period.end, include_closed: true }),
    [period.start, period.end],
  );
  // Same request as web's "Expenses by category" — closed accounts included so
  // the breakdown adds up to the total.
  const report = useIncomeStatement(bookId, query, period.start <= period.end);
  const accounts = useAccounts(bookId, { include_closed: true });

  const categories = useMemo(
    () => (report.data && accounts.data ? categoriesOf(report.data, accounts.data, t("Other")) : []),
    [report.data, accounts.data, t],
  );
  const total = useMemo(() => sumAmounts(categories.map((c) => c.amount)), [categories]);

  return (
    <View style={styles.card} testID="category-breakdown">
      {report.isPending && !report.isError ? <Text style={styles.loading}>{t("Loading…")}</Text> : null}
      {report.error ? <Text style={styles.error}>{report.error.message}</Text> : null}
      {report.data && categories.length === 0 ? (
        <Text style={styles.empty}>{t("Nothing to show for this period.")}</Text>
      ) : null}
      {categories.length > 0 && (
        <>
          <View style={styles.bar} testID="category-bar">
            {categories.map((c, i) => (
              <View
                key={c.key}
                style={{
                  flexBasis: `${Math.max(c.share * 100, 0.5)}%`,
                  backgroundColor: palette[i % palette.length],
                }}
              />
            ))}
          </View>
          {categories.map((c, i) => {
            const accountId = c.accountId;
            const content = (
              <>
                <View style={[styles.swatch, { backgroundColor: palette[i % palette.length] }]} />
                <Text style={[styles.label, accountId === null && styles.labelPlain]} numberOfLines={1}>
                  {c.label}
                </Text>
                <AmountText amount={c.amount} withCommodity />
                <Text style={styles.share}>{Math.round(c.share * 100)}%</Text>
              </>
            );
            return accountId ? (
              <Pressable
                key={c.key}
                accessibilityRole="button"
                style={styles.row}
                onPress={() => onSelect({ accountId, label: c.label })}
                testID={`category-row-${accountId}`}
              >
                {content}
              </Pressable>
            ) : (
              <View key={c.key} style={styles.row} testID="category-row-other">
                {content}
              </View>
            );
          })}
          <View style={[styles.row, styles.totalRow]} testID="category-total">
            <Text style={styles.label}>{t("Total")}</Text>
            <AmountText amount={total} withCommodity strong />
            <Text style={styles.share} />
          </View>
        </>
      )}
    </View>
  );
}
