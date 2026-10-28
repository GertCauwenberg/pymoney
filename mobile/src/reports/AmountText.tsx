/**
 * An amount on screen (E2.1): always through `formatAmount` on the exact
 * minor units — never `Amount.text` — with the web's `.money--negative`
 * convention applied as a tint. Every figure in the app renders here, so the
 * "every figure through `formatAmount`" rule has one place to hold.
 */
import { StyleSheet, Text, type TextStyle } from "react-native";

import { formatAmount, isNegative } from "@pymoney/core";
import type { Amount } from "@pymoney/core";
import { useLocale } from "@pymoney/core/hooks";

import { useThemedStyles, type Theme } from "../theme";

function createStyles(theme: Theme) {
  return StyleSheet.create({
    money: {
      fontVariant: ["tabular-nums"],
      color: theme.colors.text,
    },
    negative: {
      color: theme.colors.negative,
    },
    strong: {
      fontWeight: "700",
    },
  });
}

export function AmountText({
  amount,
  withCommodity = false,
  blankZero = false,
  strong = false,
  style,
}: {
  amount: Amount | null | undefined;
  withCommodity?: boolean;
  blankZero?: boolean;
  strong?: boolean;
  style?: TextStyle;
}) {
  const locale = useLocale();
  const styles = useThemedStyles(createStyles);
  if (!amount) return <Text style={[styles.money, style]}>—</Text>;
  return (
    <Text style={[styles.money, isNegative(amount) && styles.negative, strong && styles.strong, style]}>
      {formatAmount(amount, { locale, withCommodity, blankZero })}
    </Text>
  );
}
