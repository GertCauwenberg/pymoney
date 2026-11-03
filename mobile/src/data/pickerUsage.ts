/**
 * Device-local picker usage (MOBILE.md B: `picker_usage`) — how often and how
 * recently each entity was picked, per kind. UI state, not ledger state: it
 * only reorders candidates inside the engine's tiers and is never synced.
 */
import type { RecentUse } from "@pymoney/core";

import type { KvStore } from "./kv";

/** Cap the tracked set; stale favourites fall off. */
const MAX_TRACKED = 50;

interface Usage {
  usedAt: number;
  useCount: number;
}

export class PickerUsage {
  constructor(private readonly kv: KvStore) {}

  private key(kind: string): string {
    return `pickerUsage:${kind}`;
  }

  private async load(kind: string): Promise<Record<string, Usage>> {
    const raw = await this.kv.get(this.key(kind));
    if (raw === null) return {};
    try {
      return JSON.parse(raw) as Record<string, Usage>;
    } catch {
      return {};
    }
  }

  /** Record one choice. Fire-and-forget from the UI's point of view. */
  async record(kind: string, id: string): Promise<void> {
    const all = await this.load(kind);
    const prev = all[id] ?? { usedAt: 0, useCount: 0 };
    all[id] = { usedAt: Date.now(), useCount: prev.useCount + 1 };
    const kept = Object.entries(all)
      .sort((a, b) => b[1].usedAt - a[1].usedAt)
      .slice(0, MAX_TRACKED);
    await this.kv.set(this.key(kind), JSON.stringify(Object.fromEntries(kept)));
  }

  /** Most used first, then most recent — the engine's tie-break input. */
  async recent(kind: string): Promise<RecentUse[]> {
    const all = await this.load(kind);
    return Object.entries(all)
      .map(([id, usage]) => ({ id, useCount: usage.useCount, usedAt: usage.usedAt }))
      .sort(
        (a, b) => (b.useCount ?? 0) - (a.useCount ?? 0) || (b.usedAt ?? 0) - (a.usedAt ?? 0),
      );
  }
}
