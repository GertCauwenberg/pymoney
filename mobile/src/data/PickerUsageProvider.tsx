/**
 * React binding for `PickerUsage` (E3.0), the twin of `BookPrefsProvider`:
 * one instance at the root over the same `pymoney.db` key/value store.
 */
import { createContext, useContext, type ReactNode } from "react";

import type { PickerUsage } from "./pickerUsage";

const PickerUsageContext = createContext<PickerUsage | null>(null);

export function PickerUsageProvider({
  usage,
  children,
}: {
  usage: PickerUsage;
  children: ReactNode;
}) {
  return <PickerUsageContext.Provider value={usage}>{children}</PickerUsageContext.Provider>;
}

export function usePickerUsage(): PickerUsage {
  const usage = useContext(PickerUsageContext);
  if (!usage) throw new Error("usePickerUsage outside a PickerUsageProvider");
  return usage;
}
