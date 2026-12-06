/**
 * Sync Issues (E5.3): the changes the server refused on replay, each with
 * the server's message verbatim ("errors are the server's") and the two
 * things the user can do — repair it (open the facts in the form and send
 * them again under a new idempotency key) or discard it. Nothing is dropped
 * silently: a refused change stays on this list until one of the two.
 */
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Stack, useRouter } from "expo-router";

import { useT } from "@pymoney/core/hooks";

import { useBookId } from "../book/BookScope";
import { useOutbox, useSyncIssues } from "../sync/SyncProvider";
import { useThemedStyles, type Theme } from "../theme";

function createStyles(theme: Theme) {
  return StyleSheet.create({
    container: {
      padding: theme.spacing.xl,
      gap: theme.spacing.lg,
      backgroundColor: theme.colors.surface,
    },
    intro: {
      fontSize: 13,
      color: theme.colors.muted,
    },
    row: {
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.radius.sm,
      padding: theme.spacing.md,
      gap: theme.spacing.sm,
    },
    summary: {
      fontSize: 14,
      fontWeight: "600",
      color: theme.colors.text,
    },
    message: {
      fontSize: 13,
      color: theme.colors.negative,
    },
    actions: {
      flexDirection: "row",
      gap: theme.spacing.lg,
    },
    action: {
      fontSize: 14,
      fontWeight: "700",
      color: theme.colors.accent,
    },
    danger: {
      fontSize: 14,
      fontWeight: "700",
      color: theme.colors.negative,
    },
  });
}

export function SyncIssuesScreen() {
  const t = useT();
  const router = useRouter();
  const styles = useThemedStyles(createStyles);
  const bookId = useBookId();
  const issues = useSyncIssues();
  const outbox = useOutbox();

  return (
    <ScrollView contentContainerStyle={styles.container} testID="sync-issues">
      <Stack.Screen options={{ title: t("Sync issues") }} />
      {/* Desktop's sync panel paragraph, verbatim — one explanation, all clients. */}
      <Text style={styles.intro}>
        {t(
          "These changes were made here while offline, but the server -- which has the final say -- refused them on replay. The local copy has been rebuilt from the server; nothing was merged.",
        )}
      </Text>
      {issues.length === 0 ? <Text style={styles.intro}>{t("Nothing is waiting.")}</Text> : null}
      {issues.map((entry) => {
        // A delete has no facts to edit: the message and the discard are all
        // that is left of it.
        const repairable = entry.op === "create_transaction" || entry.op === "update_transaction";
        return (
          <View style={styles.row} key={entry.seq} testID={`sync-issue-${entry.seq}`}>
            <Text style={styles.summary}>{entry.summary}</Text>
            {/* The server's message, verbatim — never paraphrased. */}
            <Text style={styles.message} testID={`sync-issue-message-${entry.seq}`}>
              {entry.error}
            </Text>
            <View style={styles.actions}>
              {repairable ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() =>
                    router.push({ pathname: "/(book)/[bookId]/sync-issues/[seq]", params: { bookId, seq: String(entry.seq) } })
                  }
                  testID={`sync-issue-repair-${entry.seq}`}
                >
                  <Text style={styles.action}>{t("Edit & resubmit")}</Text>
                </Pressable>
              ) : null}
              <Pressable
                accessibilityRole="button"
                onPress={() => void outbox.dequeue(entry.seq)}
                testID={`sync-issue-discard-${entry.seq}`}
              >
                <Text style={styles.danger}>{t("Discard")}</Text>
              </Pressable>
            </View>
          </View>
        );
      })}
    </ScrollView>
  );
}
