// Test helpers for the workspace screens: providers (query client, skin, toasts) and a fetch stub that answers like
// the API. Not a test file itself (vitest only runs *.test.ts(x)).
import { SkinProvider, ToastProvider } from '@agent-hub/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';

import { fixtureBoard } from '@/lib/api';

export type Call = { method: string; url: string; body: unknown; headers: Record<string, string> };
export type Handler = (call: Call) => unknown;

/** Stubs global fetch: `routes` maps "METHOD /path" (query ignored unless given) to a JSON reply or a handler. */
export function stubApi(
  routes: Record<string, Handler | object | string | number | boolean | null>,
) {
  const calls: Call[] = [];
  const board = fixtureBoard();
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = Object.fromEntries(
      Object.entries((init?.headers as Record<string, string>) ?? {}),
    );
    let body: unknown = undefined;
    if (typeof init?.body === 'string') body = JSON.parse(init.body);
    const call = { method, url, body, headers };
    calls.push(call);
    const path = url.split('?')[0]!;
    const hit =
      routes[`${method} ${url}`] ??
      routes[`${method} ${path}`] ??
      (method === 'GET' && path === '/api/v2/board' ? board : undefined);
    if (hit === undefined)
      return new Response(JSON.stringify({ ok: false, error: `No stub in this test for ${method} ${url}` }), {
        status: 404,
      });
    let out: unknown;
    try {
      out = typeof hit === 'function' ? (hit as Handler)(call) : hit;
    } catch (e) {
      const err = e as { status?: number; message: string };
      return new Response(JSON.stringify({ ok: false, error: err.message }), {
        status: err.status ?? 400,
      });
    }
    return new Response(JSON.stringify(out), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fn);
  return { calls, fn, board };
}

export const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

export function renderUi(
  ui: ReactNode,
  skin: 'board-v2' | 'material3' = 'board-v2',
  client: QueryClient = newClient(),
) {
  return render(
    <QueryClientProvider client={client}>
      <SkinProvider serverSkin={skin}>
        <ToastProvider>{ui}</ToastProvider>
      </SkinProvider>
    </QueryClientProvider>,
  );
}

export function apiError(status: number, message: string) {
  return Object.assign(new Error(message), { status });
}
