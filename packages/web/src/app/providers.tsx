'use client';

import { SkinProvider, ThemeProvider, ToastProvider } from '@agent-hub/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { type ReactNode, Suspense, useEffect, useState } from 'react';

import { legacyHashTarget } from '@/lib/legacy-hash';
import { useBoard } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';

function UrlSync() {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const sync = useUrlState((s) => s.syncFromUrl);
  // Old hash links (#/i/<id>, #/p/<id>, …) from phase 1, bookmarks and progress pages.
  useEffect(() => {
    const target = legacyHashTarget(window.location.hash, window.location.search);
    if (target) router.replace(target);
  }, [router]);
  // Next's navigations and history.pushState both update useSearchParams; the store follows the URL.
  useEffect(() => {
    sync();
  }, [pathname, search, sync]);
  useEffect(() => {
    const on = () => sync();
    window.addEventListener('popstate', on);
    return () => window.removeEventListener('popstate', on);
  }, [sync]);
  return null;
}

function Skinned({ children }: { children: ReactNode }) {
  const { data } = useBoard();
  const urlSkin = useUrlState((s) => s.skin);
  return (
    <SkinProvider serverSkin={data?.board.capabilities?.ui?.skin} urlSkin={urlSkin}>
      {children}
    </SkinProvider>
  );
}

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <Suspense fallback={null}>
          <UrlSync />
        </Suspense>
        <Skinned>
          <ToastProvider>{children}</ToastProvider>
        </Skinned>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
