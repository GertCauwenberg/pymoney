/**
 * Root layout: the one place that owns the API client, the secure auth store,
 * the `onUnauthorized` hook point and the device prefs (the book
 * selection, the UI language and the colour scheme). The auth gate is
 * structural: `Stack.Protected` on the session, so a dead token routes to
 * `(auth)/login` and re-login resumes — never a `useSegments` redirect.
 * Colours come from `@pymoney/tokens` via `src/theme`.
 */
// Must be the first import: `@pymoney/core`'s `uuidv7` draws its random bits
// from `crypto.getRandomValues`, a Web API Hermes does not ship. This
// polyfills it from the platform CSPRNG (SecRandomCopyBytes / SecureRandom).
import "react-native-get-random-values";

import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { ApiProvider, I18nProvider, createQueryClient, keys, useT } from "@pymoney/core/hooks";
import type { Locale } from "@pymoney/core";

import { createApiClient } from "../src/api/client";
import { SecureAuthStore } from "../src/api/secureAuthStore";
import {
  UnauthorizedProvider,
  type UnauthorizedEvent,
} from "../src/api/unauthorized";
import { useAuthFlag } from "../src/auth/useAuthFlag";
import { BookPrefs } from "../src/data/bookPrefs";
import { BookPrefsProvider } from "../src/data/BookPrefsProvider";
import type { KvStore } from "../src/data/kv";
import { loadLocale, saveLocale } from "../src/data/localePrefs";
import { PickerUsage } from "../src/data/pickerUsage";
import { PickerUsageProvider } from "../src/data/PickerUsageProvider";
import { SqliteKvStore } from "../src/data/sqliteKv";
import { loadTheme, saveTheme } from "../src/data/themePrefs";
import { SqliteReplicaStore, type SqliteDb } from "../src/offline/db";
import { openDeviceDb } from "../src/offline/openDevice";
import { applyQueuedEntry } from "../src/offline/optimistic";
import { SqliteOutboxStore } from "../src/offline/outbox";
import { SyncEngine } from "../src/offline/sync";
import { apiSendCommand, WriteCoordinator } from "../src/offline/writes";
import { SyncProvider } from "../src/sync/SyncProvider";
import {
  SchemeProvider,
  useColorSchemeName,
  useTheme,
  useThemedStyles,
  type ColorScheme,
  type Theme,
} from "../src/theme";

function createRootStyles(theme: Theme) {
  return StyleSheet.create({
    splash: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: theme.colors.surface,
    },
  });
}

function Splash() {
  const theme = useTheme();
  const styles = useThemedStyles(createRootStyles);
  return (
    <View style={styles.splash}>
      <ActivityIndicator size="large" color={theme.colors.accent} />
    </View>
  );
}

function ThemedStatusBar() {
  const scheme = useColorSchemeName();
  return <StatusBar style={scheme === "dark" ? "light" : "dark"} />;
}

function AppStack() {
  const t = useT();
  const theme = useTheme();
  const styles = useThemedStyles(createRootStyles);
  const authed = useAuthFlag();
  if (authed === null) return <Splash />;
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: theme.colors.accent },
        headerTintColor: theme.colors.accentText,
        contentStyle: { backgroundColor: styles.splash.backgroundColor },
      }}
    >
      <Stack.Protected guard={authed}>
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="books" options={{ title: t("Your books") }} />
        <Stack.Screen name="(book)/[bookId]" options={{ headerShown: false }} />
      </Stack.Protected>
      <Stack.Protected guard={!authed}>
        <Stack.Screen name="(auth)/login" options={{ headerShown: false }} />
        <Stack.Screen name="(auth)/forgot" options={{ headerShown: false }} />
      </Stack.Protected>
    </Stack>
  );
}

export default function RootLayout() {
  const [locale, setLocale] = useState<Locale>("en");
  const [override, setOverride] = useState<ColorScheme | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [kv, setKv] = useState<KvStore | null>(null);
  const [prefs, setPrefs] = useState<BookPrefs | null>(null);
  const [usage, setUsage] = useState<PickerUsage | null>(null);
  const [replica, setReplica] = useState<SqliteReplicaStore | null>(null);
  const [outbox, setOutbox] = useState<SqliteOutboxStore | null>(null);
  const [deviceDb, setDeviceDb] = useState<SqliteDb | null>(null);
  const [event, setEvent] = useState<UnauthorizedEvent | null>(null);

  const auth = useMemo(() => new SecureAuthStore(), []);
  const queryClient = useMemo(() => createQueryClient(), []);

  const onUnauthorized = useCallback(() => {
    // M7: forget the token and prompt re-login; the outbox (E5) is preserved
    // by not touching anything but auth state and the query cache. Only a
    // dead *session* raises the banner — a failed login attempt is answered
    // by the form's own error, and clearing an empty store is a no-op.
    const hadSession = auth.get().bearer !== undefined;
    auth.clear();
    queryClient.setQueryData(keys.session, null);
    // Every book-scoped query hangs off this prefix; it belongs to the user
    // who just left and must not surface under a re-login on a shared device.
    // (The outbox is not query-cache state and stays untouched.)
    queryClient.removeQueries({ queryKey: ["books"] });
    if (hadSession) setEvent({ at: Date.now() });
  }, [auth, queryClient]);

  const client = useMemo(() => createApiClient({ auth, onUnauthorized }), [auth, onUnauthorized]);

  // E5.1/E5.3: the sync engine drains the outbox and pulls the pinned book's
  // mirror over the changelog.
  const engine = useMemo(
    () =>
      replica && outbox && deviceDb
        ? new SyncEngine({
            store: replica,
            outbox,
            send: apiSendCommand((method, path, body, key) => client.request(method, path, body, key)),
            applyQueued: (entry) => applyQueuedEntry(deviceDb, entry),
            fetchPage: (bookId, since) => client.changes(bookId, { since, limit_rows: 2000 }),
          })
        : null,
    [replica, outbox, deviceDb, client],
  );

  // E5.3: the write path — direct when the server answers, the outbox when
  // it cannot be reached. Only the pinned book queues offline.
  const writer = useMemo(
    () =>
      outbox && deviceDb && prefs && engine
        ? new WriteCoordinator({
            outbox,
            applyQueued: (entry) => applyQueuedEntry(deviceDb, entry),
            call: (draft, key) => client.request(draft.method, draft.path, draft.body ?? undefined, key),
            pinnedBookId: () => prefs.getSnapshot().offlinePinBookId,
            // Post-write trigger: drain what just queued.
            onQueued: () => void engine.syncPinned(prefs.getSnapshot().offlinePinBookId),
            // What the direct mutations did on success: keep the book fresh.
            onSettled: (bookId) => {
              void queryClient.invalidateQueries({ queryKey: ["books", bookId] });
              void queryClient.invalidateQueries({ queryKey: keys.books });
            },
          })
        : null,
    [outbox, deviceDb, prefs, engine, client, queryClient],
  );

  useEffect(() => {
    let cancelled = false;
    void auth.ready().then(() => {
      if (!cancelled) setAuthReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [auth]);

  // E1.2/E5.1: one device database holds the book prefs, the UI language,
  // the colour scheme and the offline mirror. Hydrated before the first
  // screen so the initial-book redirect never races the read and the sync
  // engine has its store.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const db = await openDeviceDb();
      const store = await SqliteKvStore.from(db);
      const opened = new BookPrefs(store);
      await opened.hydrate();
      const storedLocale = await loadLocale(store);
      const storedTheme = await loadTheme(store);
      if (!cancelled) {
        setKv(store);
        setPrefs(opened);
        setUsage(new PickerUsage(store));
        setReplica(new SqliteReplicaStore(db));
        setOutbox(new SqliteOutboxStore(db));
        setDeviceDb(db);
        setLocale(storedLocale);
        setOverride(storedTheme);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const changeLocale = useCallback(
    (next: Locale) => {
      setLocale(next);
      if (kv) void saveLocale(kv, next);
    },
    [kv],
  );

  const changeOverride = useCallback(
    (next: ColorScheme | null) => {
      setOverride(next);
      if (kv) void saveTheme(kv, next);
    },
    [kv],
  );

  const consume = useCallback(() => setEvent(null), []);
  const unauthorized = useMemo(() => ({ event, consume }), [event, consume]);

  return (
    <SchemeProvider override={override} onChange={changeOverride}>
      {!authReady || !prefs || !usage || !engine || !writer || !outbox ? (
        <Splash />
      ) : (
        <UnauthorizedProvider value={unauthorized}>
          <ApiProvider client={client} queryClient={queryClient}>
            <BookPrefsProvider prefs={prefs}>
              <SyncProvider engine={engine} outbox={outbox} writer={writer}>
                <PickerUsageProvider usage={usage}>
                  <I18nProvider locale={locale} onChange={changeLocale}>
                    <ThemedStatusBar />
                    <AppStack />
                  </I18nProvider>
                </PickerUsageProvider>
              </SyncProvider>
            </BookPrefsProvider>
          </ApiProvider>
        </UnauthorizedProvider>
      )}
    </SchemeProvider>
  );
}
