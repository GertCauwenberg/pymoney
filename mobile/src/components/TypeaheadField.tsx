/**
 * The one typeahead for account / payee / tag (E3.0): the headless picker
 * engine from `@pymoney/core/picker` driving the `@pymoney/ui` EntityPicker,
 * wired to the real data sources — `GET /payees?search=` / `GET /tags?search=`,
 * accounts fetched whole and filtered client-side by name and path, recents
 * from the device-local picker usage, and create-on-the-fly for payees and
 * tags that resolves to the server's entity before it is selected.
 *
 * Contract: `docs/entity-picker.md`.
 */
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import {
  buildPickerOptions,
  initialPickerState,
  pickerReducer,
  PICKER_DEBOUNCE_MS,
  postableAccounts,
  uuidv7,
  type AccountClass,
  type RecentUse,
  type Translate,
} from "@pymoney/core";
import {
  useAccounts,
  useCreatePayee,
  useCreateTag,
  usePayees,
  useTags,
  useT,
} from "@pymoney/core/hooks";
import { EntityPicker } from "@pymoney/ui";

import { usePickerUsage } from "../data/PickerUsageProvider";
import { useTheme, useThemedStyles, type Theme } from "../theme";

export type TypeaheadKind = "payee" | "tag" | "account";

export interface TypeaheadValue {
  id: string;
  label: string;
}

export interface TypeaheadFieldProps {
  kind: TypeaheadKind;
  bookId: string;
  /** The field label above the trigger. */
  label: string;
  /** Tag-style: keep the sheet open and stack chips. */
  multi?: boolean;
  selected: readonly TypeaheadValue[];
  onChange: (next: readonly TypeaheadValue[]) => void;
  /** Accounts: hide placeholder and closed accounts (leg pickers). */
  postableOnly?: boolean;
  /** Accounts: restrict to one class (ASSET, EXPENSE, …). */
  accountClass?: AccountClass;
  /** Filter fields: an × on the trigger to empty the selection. */
  clearable?: boolean;
  /** Offer "New payee/tag" (write!). Off on read-only screens. */
  creatable?: boolean;
}

/** What the engine ranks and the sheet lists. */
interface Candidate {
  id: string;
  label: string;
  keys: string[];
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function titleFor(kind: TypeaheadKind, t: Translate): string {
  if (kind === "payee") return t("Choose a payee");
  if (kind === "tag") return t("Choose a tag");
  return t("Choose an account");
}

function createLabelFor(kind: TypeaheadKind, t: Translate): (name: string) => string {
  return (name: string) =>
    kind === "tag" ? t("New tag \"{name}\"", { name }) : t("New payee \"{name}\"", { name });
}

export function TypeaheadField({
  kind,
  bookId,
  label,
  multi = false,
  selected,
  onChange,
  postableOnly = false,
  accountClass,
  clearable = false,
  creatable = true,
}: TypeaheadFieldProps) {
  const t = useT();
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const usage = usePickerUsage();
  const [state, dispatch] = useReducer(
    pickerReducer<Candidate>,
    initialPickerState<Candidate>({ multi }),
  );

  // -- debounce + data sources ---------------------------------------------

  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(state.query), PICKER_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [state.query]);

  const search = debounced.trim();
  const open = state.open;
  const payees = usePayees(bookId, search === "" ? {} : { search }, open && kind === "payee");
  const tags = useTags(bookId, search === "" ? {} : { search }, open && kind === "tag");
  const accounts = useAccounts(bookId, {}, open && kind === "account");

  const candidates = useMemo<Candidate[]>(() => {
    if (kind === "account") {
      const all = accounts.data ?? [];
      const usable = postableOnly ? postableAccounts(all) : all;
      return usable
        .filter((a) => accountClass === undefined || a.account_class === accountClass)
        .map((a) => ({ id: a.id, label: a.path, keys: [a.name, a.path] }));
    }
    const list = kind === "payee" ? (payees.data ?? []) : (tags.data ?? []);
    return list.map((entity) => ({ id: entity.id, label: entity.name, keys: [entity.name] }));
  }, [kind, accounts.data, payees.data, tags.data, postableOnly, accountClass]);

  // -- recents -------------------------------------------------------------

  const [recents, setRecents] = useState<RecentUse[]>([]);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void usage.recent(kind).then((recent) => {
      if (!cancelled) setRecents(recent);
    });
    return () => {
      cancelled = true;
    };
  }, [open, kind, usage]);

  const options = useMemo(
    () =>
      buildPickerOptions(state.query, candidates, (candidate) => candidate.keys, {
        recents,
        allowCreate: creatable && kind !== "account",
      }),
    [state.query, candidates, recents, kind, creatable],
  );

  // -- selection mirrors the form's value ---------------------------------
  //
  // Controlled, without echo: `lastEmitted` is the one selection both sides
  // have agreed on. The form's value is accepted when it differs from it, and
  // the reducer's selection is emitted to the form when it differs from it —
  // so a mirror dispatch never feeds back as a change, and mounting with a
  // selection does not clear the form.

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const lastEmitted = useRef<readonly Candidate[]>([]);

  useEffect(() => {
    const same =
      state.selected.length === lastEmitted.current.length &&
      state.selected.every((c, i) => c.id === lastEmitted.current[i]?.id && c.label === lastEmitted.current[i]?.label);
    if (same) return;
    lastEmitted.current = state.selected;
    onChangeRef.current(state.selected.map((c) => ({ id: c.id, label: c.label })));
  }, [state.selected]);

  useEffect(() => {
    const incoming: Candidate[] = selected.map((v) => ({ id: v.id, label: v.label, keys: [v.label] }));
    const same =
      incoming.length === lastEmitted.current.length &&
      incoming.every((c, i) => c.id === lastEmitted.current[i]?.id && c.label === lastEmitted.current[i]?.label);
    if (same) return;
    lastEmitted.current = incoming;
    dispatch({ type: "setSelected", selected: incoming });
  }, [selected]);

  // -- create-on-the-fly ---------------------------------------------------

  const createPayee = useCreatePayee(bookId);
  const createTag = useCreateTag(bookId);
  const createRef = useRef({ createPayee, createTag, kind });
  createRef.current = { createPayee, createTag, kind };

  useEffect(() => {
    const name = state.pendingCreate;
    if (name === null) return;
    let cancelled = false;
    void (async () => {
      try {
        const { createPayee: payeeMutation, createTag: tagMutation, kind: k } = createRef.current;
        const created =
          k === "tag"
            ? await tagMutation.mutateAsync({
                id: uuidv7(),
                name,
                notes: "",
                colour: null,
                closed: false,
              })
            : await payeeMutation.mutateAsync({
                id: uuidv7(),
                name,
                notes: "",
                address: "",
                match_keys: [],
                default_account_id: null,
              });
        if (cancelled) return;
        dispatch({
          type: "resolveCreated",
          item: { id: created.id, label: created.name, keys: [created.name] },
        });
        void usage.record(k, created.id);
      } catch (error) {
        if (!cancelled) dispatch({ type: "failCreate", message: errorText(error) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [state.pendingCreate, usage]);

  // -- trigger -------------------------------------------------------------

  const display = state.selected.map((c) => c.label).join(", ");
  return (
    <View>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.trigger}>
        <Pressable
          testID={`typeahead-${kind}`}
          onPress={() => dispatch({ type: "open" })}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityValue={{ text: display }}
          style={({ pressed }) => [styles.triggerPress, pressed && styles.triggerPressed]}
        >
          <Text style={display === "" ? styles.placeholder : styles.value} numberOfLines={1}>
            {display === "" ? titleFor(kind, t) : display}
          </Text>
        </Pressable>
        {clearable && state.selected.length > 0 ? (
          <Pressable
            testID={`typeahead-${kind}-clear`}
            onPress={() => dispatch({ type: "setSelected", selected: [] })}
            accessibilityRole="button"
            accessibilityLabel={t("Remove {name}", { name: display })}
            hitSlop={8}
            style={({ pressed }) => [styles.clear, pressed && styles.triggerPressed]}
          >
            <Text style={styles.clearGlyph}>×</Text>
          </Pressable>
        ) : null}
      </View>
      <EntityPicker<Candidate>
        open={state.open}
        theme={theme}
        title={titleFor(kind, t)}
        createLabel={createLabelFor(kind, t)}
        options={options}
        highlight={state.highlight}
        query={state.query}
        onQueryChange={(query) => dispatch({ type: "setQuery", query })}
        onHighlight={(index) => dispatch({ type: "highlight", index })}
        onSelect={(option) => dispatch({ type: "select", option })}
        onClose={() => dispatch({ type: "close" })}
        onKey={(key) => dispatch({ type: "key", key, options })}
        labelFor={(candidate) => candidate.label}
        selected={state.selected}
        onRemove={(id) => dispatch({ type: "remove", id })}
        busy={state.busy}
        error={state.error}
      />
    </View>
  );
}

function createStyles(theme: Theme) {
  return StyleSheet.create({
    label: {
      fontSize: 13,
      fontWeight: "600",
      color: theme.colors.muted,
      marginBottom: 4,
    },
    trigger: {
      minHeight: 44,
      flexDirection: "row",
      alignItems: "center",
      paddingHorizontal: 12,
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.radius.md,
      backgroundColor: theme.colors.surface,
    },
    triggerPress: {
      flex: 1,
      justifyContent: "center",
      paddingVertical: 10,
    },
    triggerPressed: { opacity: 0.6 },
    clear: {
      paddingLeft: 8,
      paddingVertical: 10,
    },
    clearGlyph: {
      fontSize: 18,
      color: theme.colors.muted,
    },
    value: { fontSize: 16, color: theme.colors.text },
    placeholder: { fontSize: 16, color: theme.colors.muted },
  });
}
