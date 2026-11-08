/**
 * Stand-in for `@react-native-community/netinfo` (jest maps it here): tests
 * flip connectivity through `mockNetInfo` and see the sync trigger react.
 * Delivers the current state on subscribe, like the real module.
 */
export const mockNetInfo = {
  connected: true,
  listeners: new Set<(connected: boolean) => void>(),
  /** Reset between tests and report a change to the given state. */
  setConnected(connected: boolean): void {
    this.connected = connected;
    for (const listener of this.listeners) listener(connected);
  },
  reset(): void {
    this.listeners.clear();
    this.connected = true;
  },
};

const NetInfo = {
  addEventListener(listener: (state: { isConnected: boolean }) => void): () => void {
    const wrapped = (connected: boolean) => listener({ isConnected: connected });
    mockNetInfo.listeners.add(wrapped);
    queueMicrotask(() => wrapped(mockNetInfo.connected));
    return () => mockNetInfo.listeners.delete(wrapped);
  },
  async fetch(): Promise<{ isConnected: boolean }> {
    return { isConnected: mockNetInfo.connected };
  },
};

export default NetInfo;
