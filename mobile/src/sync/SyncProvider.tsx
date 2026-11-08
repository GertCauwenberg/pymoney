/**
 * Sync triggers and status (E5.1). The engine (`src/offline/sync.ts`) does
 * the pulling; this wires the four triggers — app foreground, connectivity
 * returning, the offline pin changing (wipe + fresh pull), and manual
 * `useSyncNow` — and publishes `useSyncStatus`, the E2.1 seam the
 * `SyncStatusChip` renders. Reads the live pin from `BookPrefs`.
 */
import NetInfo from "@react-native-community/netinfo";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { AppState } from "react-native";

import { useBookPrefsSnapshot } from "../data/BookPrefsProvider";
import type { SyncEngine } from "../offline/sync";

export interface SyncStatus {
  /** What the figures on screen are: live API until E5.2 reads the mirror. */
  state: "online" | "syncing" | "error";
  /** Writes waiting to replay (E5.3). */
  pending: number;
  /** Rejected writes awaiting repair (E5.3). */
  rejected: number;
  /** ISO-8601 of the last successful pull. */
  lastSyncAt: string | null;
}

/** Connectivity as data, so tests need no netinfo. */
export interface Connectivity {
  /** Fires with the current state on subscribe, then on every change. */
  subscribe(listener: (connected: boolean) => void): () => void;
}

export const netinfoConnectivity: Connectivity = {
  subscribe: (listener) =>
    NetInfo.addEventListener((state) => listener(state.isConnected !== false)),
};

/** App foreground as data, so tests need no native AppState events. */
export interface AppActivity {
  subscribe(listener: (active: boolean) => void): () => void;
}

export const rnAppActivity: AppActivity = {
  subscribe: (listener) => {
    const sub = AppState.addEventListener("change", (state) => listener(state === "active"));
    return () => sub.remove();
  },
};

interface SyncContextValue {
  status: SyncStatus;
  syncNow: () => void;
}

const SyncContext = createContext<SyncContextValue | null>(null);

export function SyncProvider({
  engine,
  children,
  connectivity = netinfoConnectivity,
  activity = rnAppActivity,
}: {
  engine: SyncEngine;
  children: ReactNode;
  connectivity?: Connectivity;
  activity?: AppActivity;
}) {
  const engineStatus = useSyncExternalStore(engine.subscribe, engine.getStatus);
  const { offlinePinBookId: pin } = useBookPrefsSnapshot();
  // Read by the triggers; updated only by the pin-change effect below, so a
  // trigger landing between that effect and the next render still pulls the
  // book the mirror holds, never the new one into the old mirror.
  const pinRef = useRef(pin);

  // Foreground (the mount included) pulls the pinned book; a book switch is
  // never a trigger.
  useEffect(() => {
    void engine.syncPinned(pinRef.current);
    return activity.subscribe((active) => {
      if (active) void engine.syncPinned(pinRef.current);
    });
  }, [engine, activity]);

  // Reconnect pulls; the first callback is the current state, which the
  // mount trigger already covered.
  useEffect(() => {
    let first = true;
    return connectivity.subscribe((connected) => {
      if (first) {
        first = false;
        return;
      }
      if (connected) void engine.syncPinned(pinRef.current);
    });
  }, [engine, connectivity]);

  // A pin change starts the mirror over (wipe, then pull the new pin from
  // zero). Deliberately not part of the trigger effect above: a pin change
  // must not first pull the new book against the old mirror.
  const prevPin = useRef(pin);
  useEffect(() => {
    if (prevPin.current !== pin) {
      prevPin.current = pin;
      pinRef.current = pin;
      void engine.resetForPin(pin);
    }
  }, [engine, pin]);

  const syncNow = useCallback(() => {
    void engine.syncPinned(pinRef.current);
  }, [engine]);

  const status = useMemo<SyncStatus>(
    () => ({
      state: engineStatus.phase === "syncing" ? "syncing" : engineStatus.lastError ? "error" : "online",
      pending: 0,
      rejected: 0,
      lastSyncAt: engineStatus.lastSyncAt,
    }),
    [engineStatus],
  );

  const value = useMemo(() => ({ status, syncNow }), [status, syncNow]);
  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

export function useSyncStatus(): SyncStatus {
  return useSyncContext().status;
}

export function useSyncNow(): () => void {
  return useSyncContext().syncNow;
}

function useSyncContext(): SyncContextValue {
  const value = useContext(SyncContext);
  if (!value) throw new Error("sync hooks outside a SyncProvider");
  return value;
}
