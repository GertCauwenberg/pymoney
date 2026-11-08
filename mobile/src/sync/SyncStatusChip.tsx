/**
 * Sync status chip (E2.1), rendered from `useSyncStatus` (E5.1): the pull
 * state and the last sync time. Pending/rejected counts arrive with the
 * outbox (E5.3), stale stamps with E5.2.
 */
import { StyleSheet, Text, View } from "react-native";

import { useT } from "@pymoney/core/hooks";

import { useThemedStyles, type Theme } from "../theme";
import { useSyncStatus } from "./SyncProvider";

function createStyles(theme: Theme) {
  return StyleSheet.create({
    chip: {
      flexDirection: "row",
      alignItems: "center",
      alignSelf: "flex-start",
      gap: 6,
      borderRadius: theme.radius.full,
      paddingHorizontal: 10,
      paddingVertical: 4,
      backgroundColor: theme.colors.accentSoft,
    },
    dot: {
      width: 8,
      height: 8,
      borderRadius: 4,
      backgroundColor: theme.colors.positive,
    },
    dotBusy: {
      backgroundColor: theme.colors.accent,
    },
    dotError: {
      backgroundColor: theme.colors.negative,
    },
    label: {
      fontSize: 12,
      fontWeight: "600",
      color: theme.colors.text,
    },
  });
}

export function SyncStatusChip() {
  const t = useT();
  const styles = useThemedStyles(createStyles);
  const { state } = useSyncStatus();
  const label = state === "syncing" ? t("Syncing…") : state === "error" ? t("Sync failed") : t("Online");
  return (
    <View style={styles.chip} testID="home-sync-chip">
      <View
        style={[
          styles.dot,
          state === "syncing" ? styles.dotBusy : state === "error" ? styles.dotError : null,
        ]}
      />
      <Text style={styles.label}>{label}</Text>
    </View>
  );
}
