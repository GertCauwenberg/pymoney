/**
 * The Search tab (E2.3 / scenario 3): every criterion of
 * `GET /transactions/search`, web's `SearchPage` rules throughout — `q` is
 * labelled honestly "Memo or number" (it does not match payee or account
 * names; those are picker filters), amounts are typed decimals sent exactly
 * as typed, and the criteria themselves live in the route's params so a
 * search can be refined, bookmarked or shared. Results are web's search list;
 * rows are display-only until E2.4 gives them a detail screen.
 */
import { useMemo } from "react";
import { Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";

import { useAccounts, usePayees, useT, useTags, useTransactionSearch } from "@pymoney/core/hooks";

import { useBookId } from "../book/BookScope";
import { TypeaheadField, type TypeaheadValue } from "../components/TypeaheadField";
import { TransactionRow } from "../reports/TransactionRow";
import {
  SEARCH_DEFAULTS,
  searchIsEmpty,
  searchProblems,
  toSearchQuery,
  type SearchCriteria,
} from "../search/criteria";
import { useThemedStyles, type Theme } from "../theme";

function createStyles(theme: Theme) {
  return StyleSheet.create({
    container: {
      padding: theme.spacing.xl,
      gap: theme.spacing.lg,
      backgroundColor: theme.colors.surface,
    },
    caption: {
      fontSize: 12,
      color: theme.colors.muted,
    },
    field: {
      gap: theme.spacing.xs,
    },
    fieldLabel: {
      fontSize: 12,
      color: theme.colors.muted,
    },
    input: {
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.radius.sm,
      paddingHorizontal: 12,
      paddingVertical: 10,
      fontSize: 14,
      color: theme.colors.text,
      backgroundColor: theme.colors.surfaceRaised,
    },
    hint: {
      fontSize: 11,
      color: theme.colors.muted,
    },
    rangeRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing.md,
    },
    rangeInput: {
      flex: 1,
    },
    andText: {
      fontSize: 13,
      color: theme.colors.muted,
    },
    toggleRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing.md,
    },
    toggleLabel: {
      fontSize: 14,
      color: theme.colors.text,
    },
    warning: {
      fontSize: 13,
      color: theme.colors.warningText,
      backgroundColor: theme.colors.warningBg,
      borderWidth: 1,
      borderColor: theme.colors.warningBorder,
      borderRadius: theme.radius.sm,
      padding: theme.spacing.md,
    },
    clear: {
      alignSelf: "flex-start",
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.radius.sm,
      paddingHorizontal: 16,
      paddingVertical: 10,
    },
    clearPressed: {
      opacity: 0.6,
    },
    clearText: {
      fontSize: 14,
      color: theme.colors.text,
    },
    summary: {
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

/** A single-select picker's value: the last choice, or none. */
function onlyOne(next: readonly TypeaheadValue[]): string {
  return next.length > 0 ? next[next.length - 1]!.id : "";
}

export function SearchScreen({
  criteria,
  onChange,
}: {
  criteria: SearchCriteria;
  onChange: (next: SearchCriteria) => void;
}) {
  const t = useT();
  const styles = useThemedStyles(createStyles);
  const bookId = useBookId();

  // The name maps are the screen's own reads (rows show payee names) and the
  // pickers' labels; `@pymoney/core/hooks` caches both against one query key.
  const accounts = useAccounts(bookId);
  const payees = usePayees(bookId);
  const tags = useTags(bookId);
  const accountPaths = useMemo(
    () => new Map((accounts.data ?? []).map((a) => [a.id, a.path])),
    [accounts.data],
  );
  const payeeNames = useMemo(() => new Map((payees.data ?? []).map((p) => [p.id, p.name])), [payees.data]);
  const tagNames = useMemo(() => new Map((tags.data ?? []).map((tg) => [tg.id, tg.name])), [tags.data]);

  const problems = searchProblems(criteria);
  const query = toSearchQuery(criteria);
  const results = useTransactionSearch(bookId, query);
  const count = results.data?.items.length ?? 0;

  const set = (patch: Partial<SearchCriteria>) => onChange({ ...criteria, ...patch });

  return (
    <ScrollView contentContainerStyle={styles.container} testID="search-screen">
      <Text style={styles.caption}>{t("Every criterion narrows the search; fill in one or more.")}</Text>

      <View style={styles.field}>
        <Text style={styles.fieldLabel}>{t("Memo or number")}</Text>
        <TextInput
          style={styles.input}
          value={criteria.q}
          onChangeText={(q) => set({ q })}
          accessibilityLabel={t("Memo or number")}
          autoCapitalize="none"
          testID="search-q"
        />
        <Text style={styles.hint}>{t("A word from the memo, or a cheque number")}</Text>
      </View>

      <View style={styles.field}>
        <Text style={styles.fieldLabel}>{t("Amount")}</Text>
        <TextInput
          style={styles.input}
          value={criteria.amount}
          onChangeText={(amount) => set({ amount })}
          accessibilityLabel={t("Amount")}
          inputMode="decimal"
          testID="search-amount"
        />
        <Text style={styles.hint}>{t("exactly")}</Text>
      </View>

      <View style={styles.field}>
        <Text style={styles.fieldLabel}>{t("or between")}</Text>
        <View style={styles.rangeRow}>
          <TextInput
            style={[styles.input, styles.rangeInput]}
            value={criteria.min}
            onChangeText={(min) => set({ min })}
            accessibilityLabel={t("Smallest amount")}
            inputMode="decimal"
            testID="search-min"
          />
          <Text style={styles.andText}>{t("and")}</Text>
          <TextInput
            style={[styles.input, styles.rangeInput]}
            value={criteria.max}
            onChangeText={(max) => set({ max })}
            accessibilityLabel={t("Largest amount")}
            inputMode="decimal"
            testID="search-max"
          />
        </View>
      </View>

      <View style={styles.field}>
        <Text style={styles.fieldLabel}>{t("From")}</Text>
        <TextInput
          style={styles.input}
          value={criteria.start}
          onChangeText={(start) => set({ start })}
          accessibilityLabel={t("From")}
          placeholder="2026-01-31"
          autoCapitalize="none"
          testID="search-start"
        />
      </View>

      <View style={styles.field}>
        <Text style={styles.fieldLabel}>{t("To")}</Text>
        <TextInput
          style={styles.input}
          value={criteria.end}
          onChangeText={(end) => set({ end })}
          accessibilityLabel={t("To")}
          placeholder="2026-01-31"
          autoCapitalize="none"
          testID="search-end"
        />
      </View>

      <TypeaheadField
        kind="account"
        bookId={bookId}
        label={t("Account")}
        clearable
        selected={criteria.account === "" ? [] : [{ id: criteria.account, label: accountPaths.get(criteria.account) ?? criteria.account }]}
        onChange={(next) => set({ account: onlyOne(next) })}
      />
      <View style={styles.toggleRow}>
        <Switch
          value={criteria.children}
          onValueChange={(children) => set({ children })}
          accessibilityLabel={t("Include sub-accounts")}
          testID="search-children"
        />
        <Text style={styles.toggleLabel}>{t("Include sub-accounts")}</Text>
      </View>

      <TypeaheadField
        kind="payee"
        bookId={bookId}
        label={t("Payee")}
        clearable
        creatable={false}
        selected={criteria.payee === "" ? [] : [{ id: criteria.payee, label: payeeNames.get(criteria.payee) ?? criteria.payee }]}
        onChange={(next) => set({ payee: onlyOne(next) })}
      />
      <TypeaheadField
        kind="tag"
        bookId={bookId}
        label={t("Tag")}
        clearable
        creatable={false}
        selected={criteria.tag === "" ? [] : [{ id: criteria.tag, label: tagNames.get(criteria.tag) ?? criteria.tag }]}
        onChange={(next) => set({ tag: onlyOne(next) })}
      />

      <Pressable
        onPress={() => onChange({ ...SEARCH_DEFAULTS })}
        disabled={searchIsEmpty(criteria)}
        accessibilityRole="button"
        style={({ pressed }) => [styles.clear, pressed && styles.clearPressed]}
        testID="search-clear"
      >
        <Text style={styles.clearText}>{t("Clear")}</Text>
      </Pressable>

      {problems.amount ? <Text style={styles.warning}>{t("Amounts are plain decimals, like 84.20.")}</Text> : null}
      {!problems.amount && problems.range ? (
        <Text style={styles.warning}>{t("The smallest amount is larger than the largest.")}</Text>
      ) : null}
      {problems.date ? <Text style={styles.warning}>{t("A date is needed.")}</Text> : null}
      {!problems.date && problems.period ? (
        <Text style={styles.warning}>{t("The period ends before it starts.")}</Text>
      ) : null}

      {results.isPending && !results.isError ? <Text style={styles.empty}>{t("Loading…")}</Text> : null}
      {results.error ? <Text style={styles.error}>{results.error.message}</Text> : null}
      {results.data && query ? (
        <>
          <Text style={styles.summary} testID="search-summary">
            {results.data.has_more
              ? t("More than {n} transactions match; showing the newest. Narrow the search.", { n: count })
              : count === 0
                ? t("Nothing matches.")
                : count === 1
                  ? t("One transaction matches.")
                  : t("{n} transactions match.", { n: count })}
          </Text>
          <View>
            {results.data.items.map((tx) => (
              <TransactionRow
                key={tx.id}
                tx={tx}
                payeeName={tx.payee_id ? payeeNames.get(tx.payee_id) : undefined}
                testID={`search-tx-${tx.id}`}
              />
            ))}
          </View>
        </>
      ) : null}
    </ScrollView>
  );
}
