/**
 * The transaction edit route (E3.2): one stack screen over the tab bar,
 * deep-linkable as `/{bookId}/transactions/{id}/edit`. The form itself is
 * `src/screens/TransactionEditScreen.tsx`.
 */
import { useLocalSearchParams } from "expo-router";

import { TransactionEditScreen } from "../../../../../src/screens/TransactionEditScreen";

export default function TransactionEditRoute() {
  const { transactionId } = useLocalSearchParams<{ transactionId: string }>();
  return <TransactionEditScreen transactionId={transactionId} />;
}
