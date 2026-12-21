'use client';

import { SkinProvider, ThemeProvider, ToastProvider, UiTextProvider } from '@agent-hub/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { type ReactNode, Suspense, useEffect, useState } from 'react';

import { bootLang, normLang, setLang, t, useLang } from '@/i18n';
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

/**
 * The interface language: the one the page was served with after hydration, then the config value carried by every
 * board payload (ui.lang, the source of truth). A change remounts the content under the new language.
 */
function Lang({ children }: { children: ReactNode }) {
  const lang = useLang();
  const { data } = useBoard();
  const served = data?.board.lang;
  useEffect(() => {
    setLang(bootLang(), false);
  }, []);
  useEffect(() => {
    if (served) setLang(normLang(served));
  }, [served]);
  return (
    <UiTextProvider
      key={lang}
      value={{
        filter: t('Filter'),
        noMatches: t('No matches'),
        navigation: t('Navigation'),
        pinned: t('Pinned'),
        lockedNote: t('Can only be changed in config.json'),
        theme: { system: t('System'), light: t('Light'), dark: t('Dark') },
      }}
    >
      {children}
    </UiTextProvider>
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
          <ToastProvider>
            <Lang>{children}</Lang>
          </ToastProvider>
        </Skinned>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
