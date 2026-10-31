/**
 * The device's chosen colour scheme (E8.1's manual override), kept in the
 * same kv table as the book prefs and the UI language so a relaunch keeps it.
 * Absent means "follow the system" — only an explicit choice is stored.
 */
import type { ColorScheme } from "@pymoney/tokens";

import type { KvStore } from "./kv";

const THEME_KEY = "theme";

/** The stored choice; absent or corrupt means follow the system. */
export async function loadTheme(kv: KvStore): Promise<ColorScheme | null> {
  const stored = await kv.get(THEME_KEY);
  return stored === "light" || stored === "dark" ? stored : null;
}

/**
 * Remember a scheme choice, or `null` to follow the system again; a failed
 * write still leaves this run's state.
 */
export async function saveTheme(kv: KvStore, theme: ColorScheme | null): Promise<void> {
  try {
    if (theme === null) await kv.delete(THEME_KEY);
    else await kv.set(THEME_KEY, theme);
  } catch {
    // The value holds for this run; a failed write is not worth a crash.
  }
}
