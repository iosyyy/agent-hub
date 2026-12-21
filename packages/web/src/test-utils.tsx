import { SkinProvider, ToastProvider } from '@agent-hub/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

/** Providers the views need in unit tests: React Query, the skin, toasts. */
export function Wrap({
  skin = 'board-v2',
  children,
  client,
}: {
  skin?: 'board-v2' | 'material3';
  children: ReactNode;
  client?: QueryClient;
}) {
  return (
    <QueryClientProvider
      client={client ?? new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SkinProvider serverSkin={skin}>
        <ToastProvider>{children}</ToastProvider>
      </SkinProvider>
    </QueryClientProvider>
  );
}
