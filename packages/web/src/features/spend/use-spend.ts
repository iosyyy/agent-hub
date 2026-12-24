'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { getJson } from '../workspace-tabs/http';
import type { SpendRange, SpendReport } from './spend';

/** GET /api/v2/spend, shared by the Spend page and the requirement page: every minute, every 2 s while the hub counts
 *  the usage for the first time (`scanning`) or catches up after nobody looked for a while (`updating`), every 5 s after
 *  a failed request. */
export function useSpend(range: SpendRange) {
  return useQuery({
    queryKey: ['spend', range],
    queryFn: () => getJson<SpendReport>(`/api/v2/spend?range=${range}`),
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: ({ state }) =>
      state.status === 'error' ? 5000 : state.data?.scanning || state.data?.updating ? 2000 : 60_000,
  });
}
