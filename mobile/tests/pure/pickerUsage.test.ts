/**
 * The device-local picker usage (E3.0): UI state that reorders candidates
 * inside the engine's tiers and is never synced.
 */
import { MemoryKvStore } from "../../src/data/kv";
import { PickerUsage } from "../../src/data/pickerUsage";

function seed(kv: MemoryKvStore, kind: string, entries: Record<string, { usedAt: number; useCount: number }>): void {
  void kv.set(`pickerUsage:${kind}`, JSON.stringify(entries));
}

describe("PickerUsage", () => {
  it("records a use and lists most used first, then most recent", async () => {
    const kv = new MemoryKvStore();
    const usage = new PickerUsage(kv);
    await usage.record("payee", "a");
    await usage.record("payee", "b");
    await usage.record("payee", "b");
    const recent = await usage.recent("payee");
    expect(recent.map((r) => r.id)).toEqual(["b", "a"]);
    expect(recent[0]?.useCount).toBe(2);
    expect(recent[1]?.useCount).toBe(1);
    expect(recent[0]?.usedAt).toBeGreaterThan(0);
  });

  it("breaks a use-count tie by recency", async () => {
    const kv = new MemoryKvStore();
    const usage = new PickerUsage(kv);
    seed(kv, "payee", {
      old: { usedAt: 1000, useCount: 3 },
      fresh: { usedAt: 2000, useCount: 3 },
    });
    expect((await usage.recent("payee")).map((r) => r.id)).toEqual(["fresh", "old"]);
  });

  it("keeps the kinds apart", async () => {
    const kv = new MemoryKvStore();
    const usage = new PickerUsage(kv);
    await usage.record("payee", "x");
    await usage.record("tag", "y");
    expect((await usage.recent("payee")).map((r) => r.id)).toEqual(["x"]);
    expect((await usage.recent("tag")).map((r) => r.id)).toEqual(["y"]);
  });

  it("tolerates a corrupt blob and starts over", async () => {
    const kv = new MemoryKvStore();
    const usage = new PickerUsage(kv);
    await kv.set("pickerUsage:payee", "{not json");
    expect(await usage.recent("payee")).toEqual([]);
    await usage.record("payee", "a");
    expect((await usage.recent("payee")).map((r) => r.id)).toEqual(["a"]);
  });

  it("caps the tracked set at the 50 most recent", async () => {
    const kv = new MemoryKvStore();
    const usage = new PickerUsage(kv);
    const entries: Record<string, { usedAt: number; useCount: number }> = {};
    for (let i = 1; i <= 55; i += 1) entries[`id-${i}`] = { usedAt: i, useCount: 1 };
    seed(kv, "payee", entries);
    await usage.record("payee", "newest");
    const recent = await usage.recent("payee");
    expect(recent).toHaveLength(50);
    const ids = recent.map((r) => r.id);
    expect(ids).toContain("newest");
    expect(ids).not.toContain("id-1");
    expect(ids).toContain("id-55");
  });
});
