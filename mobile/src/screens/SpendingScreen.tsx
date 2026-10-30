/**
 * The Spending tab (E2.2 / scenario 1): period chips, a custom range, and the
 * category breakdown. The chips are MOBILE.md's set (this/last month, 3/12
 * mo, custom) plus the "Last 30 days" 'lately' window the Home list shares;
 * every range comes from `periods.ts` (`periodFor` / `isoDate` / `isIsoDate`).
 * Tapping a category is the drill-down — two taps from here to its register.
 */
import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";

import { PERIOD_PRESETS, isIsoDate, isoDate, periodFor, today } from "@pymoney/core";
import type { Period, PeriodPreset } from "@pymoney/core";
import { useT } from "@pymoney/core/hooks";

import { useBookId } from "../book/BookScope";
import { CategoryBreakdown } from "../reports/CategoryBreakdown";
import { useThemedStyles, type Theme } from "../theme";

type ChipId = "last-30-days" | PeriodPreset | "custom";

function last30Days(now = new Date()): Period {
  return { start: isoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 30)), end: today(now) };
}

const PRESET_CHIPS: readonly { id: ChipId; label: string }[] = [
  { id: "last-30-days", label: "Last 30 days" },
  ...PERIOD_PRESETS.map((p) => ({ id: p.id as ChipId, label: p.label })),
  { id: "custom", label: "Custom period" },
];

function createStyles(theme: Theme) {
  return StyleSheet.create({
    container: {
      padding: theme.spacing.xl,
      gap: theme.spacing.lg,
      backgroundColor: theme.colors.surface,
    },
    chips: {
      flexDirection: "row",
      gap: theme.spacing.sm,
    },
    chip: {
      borderRadius: theme.radius.full,
      borderWidth: 1,
      borderColor: theme.colors.border,
      paddingHorizontal: 14,
      paddingVertical: 8,
    },
    chipActive: {
      backgroundColor: theme.colors.accent,
      borderColor: theme.colors.accent,
    },
    chipText: {
      fontSize: 13,
      color: theme.colors.text,
    },
    chipTextActive: {
      color: theme.colors.accentText,
      fontWeight: "600",
    },
    custom: {
      flexDirection: "row",
      gap: theme.spacing.md,
    },
    field: {
      flex: 1,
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
    caption: {
      fontSize: 12,
      color: theme.colors.muted,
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
  });
}

export function SpendingScreen() {
  const t = useT();
  const router = useRouter();
  const styles = useThemedStyles(createStyles);
  const bookId = useBookId();
  const [chip, setChip] = useState<ChipId>("last-30-days");
  const [start, setStart] = useState(() => last30Days().start);
  const [end, setEnd] = useState(() => last30Days().end);

  const dateProblem = !isIsoDate(start) || !isIsoDate(end) ? t("A date is needed.") : start > end ? t("The period ends before it starts.") : null;
  const period = useMemo(() => (dateProblem ? null : { start, end }), [dateProblem, start, end]);

  const pick = (id: ChipId) => {
    setChip(id);
    if (id === "custom") return;
    const range = id === "last-30-days" ? last30Days() : periodFor(id);
    setStart(range.start);
    setEnd(range.end);
  };
  const editDate = (which: "start" | "end", value: string) => {
    setChip("custom");
    if (which === "start") setStart(value);
    else setEnd(value);
  };

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} testID="period-chips">
        {PRESET_CHIPS.map(({ id, label }) => (
          <Pressable
            key={id}
            accessibilityRole="button"
            accessibilityState={{ selected: chip === id }}
            style={[styles.chip, chip === id && styles.chipActive]}
            onPress={() => pick(id)}
            testID={`period-chip-${id}`}
          >
            {/* "Custom period" is literal so the i18n extractor gates it here;
                preset labels come from periods.ts's table (via label_keys). */}
            <Text style={[styles.chipText, chip === id && styles.chipTextActive]}>
              {id === "custom" ? t("Custom period") : t(label)}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
      {chip === "custom" && (
        <View style={styles.custom}>
          <View style={styles.field}>
            <Text style={styles.fieldLabel}>{t("From")}</Text>
            <TextInput
              style={styles.input}
              value={start}
              onChangeText={(value) => editDate("start", value)}
              placeholder="2026-01-31"
              autoCapitalize="none"
              testID="custom-start"
            />
          </View>
          <View style={styles.field}>
            <Text style={styles.fieldLabel}>{t("To")}</Text>
            <TextInput
              style={styles.input}
              value={end}
              onChangeText={(value) => editDate("end", value)}
              placeholder="2026-01-31"
              autoCapitalize="none"
              testID="custom-end"
            />
          </View>
        </View>
      )}
      {dateProblem ? <Text style={styles.warning}>{dateProblem}</Text> : <Text style={styles.caption}>{start} – {end}</Text>}
      {period && (
        <CategoryBreakdown
          period={period}
          onSelect={({ accountId, label }) =>
            router.push({
              pathname: "/(book)/[bookId]/category/[accountId]",
              params: { bookId, accountId, start: period.start, end: period.end, label },
            })
          }
        />
      )}
    </ScrollView>
  );
}
