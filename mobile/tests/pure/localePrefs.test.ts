/**
 * The device's UI language over `MemoryKvStore`: a choice survives a restart,
 * and a corrupt stored value boots to the default instead of crashing.
 */
import { describe, expect, it } from "vitest";

import { MemoryKvStore } from "../../src/data/kv";
import { loadLocale, saveLocale } from "../../src/data/localePrefs";

describe("locale prefs", () => {
  it("remembers the chosen language across a restart", async () => {
    const kv = new MemoryKvStore();
    await saveLocale(kv, "nl");
    expect(await loadLocale(kv)).toBe("nl");

    await saveLocale(kv, "en");
    expect(await loadLocale(kv)).toBe("en");
  });

  it("boots to the default with nothing stored", async () => {
    expect(await loadLocale(new MemoryKvStore())).toBe("en");
  });

  it("falls back to the default when the stored value is corrupt", async () => {
    const kv = new MemoryKvStore();
    await kv.set("locale", "klingon");
    expect(await loadLocale(kv)).toBe("en");
  });
});
