/**
 * The repair route (E5.3): one refused change back in the entry form,
 * deep-linkable as `/{bookId}/sync-issues/{seq}`. The form itself is
 * `src/screens/SyncRepairScreen.tsx`.
 */
import { useLocalSearchParams } from "expo-router";

import { SyncRepairScreen } from "../../../../src/screens/SyncRepairScreen";

export default function SyncRepairRoute() {
  const { seq } = useLocalSearchParams<{ seq: string }>();
  return <SyncRepairScreen seq={Number(seq)} />;
}
