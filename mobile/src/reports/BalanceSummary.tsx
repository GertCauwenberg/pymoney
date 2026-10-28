/**
 * The Home balances (E2.1 / scenario 2). Same `useBalanceSheet` payload, same
 * `sectionRows`, same `formatAmount` calls as the web balance sheet — a figure
 * here is byte-identical to the web report for the same book and date. The
 * three totals (net worth, total assets, total liabilities) are the web's
 * footer rows; below them each class shows its top-level accounts, whose
 * `display_value` is the subtree total.
 */
import { useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";

import { leafName, sectionRows, today } from "@pymoney/core";
import type { Section } from "@pymoney/core";
import { useAccounts, useBalanceSheet, useT } from "@pymoney/core/hooks";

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
    asOf: {
      fontSize: 12,
      color: theme.colors.muted,
    },
    row: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "baseline",
      gap: theme.spacing.md,
    },
    label: {
      fontSize: 14,
      color: theme.colors.text,
      flexShrink: 1,
    },
    labelStrong: {
      fontWeight: "700",
    },
    section: {
      marginTop: theme.spacing.xs,
    },
    sectionLabel: {
      fontSize: 14,
      fontWeight: "700",
      color: theme.colors.text,
    },
    account: {
      paddingLeft: theme.spacing.lg,
    },
    error: {
      fontSize: 13,
      color: theme.colors.negative,
    },
  });
}

export function BalanceSummary() {
  const t = useT();
  const styles = useThemedStyles(createStyles);
  const bookId = useBookId();
  const asOf = today();
  const query = useMemo(() => ({ as_of: asOf }), [asOf]);
  const report = useBalanceSheet(bookId, query);
  const accounts = useAccounts(bookId, { include_closed: true });

  const sections: Section[] = useMemo(
    () => (report.data && accounts.data ? sectionRows(report.data.rows, accounts.data, ["ASSET", "LIABILITY", "EQUITY"]) : []),
    [report.data, accounts.data],
  );

  return (
    <View style={styles.card} testID="home-balances">
      <View style={styles.header}>
        <Text style={styles.title}>{t("Balances")}</Text>
        {report.data ? <Text style={styles.asOf}>{t("As of {date}", { date: report.data.as_of })}</Text> : null}
      </View>
      {report.isPending && !report.isError ? <Text style={styles.asOf}>{t("Loading…")}</Text> : null}
      {report.error ? <Text style={styles.error}>{report.error.message}</Text> : null}
      {report.data && (
        <>
          <View style={styles.row} testID="home-net-worth">
            <Text style={[styles.label, styles.labelStrong]}>{t("Net worth")}</Text>
            <AmountText amount={report.data.net_worth} withCommodity strong />
          </View>
          <View style={styles.row} testID="home-total-assets">
            <Text style={styles.label}>{t("Total assets")}</Text>
            <AmountText amount={report.data.assets} withCommodity />
          </View>
          <View style={styles.row} testID="home-total-liabilities">
            <Text style={styles.label}>{t("Total liabilities")}</Text>
            <AmountText amount={report.data.liabilities_owed} withCommodity />
          </View>
          {sections.map((section) => (
            <View key={section.accountClass} style={styles.section} testID={`home-section-${section.accountClass}`}>
              <View style={styles.row} testID={`home-section-total-${section.accountClass}`}>
                <Text style={styles.sectionLabel}>{t(section.label)}</Text>
                <AmountText amount={section.total} strong />
              </View>
              {section.rows
                .filter((row) => row.depth === 0)
                .map((row) => (
                  <View key={row.account_id} style={[styles.row, styles.account]} testID={`home-row-${row.account_id}`}>
                    <Text style={styles.label}>{leafName(row.path)}</Text>
                    <AmountText amount={row.display_value} />
                  </View>
                ))}
            </View>
          ))}
        </>
      )}
    </View>
  );
}
