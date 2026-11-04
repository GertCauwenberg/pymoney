/**
 * The Search tab (E2.3). The criteria live in the route's params, so a
 * search can be refined, bookmarked or shared — web's `useReportParams` rule.
 * The screen itself is `src/screens/SearchScreen.tsx`.
 */
import { useLocalSearchParams, useRouter } from "expo-router";

import { SearchScreen } from "../../../../src/screens/SearchScreen";
import { fromUrlParams, toUrlParams } from "../../../../src/search/criteria";

export default function SearchTab() {
  const params = useLocalSearchParams();
  const router = useRouter();
  return (
    <SearchScreen
      criteria={fromUrlParams(params)}
      onChange={(next) => router.setParams(toUrlParams(next))}
    />
  );
}
