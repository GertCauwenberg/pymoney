/**
 * The transaction entry form (E3.1): web's `TransactionForm` rules on a phone.
 * Amounts are held as the strings the user typed and travel to the wire as
 * those exact decimals — `parseDecimal` is only ever asked whether a typed
 * amount is legal, never used to store one. Problems come from
 * `validateDraft` verbatim and appear after the first submit attempt, as on
 * web; the footer reads web's "blank leg gets … / balanced / off by …" from
 * `draftBalance`.
 */
import { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import {
  balanceAmount,
  draftBalance,
  emptyLeg,
  validateDraft,
} from "@pymoney/core";
import type {
  Account,
  Commodity,
  DraftProblem,
  Payee,
  Tag,
  TransactionDraft,
} from "@pymoney/core";
import { useT } from "@pymoney/core/hooks";

import { AmountText } from "../reports/AmountText";
import { TypeaheadField, type TypeaheadValue } from "../components/TypeaheadField";
import { useThemedStyles, type Theme } from "../theme";

function createStyles(theme: Theme) {
  return StyleSheet.create({
    form: {
      gap: theme.spacing.lg,
    },
    field: {
      gap: theme.spacing.xs,
    },
    label: {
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
    leg: {
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.radius.sm,
      padding: theme.spacing.md,
      gap: theme.spacing.md,
    },
    legTop: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "flex-end",
    },
    remove: {
      minWidth: 44,
      minHeight: 44,
      alignItems: "center",
      justifyContent: "center",
    },
    removePressed: {
      opacity: 0.6,
    },
    removeGlyph: {
      fontSize: 20,
      color: theme.colors.muted,
    },
    add: {
      alignSelf: "flex-start",
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.radius.sm,
      paddingHorizontal: 16,
      paddingVertical: 10,
    },
    addPressed: {
      opacity: 0.6,
    },
    addText: {
      fontSize: 14,
      color: theme.colors.text,
    },
    footer: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing.xs,
    },
    footerText: {
      fontSize: 14,
      color: theme.colors.muted,
    },
    footerNegative: {
      color: theme.colors.negative,
    },
    hint: {
      fontSize: 12,
      color: theme.colors.muted,
    },
    problem: {
      fontSize: 13,
      color: theme.colors.warningText,
      backgroundColor: theme.colors.warningBg,
      borderWidth: 1,
      borderColor: theme.colors.warningBorder,
      borderRadius: theme.radius.sm,
      padding: theme.spacing.md,
    },
    error: {
      fontSize: 13,
      color: theme.colors.negative,
    },
    submit: {
      backgroundColor: theme.colors.accent,
      borderRadius: theme.radius.sm,
      paddingVertical: 14,
      alignItems: "center",
    },
    submitPressed: {
      opacity: 0.6,
    },
    submitDisabled: {
      opacity: 0.6,
    },
    submitText: {
      color: theme.colors.accentText,
      fontWeight: "600",
      fontSize: 16,
    },
  });
}

/** A single-select picker's value: the last choice, or none. */
function onlyOne(next: readonly TypeaheadValue[]): string {
  return next.length > 0 ? next[next.length - 1]!.id : "";
}

export function DraftForm({
  bookId,
  draft,
  onChange,
  accounts,
  payees,
  tags,
  currency,
  commodities,
  submitting,
  error,
  submitLabel,
  onSubmit,
}: {
  bookId: string;
  draft: TransactionDraft;
  onChange: (next: TransactionDraft) => void;
  accounts: readonly Account[];
  payees: readonly Payee[];
  tags: readonly Tag[];
  /** The transaction currency: the book's base when new (E3.1 has no picker), the transaction's own when editing. */
  currency: Commodity;
  commodities: ReadonlyMap<string, Commodity>;
  submitting: boolean;
  error: string | null;
  /** "Post" for a new transaction, "Save" when editing (E3.2). */
  submitLabel?: string;
  onSubmit: () => void;
}) {
  const t = useT();
  const styles = useThemedStyles(createStyles);
  /** Problems show once the user has tried to post, as on web. */
  const [touched, setTouched] = useState(false);

  const accountPaths = new Map(accounts.map((a) => [a.id, a.path]));
  const payeeNames = new Map(payees.map((p) => [p.id, p.name]));
  const tagNames = new Map(tags.map((tg) => [tg.id, tg.name]));
  const accountsById = new Map(accounts.map((a) => [a.id, a]));

  const problems = validateDraft(draft, accountsById, currency, commodities);
  const problemsFor = (leg: number | null): DraftProblem[] => problems.filter((p) => p.leg === leg);
  const balance = draftBalance(draft, currency);
  const canRemove = draft.legs.length > 2;

  const set = (patch: Partial<TransactionDraft>) => onChange({ ...draft, ...patch });
  const setLeg = (index: number, patch: Partial<TransactionDraft["legs"][number]>) =>
    onChange({ ...draft, legs: draft.legs.map((leg, i) => (i === index ? { ...leg, ...patch } : leg)) });
  const removeLeg = (index: number) =>
    onChange({ ...draft, legs: draft.legs.filter((_, i) => i !== index) });

  return (
    <View style={styles.form} testID="transaction-entry">
      <View style={styles.field}>
        <Text style={styles.label}>{t("Date")}</Text>
        <TextInput
          style={styles.input}
          value={draft.date}
          onChangeText={(date) => set({ date })}
          accessibilityLabel={t("Date")}
          placeholder="2026-01-31"
          autoCapitalize="none"
          testID="entry-date"
        />
      </View>

      <TypeaheadField
        kind="payee"
        bookId={bookId}
        label={t("Payee")}
        clearable
        selected={
          draft.payee_id === null
            ? []
            : [{ id: draft.payee_id, label: payeeNames.get(draft.payee_id) ?? draft.payee_id }]
        }
        onChange={(next) => set({ payee_id: onlyOne(next) || null })}
      />

      <View style={styles.field}>
        <Text style={styles.label}>{t("Memo")}</Text>
        <TextInput
          style={styles.input}
          value={draft.memo}
          onChangeText={(memo) => set({ memo })}
          accessibilityLabel={t("Memo")}
          testID="entry-memo"
        />
      </View>

      <View style={styles.field}>
        <Text style={styles.label}>{t("Number")}</Text>
        <TextInput
          style={styles.input}
          value={draft.number}
          onChangeText={(number) => set({ number })}
          accessibilityLabel={t("Number")}
          autoCapitalize="none"
          testID="entry-number"
        />
      </View>

      {draft.legs.map((leg, i) => (
        <View style={styles.leg} key={leg.key}>
          <View style={styles.legTop}>
            <Pressable
              onPress={() => removeLeg(i)}
              disabled={!canRemove}
              accessibilityRole="button"
              accessibilityLabel={t("Remove leg {n}", { n: i + 1 })}
              accessibilityState={{ disabled: !canRemove }}
              hitSlop={8}
              style={({ pressed }) => [styles.remove, pressed && styles.removePressed]}
              testID={`entry-remove-${i}`}
            >
              <Text style={styles.removeGlyph}>×</Text>
            </Pressable>
          </View>

          <TypeaheadField
            kind="account"
            bookId={bookId}
            label={t("Account of leg {n}", { n: i + 1 })}
            postableOnly
            creatable={false}
            selected={
              leg.account_id === ""
                ? []
                : [{ id: leg.account_id, label: accountPaths.get(leg.account_id) ?? leg.account_id }]
            }
            onChange={(next) => setLeg(i, { account_id: onlyOne(next) })}
          />

          <View style={styles.field}>
            <Text style={styles.label}>{t("Amount of leg {n}", { n: i + 1 })}</Text>
            <TextInput
              style={styles.input}
              value={leg.value}
              onChangeText={(value) => setLeg(i, { value })}
              accessibilityLabel={t("Amount of leg {n}", { n: i + 1 })}
              inputMode="decimal"
              placeholder={balance.blank && leg.value === "" ? t("balances") : "0.00"}
              testID={`entry-leg-${i}-value`}
            />
          </View>

          <TypeaheadField
            kind="tag"
            bookId={bookId}
            label={t("Tags of leg {n}", { n: i + 1 })}
            multi
            selected={leg.tag_ids.map((id) => ({ id, label: tagNames.get(id) ?? id }))}
            onChange={(next) => setLeg(i, { tag_ids: next.map((v) => v.id) })}
          />

          {touched
            ? problemsFor(i).map((p) => (
                <Text key={p.message} style={styles.problem}>
                  {p.message}
                </Text>
              ))
            : null}
        </View>
      ))}

      <Pressable
        onPress={() => set({ legs: [...draft.legs, emptyLeg()] })}
        accessibilityRole="button"
        style={({ pressed }) => [styles.add, pressed && styles.addPressed]}
        testID="entry-add-leg"
      >
        <Text style={styles.addText}>{t("Add leg")}</Text>
      </Pressable>

      <View style={styles.footer} testID="entry-balance">
        <Text
          style={[styles.footerText, balance.blank || balance.sum === 0n ? null : styles.footerNegative]}
        >
          {balance.blank ? t("blank leg gets") : balance.sum === 0n ? t("balanced") : t("off by")}
        </Text>
        {balance.blank ? (
          <AmountText amount={balanceAmount(-balance.sum, currency)} />
        ) : balance.sum === 0n ? null : (
          <AmountText amount={balanceAmount(balance.sum, currency)} style={styles.footerNegative} />
        )}
      </View>

      <Text style={styles.hint}>
        {t(
          "Money into an account is positive, money out of it negative. Leave one amount blank and it takes whatever balances the entry.",
        )}
      </Text>

      {touched
        ? problemsFor(null).map((p) => (
            <Text key={p.message} style={styles.problem}>
              {p.message}
            </Text>
          ))
        : null}

      {error !== null ? <Text style={styles.error}>{error}</Text> : null}

      <Pressable
        onPress={() => {
          setTouched(true);
          if (problems.length === 0) onSubmit();
        }}
        disabled={submitting}
        accessibilityRole="button"
        accessibilityState={{ disabled: submitting }}
        style={({ pressed }) => [styles.submit, pressed && styles.submitPressed, submitting && styles.submitDisabled]}
        testID="entry-submit"
      >
        <Text style={styles.submitText}>{submitLabel ?? t("Post")}</Text>
      </Pressable>
    </View>
  );
}
