/**
 * The transaction entry route (E3.1): one stack screen over the tab bar,
 * deep-linkable as `/{bookId}/transactions/new`. The form itself is
 * `src/screens/TransactionEntryScreen.tsx`. E3.3 adds the quick-add tab entry
 * point and the `prefill` params.
 */
import { TransactionEntryScreen } from "../../../../src/screens/TransactionEntryScreen";

export default function TransactionNewRoute() {
  return <TransactionEntryScreen />;
}
