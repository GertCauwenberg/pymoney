/**
 * Theme chips for the More tab (E8.1): follow the system, or force light or
 * dark. The choice is persisted like the UI language and survives a restart.
 */
import { Pressable, StyleSheet, Text, View } from "react-native";

import { useT } from "@pymoney/core/hooks";

import { useSchemeChoice, useThemedStyles, type ColorScheme, type Theme } from "./index";

function createStyles(t: Theme) {
  return StyleSheet.create({
    row: {
      flexDirection: "row",
      gap: t.spacing.sm,
    },
    chip: {
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: t.radius.full,
      borderWidth: 1,
      borderColor: t.colors.accent,
    },
    chipOn: {
      backgroundColor: t.colors.accent,
    },
    chipText: {
      color: t.colors.accent,
      fontWeight: "600",
    },
    chipTextOn: {
      color: t.colors.accentText,
    },
  });
}

export function ThemeBar() {
  const styles = useThemedStyles(createStyles);
  const t = useT();
  const { override, setOverride } = useSchemeChoice();
  const chip = (code: ColorScheme | null, label: string) => (
    <Pressable
      key={label}
      onPress={() => setOverride(code)}
      accessibilityRole="tab"
      accessibilityState={{ selected: override === code }}
      style={[styles.chip, override === code && styles.chipOn]}
      testID={`theme-${code ?? "system"}`}
    >
      <Text style={[styles.chipText, override === code && styles.chipTextOn]}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={styles.row} accessibilityRole="tablist">
      {chip(null, t("System"))}
      {chip("light", t("Light"))}
      {chip("dark", t("Dark"))}
    </View>
  );
}
