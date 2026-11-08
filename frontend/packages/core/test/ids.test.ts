/**
 * `ids.ts`'s contract: a version-7 UUID whose random bits come from the host's
 * `crypto.getRandomValues`, and a loud, actionable failure when the host has
 * none. React Native ships no Web Crypto — silently minting weaker ids there
 * is exactly what this module must not do, so the error has to name the fix.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { uuidv7 } from "../src/ids";

/** RFC 9562 §5.7: version nibble 7, variant 10, lowercase hex. */
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("uuidv7", () => {
  it("is a version-7 UUID with the RFC variant", () => {
    expect(uuidv7()).toMatch(UUID_V7);
    expect(uuidv7()).toMatch(UUID_V7);
  });

  it("carries the current millisecond timestamp in its first 48 bits", () => {
    const before = Date.now();
    const id = uuidv7();
    const after = Date.now();
    // The first 12 hex digits, dashes removed, are the 48-bit timestamp.
    const millis = Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16);
    expect(millis).toBeGreaterThanOrEqual(before);
    expect(millis).toBeLessThanOrEqual(after);
  });

  it("never repeats", () => {
    const ids = new Set(Array.from({ length: 1_000 }, () => uuidv7()));
    expect(ids.size).toBe(1_000);
  });

  it("refuses to mint an id when the host has no CSPRNG, and names the fix", () => {
    vi.stubGlobal("crypto", undefined);
    expect(() => uuidv7()).toThrow(/react-native-get-random-values/);
  });
});
