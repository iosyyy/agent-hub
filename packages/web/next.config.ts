import path from 'node:path';

import type { NextConfig } from 'next';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';

// Production: a static export (packages/web/out) that the Python server serves at / — no Node at runtime.
// `next dev`: /api/* is rewritten to the dev backend (scripts/dev.mjs sets AGENT_HUB_API).
export default function config(phase: string): NextConfig {
  const base: NextConfig = {
    // create-next-app 16.5 turns on cacheComponents + partialPrefetching; Next refuses both with output: 'export'
    // ("not yet supported"), and the product is a static export, so they stay off.
    reactStrictMode: true,
    poweredByHeader: false,
    trailingSlash: false,
    images: { unoptimized: true },
    transpilePackages: ['@agent-hub/ui'],
    turbopack: {
      root: path.join(import.meta.dirname, '..', '..'),
      rules: {
        '*.css': {
          loaders: ['@tailwindcss/turbopack'],
          as: '*.css',
        },
      },
    },
  };
  if (phase === PHASE_DEVELOPMENT_SERVER) {
    const api = process.env.AGENT_HUB_API ?? 'http://127.0.0.1:18900';
    return {
      ...base,
      async rewrites() {
        return [{ source: '/api/:path*', destination: `${api}/api/:path*` }];
      },
    };
  }
  return { ...base, output: 'export' };
}
