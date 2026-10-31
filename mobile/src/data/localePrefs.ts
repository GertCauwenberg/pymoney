/**
 * The device's UI language (the `LanguageBar` choice), kept in the same kv
 * table as the book prefs so a relaunch keeps it. UI state only — the
 * account's own locale is a separate, server-side setting.
 */
import { normaliseLocale, type Locale } from "@pymoney/core";

import type { KvStore } from "./kv";

const LOCALE_KEY = "locale";

/** The stored choice; anything absent or unreadable boots to the default. */
export async function loadLocale(kv: KvStore): Promise<Locale> {
  return normaliseLocale(await kv.get(LOCALE_KEY));
}

/** Remember a language choice; a failed write still leaves this run's state. */
export async function saveLocale(kv: KvStore, locale: Locale): Promise<void> {
  try {
    await kv.set(LOCALE_KEY, locale);
  } catch {
    // The value holds for this run; a failed write is not worth a crash.
  }
}
