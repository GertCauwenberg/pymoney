/**
 * `SyncProvider` in isolation (E5.1): trigger wiring and status mapping with
 * an injected engine, activity and connectivity — no app tree, no wire. The
 * app-tree view of the same behaviour is syncTriggers.test.tsx.
 */
import { render, screen } from "@testing-library/react-native";
import { act } from "react-test-renderer";
import { Text } from "react-native";

import { MemoryKvStore } from "../../src/data/kv";
import { BookPrefs } from "../../src/data/bookPrefs";
import { BookPrefsProvider } from "../../src/data/BookPrefsProvider";
import type { SyncEngine, SyncEngineStatus } from "../../src/offline/sync";
import {
  SyncProvider,
  useSyncNow,
  useSyncStatus,
  type AppActivity,
  type Connectivity,
} from "../../src/sync/SyncProvider";

function fakeEngine() {
  let status: SyncEngineStatus = { phase: "idle", lastSyncAt: null, lastError: null, pending: 0, rejected: 0 };
  const listeners = new Set<() => void>();
  return {
    syncPinned: jest.fn(async (_pin: string | null) => {}),
    resetForPin: jest.fn(async (_pin: string | null) => {}),
    getStatus: () => status,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit(next: Partial<SyncEngineStatus>) {
      status = { ...status, ...next };
      for (const listener of listeners) listener();
    },
    asEngine(): SyncEngine {
      return this as unknown as SyncEngine;
    },
  };
}

function fakeTriggers() {
  const activityListeners = new Set<(active: boolean) => void>();
  const connectivityListeners = new Set<(connected: boolean) => void>();
  const activity: AppActivity = {
    subscribe: (listener) => {
      activityListeners.add(listener);
      return () => activityListeners.delete(listener);
    },
  };
  const connectivity: Connectivity = {
    subscribe: (listener) => {
      connectivityListeners.add(listener);
      return () => connectivityListeners.delete(listener);
    },
  };
  return {
    activity,
    connectivity,
    foreground: () => {
      for (const l of activityListeners) l(true);
    },
    background: () => {
      for (const l of activityListeners) l(false);
    },
    reconnect: () => {
      for (const l of connectivityListeners) l(true);
    },
    drop: () => {
      for (const l of connectivityListeners) l(false);
    },
  };
}

function Probe() {
  const { state, lastSyncAt } = useSyncStatus();
  const syncNow = useSyncNow();
  return (
    <>
      <Text testID="state">{state}</Text>
      <Text testID="last-sync">{lastSyncAt ?? "never"}</Text>
      <Text testID="manual" onPress={syncNow}>
        sync
      </Text>
    </>
  );
}

async function mount(pin: string | null = null) {
  const prefs = new BookPrefs(new MemoryKvStore());
  await prefs.setOfflinePinBookId(pin);
  const engine = fakeEngine();
  const triggers = fakeTriggers();
  await render(
    <BookPrefsProvider prefs={prefs}>
      <SyncProvider engine={engine.asEngine()} activity={triggers.activity} connectivity={triggers.connectivity}>
        <Probe />
      </SyncProvider>
    </BookPrefsProvider>,
  );
  await act(async () => {});
  return { prefs, engine, triggers };
}

describe("SyncProvider (E5.1)", () => {
  it("mount pulls the pinned book once", async () => {
    const { engine } = await mount("b1");
    expect(engine.syncPinned).toHaveBeenCalledTimes(1);
    expect(engine.syncPinned).toHaveBeenCalledWith("b1");
    expect(engine.resetForPin).not.toHaveBeenCalled();
  });

  it("foreground pulls; background does not", async () => {
    const { engine, triggers } = await mount("b1");
    expect(engine.syncPinned).toHaveBeenCalledTimes(1);

    triggers.background();
    expect(engine.syncPinned).toHaveBeenCalledTimes(1);

    triggers.foreground();
    expect(engine.syncPinned).toHaveBeenCalledTimes(2);
    expect(engine.syncPinned).toHaveBeenLastCalledWith("b1");
  });

  it("reconnect pulls; a drop does not, and the first state report is not a trigger", async () => {
    const { engine, triggers } = await mount("b1");
    expect(engine.syncPinned).toHaveBeenCalledTimes(1);

    triggers.drop();
    expect(engine.syncPinned).toHaveBeenCalledTimes(1);

    triggers.reconnect();
    expect(engine.syncPinned).toHaveBeenCalledTimes(2);
  });

  it("a pin change resets the mirror instead of pulling first", async () => {
    const { prefs, engine, triggers } = await mount("b1");
    expect(engine.syncPinned).toHaveBeenCalledTimes(1);

    triggers.foreground();
    engine.syncPinned.mockClear();

    await act(async () => {
      await prefs.setOfflinePinBookId("b2");
    });
    expect(engine.resetForPin).toHaveBeenCalledTimes(1);
    expect(engine.resetForPin).toHaveBeenCalledWith("b2");
    expect(engine.syncPinned).not.toHaveBeenCalled();
  });

  it("unpinning resets to an empty mirror without a pull", async () => {
    const { prefs, engine } = await mount("b1");
    engine.syncPinned.mockClear();
    await act(async () => {
      await prefs.setOfflinePinBookId(null);
    });
    expect(engine.resetForPin).toHaveBeenCalledWith(null);
    expect(engine.syncPinned).not.toHaveBeenCalled();
  });

  it("manual syncNow pulls the current pin", async () => {
    const { engine } = await mount("b1");
    engine.syncPinned.mockClear();
    await act(async () => {
      screen.getByTestId("manual").props.onPress();
    });
    expect(engine.syncPinned).toHaveBeenCalledWith("b1");
  });

  it("maps engine phases to the chip's state words", async () => {
    const { engine } = await mount("b1");
    expect(screen.getByTestId("state").props.children).toBe("online");

    act(() => engine.emit({ phase: "syncing" }));
    expect(screen.getByTestId("state").props.children).toBe("syncing");

    act(() => engine.emit({ phase: "idle", lastError: "session expired" }));
    expect(screen.getByTestId("state").props.children).toBe("error");

    act(() => engine.emit({ phase: "idle", lastError: null, lastSyncAt: "2026-03-01T12:00:00.000Z" }));
    expect(screen.getByTestId("state").props.children).toBe("online");
    expect(screen.getByTestId("last-sync").props.children).toBe("2026-03-01T12:00:00.000Z");
  });
});
