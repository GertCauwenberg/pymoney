/**
 * Sync status chip (E2.1) and the state seam E5 fills. Until the mirror pull
 * and the outbox land, every read is a live API call and nothing is queued:
 * `useSyncStatus` is the stub below. E5 replaces it with real state (pending
 * writes, rejected writes, last sync) and the chip keeps its shape.
 */
import { StyleSheet, Text, View } from "react-native";

import { useT } from "@pymoney/core/hooks";

import { useThemedStyles, type Theme } from "../theme";

export interface SyncStatus {
  /** What the figures on screen are: live API for now. */
  state: "online";
  /** Writes waiting to replay (E5.3). */
  pending: number;
  /** Rejected writes awaiting repair (E5.3). */
  rejected: number;
}

const LIVE: SyncStatus = { state: "online", pending: 0, rejected: 0 };

export function useSyncStatus(): SyncStatus {
  return LIVE;
}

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
  return (
    <View style={styles.chip} testID="home-sync-chip">
      <View style={styles.dot} />
      {/* Reads `useSyncStatus` (E5) for pending / rejected counts when they exist. */}
      <Text style={styles.label}>{t("Online")}</Text>
    </View>
  );
}
