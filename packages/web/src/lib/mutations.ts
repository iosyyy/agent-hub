'use client';

import { useToast } from '@agent-hub/ui';
import type { Board } from '@shared/types';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import { t } from '@/i18n';

import { ApiError } from './api';
import { type BoardData, forgetBoardEtag } from './queries';
import { type WriteGate, writeGate } from './write-gate';

export const FIXTURE_REFUSED = (): string =>
  t('This is sample data and cannot be saved (connect to the Agent Hub service first)');

export type ActionOpts<T> = {
  /** Toast after success (Chinese). Omit for silent writes. */
  ok?: string | ((r: T) => string);
  /** Applied to the cached board before the request (cheap optimistic update); rolled back by the refetch on error. */
  optimistic?: (b: Board) => Board;
  /** Called with the reply after success. */
  then?: (r: T) => void;
};

/** Patches every cached board query (both fixture keys) with `fn`. */
export function patchBoardCache(qc: QueryClient, fn: (b: Board) => Board) {
  qc.setQueriesData<BoardData>({ queryKey: ['board'] }, (d) =>
    d ? { ...d, board: fn(d.board) } : d,
  );
}

/** Turns any thrown value into the sentence shown to the user. */
export function errorMessage(e: unknown, fallback = t('Not saved')): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error && e.message)
    return t('{fallback}: {message}', { fallback, message: e.message });
  return fallback;
}

/**
 * Runs one write against the API: refuses on sample data, applies the optimistic patch, shows a Chinese toast for the
 * result and refetches the board (full 200, not a 304). Resolves to the reply, or undefined when it failed.
 */
export async function runAction<T>(
  qc: QueryClient,
  toast: { show: (tv: string, k?: 'info' | 'ok' | 'error') => void },
  fixture: boolean,
  fn: () => Promise<T>,
  opts: ActionOpts<T> = {},
  gate: WriteGate = writeGate,
): Promise<T | undefined> {
  if (fixture) {
    toast.show(FIXTURE_REFUSED(), 'error');
    return undefined;
  }
  gate.begin();
  if (opts.optimistic) {
    await qc.cancelQueries({ queryKey: ['board'] });
    patchBoardCache(qc, opts.optimistic);
  }
  try {
    const r = await fn();
    if (opts.ok) toast.show(typeof opts.ok === 'function' ? opts.ok(r) : opts.ok, 'ok');
    opts.then?.(r);
    return r;
  } catch (e) {
    toast.show(errorMessage(e), 'error');
    return undefined;
  } finally {
    // Refetch once, after the last write in flight (a poll during the writes would bring back the old board).
    if (gate.end()) {
      forgetBoardEtag();
      void qc.invalidateQueries({ queryKey: ['board'] });
    }
  }
}

/** `const act = useAction(fixture); act(() => patchIssue(...), { ok: 'Archived' })`. */
export function useAction(fixture: boolean) {
  const qc = useQueryClient();
  const toast = useToast();
  return useCallback(
    <T>(fn: () => Promise<T>, opts?: ActionOpts<T>) => runAction(qc, toast, fixture, fn, opts),
    [qc, toast, fixture],
  );
}
