import './globals.css';

import { SKIN_BOOT_SCRIPT, THEME_BOOT_SCRIPT } from '@agent-hub/ui/lib/boot';
import type { Metadata, Viewport } from 'next';

import { AppShell } from '@/components/AppShell';

import { Providers } from './providers';

export const metadata: Metadata = {
  title: 'Board · Agent Hub',
  description:
    'A workspace for the coding agents on this machine: requirement board, chats, PRs and progress',
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

// data-skin="material3" is the default (since 2026-12-20); the Python server rewrites it to the configured skin
// (capabilities.ui.skin) when it serves index.html, so the first paint already has the right look. In material3 the
// boot script also starts loading the Material Web bundle (/m3/material.js) from here, before the app's chunks.
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN" data-skin="material3" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT + SKIN_BOOT_SCRIPT }} />
      </head>
      <body>
        <Providers>
          <AppShell>{children}</AppShell>
        </Providers>
      </body>
    </html>
  );
}
