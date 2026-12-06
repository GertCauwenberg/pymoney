/**
 * Sync status chip (E2.1), rendered from `useSyncStatus` (E5.1): the pull
 * state, the last sync time, and the queue's counts (E5.3) — what is still
 * on its way and what the server refused. Stale stamps arrive with E5.2.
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
  const { state, pending, rejected } = useSyncStatus();
  const label = state === "syncing" ? t("Syncing…") : state === "error" ? t("Sync failed") : t("Online");
  const counts = [
    ...(pending > 0 ? [t("{count} waiting for the server", { count: pending })] : []),
    ...(rejected > 0 ? [t("{count} rejected…", { count: rejected })] : []),
  ].join(" · ");
  return (
    <View style={styles.chip} testID="home-sync-chip">
      <View
        style={[
          styles.dot,
          state === "syncing" ? styles.dotBusy : state === "error" ? styles.dotError : null,
        ]}
      />
      <Text style={styles.label}>{label}</Text>
      {counts ? (
        <Text style={styles.label} testID="home-sync-counts">
          {counts}
        </Text>
      ) : null}
    </View>
  );
}
