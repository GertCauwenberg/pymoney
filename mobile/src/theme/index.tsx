/**
 * Mobile theme consumption of `@pymoney/tokens` (E0.3). The colour scheme is
 * the system's, overridden by the user's persisted choice (E8.1); every
 * screen styles through `useTheme` / `useThemedStyles` so E8.1 is an audit,
 * not a rewrite.
 */
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useColorScheme } from "react-native";

import {
  buildStyle,
  rnShadow,
  themeFor,
  type ColorScheme,
  type Theme,
} from "@pymoney/tokens";

import { resolveScheme } from "./scheme";

export type { ColorScheme, Theme };
export { resolveScheme };

/**
 * The manual override (`null` = follow the system), for the picker that
 * changes it. Defaulted so a provider-less render just tracks the OS.
 */
export interface SchemeChoice {
  override: ColorScheme | null;
  setOverride: (next: ColorScheme | null) => void;
}

const SchemeContext = createContext<SchemeChoice>({
  override: null,
  setOverride: () => undefined,
});

/** Controlled like `I18nProvider`: the root owns the choice and its persistence. */
export function SchemeProvider({
  override,
  onChange,
  children,
}: {
  override: ColorScheme | null;
  onChange: (next: ColorScheme | null) => void;
  children: ReactNode;
}) {
  const value = useMemo(() => ({ override, setOverride: onChange }), [override, onChange]);
  return <SchemeContext.Provider value={value}>{children}</SchemeContext.Provider>;
}

export function useSchemeChoice(): SchemeChoice {
  return useContext(SchemeContext);
}

/** Effective scheme: the override when set, else the OS preference. */
export function useColorSchemeName(): ColorScheme {
  const { override } = useContext(SchemeContext);
  // `useColorScheme` is called unconditionally: a hook skipped when the
  // override is set would reorder AppStack's hooks on every switch.
  const system = resolveScheme(useColorScheme());
  return override ?? system;
}

export function useTheme(): Theme {
  return themeFor(useColorSchemeName());
}

/**
 * `factory` must be stable across renders (module scope) — the memo key is the
 * scheme, not the function identity. Return `StyleSheet.create(…)` from the
 * factory so RN keeps the usual style-object types.
 */
export function useThemedStyles<T>(factory: (theme: Theme) => T): T {
  const scheme = useColorSchemeName();
  return useMemo(() => buildStyle(scheme, factory), [scheme, factory]);
}

export { rnShadow, themeFor, buildStyle };
