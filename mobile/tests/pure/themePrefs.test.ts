/**
 * The device's chosen colour scheme over `MemoryKvStore`: a choice survives a
 * restart, an absent or corrupt value follows the system, and clearing the
 * choice goes back to the system.
 */
import { describe, expect, it } from "vitest";

import { MemoryKvStore } from "../../src/data/kv";
import { loadTheme, saveTheme } from "../../src/data/themePrefs";

describe("theme prefs", () => {
  it("remembers the chosen scheme across a restart", async () => {
    const kv = new MemoryKvStore();
    await saveTheme(kv, "dark");
    expect(await loadTheme(kv)).toBe("dark");

    await saveTheme(kv, "light");
    expect(await loadTheme(kv)).toBe("light");
  });

  it("boots to follow the system with nothing stored", async () => {
    expect(await loadTheme(new MemoryKvStore())).toBeNull();
  });

  it("falls back to the system when the stored value is corrupt", async () => {
    const kv = new MemoryKvStore();
    await kv.set("theme", "neon");
    expect(await loadTheme(kv)).toBeNull();
  });

  it("clearing the choice goes back to the system", async () => {
    const kv = new MemoryKvStore();
    await saveTheme(kv, "dark");
    await saveTheme(kv, null);
    expect(await loadTheme(kv)).toBeNull();
    expect(await kv.get("theme")).toBeNull();
  });
});
