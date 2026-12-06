/**
 * The Home dashboard (E2.1 / scenario 2): balances, quick actions, recent
 * transactions, and the seams later phases fill — the sync chip's state (E5),
 * the scan action (E4), the BudgetCard slot (E6.1). The book name stays on
 * screen: it is what proves a book switch reloaded the tabs (E1.2).
 */
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { useBook, useT } from "@pymoney/core/hooks";

import { useBookId } from "../book/BookScope";
import { BalanceSummary } from "../reports/BalanceSummary";
import { RecentTransactions } from "../reports/RecentTransactions";
import { useSyncNow, useSyncStatus } from "../sync/SyncProvider";
import { SyncStatusChip } from "../sync/SyncStatusChip";
import { useThemedStyles, type Theme } from "../theme";

function createStyles(theme: Theme) {
  return StyleSheet.create({
    container: {
      padding: theme.spacing.xl,
      gap: theme.spacing.lg,
      backgroundColor: theme.colors.surface,
    },
    heading: {
      gap: theme.spacing.xs,
    },
    name: {
      fontSize: 24,
      fontWeight: "700",
      color: theme.colors.text,
    },
    role: {
      fontSize: 14,
      color: theme.colors.muted,
    },
    sectionTitle: {
      fontSize: 16,
      fontWeight: "700",
      color: theme.colors.text,
    },
    actions: {
      flexDirection: "row",
      gap: theme.spacing.md,
    },
    action: {
      flex: 1,
      backgroundColor: theme.colors.accent,
      borderRadius: theme.radius.sm,
      paddingVertical: 12,
      alignItems: "center",
    },
    actionDisabled: {
      backgroundColor: theme.colors.surfaceRaised,
      borderWidth: 1,
      borderColor: theme.colors.border,
      opacity: 0.6,
    },
    actionText: {
      color: theme.colors.accentText,
      fontWeight: "600",
      fontSize: 16,
    },
    actionTextDisabled: {
      color: theme.colors.muted,
    },
    error: {
      fontSize: 13,
      color: theme.colors.negative,
    },
    banner: {
      gap: 2,
      borderWidth: 1,
      borderColor: theme.colors.warningBorder,
      backgroundColor: theme.colors.warningBg,
      borderRadius: theme.radius.sm,
      padding: theme.spacing.md,
    },
    bannerText: {
      fontSize: 13,
      color: theme.colors.warningText,
    },
    bannerAction: {
      fontSize: 13,
      fontWeight: "700",
      color: theme.colors.warningText,
    },
  });
}

export function HomeScreen() {
  const t = useT();
  const router = useRouter();
  const styles = useThemedStyles(createStyles);
  const bookId = useBookId();
  const book = useBook(bookId);
  const syncNow = useSyncNow();
  const { state, rejected } = useSyncStatus();
  return (
    <ScrollView
      contentContainerStyle={styles.container}
      testID="home-scroll"
      refreshControl={
        <RefreshControl
          refreshing={state === "syncing"}
          onRefresh={syncNow}
          testID="home-refresh"
        />
      }
    >
      <View style={styles.heading}>
        <Text style={styles.name} testID="home-book-name">
          {book.data?.name ?? ""}
        </Text>
        {book.data?.role ? <Text style={styles.role}>{t(book.data.role)}</Text> : null}
        {book.error ? <Text style={styles.error}>{book.error.message}</Text> : null}
        <SyncStatusChip />
        {/* E5.3: rejections are never silent — the banner leads to the repair. */}
        {rejected > 0 ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push({ pathname: "/(book)/[bookId]/sync-issues", params: { bookId } })}
            style={styles.banner}
            testID="home-sync-banner"
          >
            <Text style={styles.bannerText}>{t("Some changes were refused by the server.")}</Text>
            <Text style={styles.bannerAction}>{t("Sync issues")}</Text>
          </Pressable>
        ) : null}
      </View>
      <View>
        <Text style={styles.sectionTitle}>{t("Quick actions")}</Text>
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            style={styles.action}
            onPress={() => router.push({ pathname: "/(book)/[bookId]/transactions/new", params: { bookId } })}
            testID="home-quick-add"
          >
            <Text style={styles.actionText}>{t("Add transaction")}</Text>
          </Pressable>
          {/* Enabled by E4.1 (camera + gallery capture). */}
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: true }}
            disabled
            style={[styles.action, styles.actionDisabled]}
            testID="home-quick-scan"
          >
            <Text style={[styles.actionText, styles.actionTextDisabled]}>{t("Scan receipt")}</Text>
          </Pressable>
        </View>
      </View>
      <BalanceSummary />
      {/* BudgetCard (this month's plan, spent vs remaining) lands here with E6.1. */}
      <RecentTransactions />
    </ScrollView>
  );
}
