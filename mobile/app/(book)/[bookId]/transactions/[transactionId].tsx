/**
 * The transaction detail route (E2.4): one stack screen over the tab bar,
 * deep-linkable as `/{bookId}/transactions/{id}`. The screen itself is
 * `src/screens/TransactionScreen.tsx`.
 */
import { useLocalSearchParams } from "expo-router";

import { TransactionScreen } from "../../../../src/screens/TransactionScreen";

export default function TransactionDetailRoute() {
  const { transactionId } = useLocalSearchParams<{ transactionId: string }>();
  return <TransactionScreen transactionId={transactionId} />;
}
