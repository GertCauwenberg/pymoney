/**
 * Sync triggers and status (E5.1→E5.3). The engine (`src/offline/sync.ts`)
 * does the draining and pulling; this wires the four triggers — app
 * foreground, connectivity returning, the offline pin changing (wipe + fresh
 * pull), and manual `useSyncNow` — and publishes `useSyncStatus`, the E2.1
 * seam the `SyncStatusChip` renders. The outbox's pending/rejected counts and
 * the Sync Issues rows (`useSyncIssues`) ride the queue's own version: every
 * enqueue, dequeue and rejection re-renders the chrome at once.
 *
 * Writes go through `useWrite()` — the coordinator that sends direct when
 * the server answers and queues when it cannot be reached (E5.3).
 */
import NetInfo from "@react-native-community/netinfo";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { AppState } from "react-native";

import type { CommandDraft, OutboxEntry, ObservableOutbox } from "@pymoney/sync";

import { useBookPrefsSnapshot } from "../data/BookPrefsProvider";
import type { SyncEngine } from "../offline/sync";
import type { WriteCoordinator, WriteOutcome } from "../offline/writes";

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
  /** The rejected writes, oldest first — the Sync Issues rows. */
  issues: OutboxEntry[];
  /** The queue itself: repair and discard settle entries through it. */
  outbox: ObservableOutbox;
  syncNow: () => void;
  write: (bookId: string, draft: CommandDraft, idempotencyKey: string) => Promise<WriteOutcome>;
}

const SyncContext = createContext<SyncContextValue | null>(null);

/** Queue counts and issues, re-read whenever the queue's version bumps. */
function useOutboxState(outbox: ObservableOutbox): { pending: number; rejected: number; issues: OutboxEntry[] } {
  const version = useSyncExternalStore(outbox.subscribe, outbox.getVersion);
  const [state, setState] = useState({ pending: 0, rejected: 0, issues: [] as OutboxEntry[] });
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [counts, entries] = await Promise.all([outbox.counts(), outbox.list()]);
      if (!cancelled) {
        setState({ ...counts, issues: entries.filter((entry) => entry.state === "rejected") });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [outbox, version]);
  return state;
}

export function SyncProvider({
  engine,
  outbox,
  writer,
  children,
  connectivity = netinfoConnectivity,
  activity = rnAppActivity,
}: {
  engine: SyncEngine;
  outbox: ObservableOutbox;
  writer: WriteCoordinator;
  children: ReactNode;
  connectivity?: Connectivity;
  activity?: AppActivity;
}) {
  const engineStatus = useSyncExternalStore(engine.subscribe, engine.getStatus);
  const outboxState = useOutboxState(outbox);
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

  const write = useCallback(
    (bookId: string, draft: CommandDraft, idempotencyKey: string) =>
      writer.write(bookId, draft, idempotencyKey),
    [writer],
  );

  const status = useMemo<SyncStatus>(
    () => ({
      state: engineStatus.phase === "syncing" ? "syncing" : engineStatus.lastError ? "error" : "online",
      pending: outboxState.pending,
      rejected: outboxState.rejected,
      lastSyncAt: engineStatus.lastSyncAt,
    }),
    [engineStatus, outboxState],
  );

  const value = useMemo(
    () => ({ status, issues: outboxState.issues, outbox, syncNow, write }),
    [status, outboxState.issues, outbox, syncNow, write],
  );
  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

export function useSyncStatus(): SyncStatus {
  return useSyncContext().status;
}

/** The rejected writes, oldest first — the Sync Issues rows (E5.3). */
export function useSyncIssues(): OutboxEntry[] {
  return useSyncContext().issues;
}

/** The queue itself (E5.3): repair and discard settle entries through it. */
export function useOutbox(): ObservableOutbox {
  return useSyncContext().outbox;
}

/** The write path: direct when the server answers, the outbox when it cannot (E5.3). */
export function useWrite(): (bookId: string, draft: CommandDraft, idempotencyKey: string) => Promise<WriteOutcome> {
  return useSyncContext().write;
}

export function useSyncNow(): () => void {
  return useSyncContext().syncNow;
}

function useSyncContext(): SyncContextValue {
  const value = useContext(SyncContext);
  if (!value) throw new Error("sync hooks outside a SyncProvider");
  return value;
}
