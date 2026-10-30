/**
 * The category drill-down route (E2.2): one stack screen over the tab bar,
 * titled with the category. The screen itself is
 * `src/screens/CategoryTransactionsScreen.tsx`.
 */
import { Stack, useLocalSearchParams } from "expo-router";

import { CategoryTransactionsScreen } from "../../../../src/screens/CategoryTransactionsScreen";

export default function CategoryTransactionsRoute() {
  const { accountId, start, end, label } = useLocalSearchParams<{
    accountId: string;
    start: string;
    end: string;
    label: string;
  }>();
  return (
    <>
      <Stack.Screen options={{ title: label ?? "" }} />
      <CategoryTransactionsScreen accountId={accountId} start={start} end={end} />
    </>
  );
}
