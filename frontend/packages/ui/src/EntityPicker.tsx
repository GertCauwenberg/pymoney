/**
 * The EntityPicker sheet (M15): a modal listbox over the ranking engine from
 * `@pymoney/core/picker`. Presentation only — the caller owns the reducer,
 * the data sources and the create flow (mobile: `TypeaheadField`).
 *
 * Behaviour contract: `docs/entity-picker.md`. Colours come from the
 * `@pymoney/tokens` theme the app passes in.
 */
import { useEffect, useMemo, useRef } from "react";
import {
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ListRenderItemInfo,
  type TextInputKeyPressEvent,
} from "react-native";

import type { PickerOption } from "@pymoney/core";
import { useT } from "@pymoney/core/hooks";
import type { Theme } from "@pymoney/tokens";

export interface EntityPickerProps<T extends { id: string }> {
  open: boolean;
  theme: Theme;
  /** Kind-specific strings, already translated by the caller. */
  title: string;
  createLabel: (name: string) => string;
  /** Rows, ranked by the engine; the create row is last. */
  options: readonly PickerOption<T>[];
  highlight: number;
  query: string;
  onQueryChange: (query: string) => void;
  onHighlight: (index: number) => void;
  onSelect: (option: PickerOption<T>) => void;
  onClose: () => void;
  /** Raw key presses, fed to `pickerReducer`'s `key` action by the caller. */
  onKey: (key: string) => void;
  labelFor: (item: T) => string;
  detailFor?: ((item: T) => string | null) | undefined;
  /** Multi-select: removable chips above the search field. */
  selected?: readonly T[] | undefined;
  onRemove?: ((id: string) => void) | undefined;
  busy?: boolean | undefined;
  /** The server's message from a failed create; shown verbatim. */
  error?: string | null | undefined;
}

export function EntityPicker<T extends { id: string }>({
  open,
  theme,
  title,
  createLabel,
  options,
  highlight,
  query,
  onQueryChange,
  onHighlight,
  onSelect,
  onClose,
  onKey,
  labelFor,
  detailFor,
  selected,
  onRemove,
  busy = false,
  error = null,
}: EntityPickerProps<T>) {
  const t = useT();
  const listRef = useRef<FlatList<PickerOption<T>>>(null);
  const styles = useMemo(() => createStyles(theme), [theme]);

  // Keyboard navigation must keep the highlighted row visible.
  useEffect(() => {
    if (highlight < 0 || highlight >= options.length) return;
    listRef.current?.scrollToIndex({ index: highlight, animated: true, viewPosition: 0.5 });
  }, [highlight, options.length]);

  const chips = (selected ?? []).filter(() => onRemove !== undefined);

  const renderRow = ({ item: option, index }: ListRenderItemInfo<PickerOption<T>>) => {
    const active = index === highlight;
    const isCreate = option.kind === "create";
    const label = isCreate ? createLabel(option.name) : labelFor(option.item);
    return (
      <Pressable
        testID={isCreate ? "picker-option-create" : `picker-option-${option.item.id}`}
        onPress={() => {
          onHighlight(index);
          onSelect(option);
        }}
        disabled={busy}
        accessibilityRole="button"
        accessibilityState={{ selected: active, disabled: busy }}
        accessibilityLabel={label}
        style={({ pressed }) => [styles.row, active && styles.rowActive, pressed && styles.rowPressed]}
      >
        {isCreate ? (
          <Text style={styles.createLabel}>{label}</Text>
        ) : (
          <>
            <Text style={styles.label} numberOfLines={1}>
              {label}
            </Text>
            {detailFor ? (
              <Text style={styles.detail} numberOfLines={1}>
                {detailFor(option.item) ?? ""}
              </Text>
            ) : null}
          </>
        )}
      </Pressable>
    );
  };

  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.scrim} />
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel={t("Close")}
        />
        <View style={styles.sheet} accessibilityViewIsModal>
          <View style={styles.header}>
            <Text style={styles.title} accessibilityRole="header">
              {title}
            </Text>
            <Pressable
              onPress={onClose}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel={t("Close")}
              hitSlop={8}
              style={styles.close}
            >
              <Text style={styles.closeGlyph}>×</Text>
            </Pressable>
          </View>

          {chips.length > 0 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chips}>
              {chips.map((item) => {
                const name = labelFor(item);
                return (
                  <Pressable
                    key={item.id}
                    onPress={() => onRemove?.(item.id)}
                    disabled={busy}
                    accessibilityRole="button"
                    accessibilityLabel={t("Remove {name}", { name })}
                    style={({ pressed }) => [styles.chip, pressed && styles.rowPressed]}
                  >
                    <Text style={styles.chipLabel} numberOfLines={1}>
                      {name}
                    </Text>
                    <Text style={styles.chipGlyph}>×</Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          ) : null}

          <TextInput
            value={query}
            onChangeText={onQueryChange}
            onKeyPress={(e: TextInputKeyPressEvent) => onKey(e.nativeEvent.key)}
            onSubmitEditing={() => onKey("Enter")}
            editable={!busy}
            autoFocus
            style={styles.search}
            placeholder={t("Search")}
            accessibilityRole="combobox"
            accessibilityLabel={t("Search")}
            accessibilityState={{ expanded: true, disabled: busy }}
            testID="picker-search"
          />

          {error !== null && error !== "" ? (
            <Text style={styles.error} accessibilityRole="alert">
              {error}
            </Text>
          ) : null}

          {/* RN's role set has no "listbox" (ARIA-only) — Android rejects it at
              view creation. "list" is the supported container role; the rows
              stay individually reachable buttons. */}
          <View accessibilityRole="list" testID="picker-listbox" style={styles.list}>
            <FlatList
              ref={listRef}
              data={options as PickerOption<T>[]}
              keyExtractor={(option) => (option.kind === "create" ? `create:${option.name}` : `item:${option.item.id}`)}
              renderItem={renderRow}
              keyboardShouldPersistTaps="handled"
              onScrollToIndexFailed={(info) => {
                listRef.current?.scrollToOffset({
                  offset: info.averageItemLength * info.index,
                  animated: true,
                });
              }}
              ListEmptyComponent={
                <Text style={styles.empty} accessibilityRole="text">
                  {t("No matches")}
                </Text>
              }
            />
          </View>

          <Text style={styles.live} accessibilityLiveRegion="polite">
            {t("{n} results", { n: options.length })}
          </Text>
        </View>
      </View>
    </Modal>
  );
}

function createStyles(theme: Theme) {
  const { colors, radius, spacing } = theme;
  return StyleSheet.create({
    backdrop: { flex: 1, justifyContent: "flex-end" },
    scrim: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: colors.ink, opacity: 0.4 },
    sheet: {
      maxHeight: "85%",
      minHeight: 320,
      backgroundColor: colors.surface,
      borderTopLeftRadius: radius.lg,
      borderTopRightRadius: radius.lg,
      paddingBottom: spacing.xl,
    },
    header: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.lg,
      paddingBottom: spacing.sm,
    },
    title: { fontSize: 18, fontWeight: "600", color: colors.text, flex: 1 },
    close: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
    closeGlyph: { fontSize: 24, color: colors.muted },
    chips: { flexGrow: 0, paddingHorizontal: spacing.md, paddingBottom: spacing.xs },
    chip: {
      flexDirection: "row",
      alignItems: "center",
      minHeight: 44,
      paddingHorizontal: spacing.md,
      marginHorizontal: spacing.xs,
      borderRadius: radius.full,
      backgroundColor: colors.accentSoft,
    },
    chipLabel: { fontSize: 15, color: colors.text, maxWidth: 180 },
    chipGlyph: { fontSize: 18, color: colors.muted, marginLeft: 6 },
    search: {
      minHeight: 44,
      marginHorizontal: spacing.lg,
      marginVertical: spacing.sm,
      paddingHorizontal: spacing.md,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radius.md,
      fontSize: 16,
      color: colors.text,
      backgroundColor: colors.surface,
    },
    list: { flexShrink: 1 },
    row: {
      minHeight: 44,
      justifyContent: "center",
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    rowActive: { backgroundColor: colors.rowTint },
    rowPressed: { opacity: 0.6 },
    label: { fontSize: 16, color: colors.text },
    detail: { fontSize: 13, color: colors.muted, marginTop: 2 },
    createLabel: { fontSize: 16, color: colors.accent, fontWeight: "600" },
    empty: { padding: spacing.lg, fontSize: 15, color: colors.muted, textAlign: "center" },
    error: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xs, fontSize: 14, color: colors.errorText },
    live: { padding: spacing.lg, fontSize: 13, color: colors.muted },
  });
}
