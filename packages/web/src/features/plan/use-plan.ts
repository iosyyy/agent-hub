'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';

import { getPlan } from '@/lib/api';

/** The requirement's plan: read often while an agent splits it or its tasks are under way. */
export function usePlan(projectId: string, fixture: boolean) {
  const q = useQuery({
    queryKey: ['plan', projectId],
    queryFn: () => getPlan(projectId),
    enabled: !fixture,
    retry: false,
    refetchInterval: (x) => {
      const st = x.state.data?.plan?.state;
      return st === 'splitting' ? 1000 : st === 'running' || st === 'paused' ? 5000 : false;
    },
  });
  return q.data?.plan ?? null;
}

/** Puts the plan a write answered with on screen at once. */
export function useSetPlan(projectId: string) {
  const qc = useQueryClient();
  return (r: { plan: unknown } | null | undefined | false) => {
    if (r) qc.setQueryData(['plan', projectId], { plan: r.plan });
    void qc.invalidateQueries({ queryKey: ['plan', projectId] });
  };
}
