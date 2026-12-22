'use client';

import type {
  BlogReply,
  Board,
  DocDetail,
  DocsTree,
  RunLogResponse,
  SearchResult,
  TimelinePage,
} from '@shared/types';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';

import {
  type DocCounts,
  fetchBoard,
  fixtureBoard,
  getBlog,
  getDocCounts,
  getDocDetail,
  getDocsTree,
  getEvents,
  getRun,
  search,
} from './api';
import { boardPushed } from './board-stream';
import { useUrlState } from './url-state';
import { writeGate } from './write-gate';

export const POLL_MS = 5000;
/** While the hub pushes changes: only a safety net. */
export const PUSHED_POLL_MS = 60_000;
export const RUN_POLL_MS = 2000;

export type BoardData = { board: Board; fixture: boolean };

// One cache for every useBoard() caller: the last good board and its ETag. Writes call forgetBoardEtag() so the
// refetch after a write is a full 200 (never a 304 that would bring back the board from before the write).
const cache: { etag: string; last: BoardData | null; at: number } = { etag: '', last: null, at: 0 };

/** A 304 keeps the last board; its `now` (the server clock "ago" labels count from) moves on by the time since. */
export function agedBoard(last: BoardData, fetchedAt: number, nowMs: number): BoardData {
  return {
    ...last,
    board: { ...last.board, now: last.board.now + Math.max(0, nowMs - fetchedAt) / 1000 },
  };
}
export function forgetBoardEtag() {
  cache.etag = '';
}

/**
 * The board, fetched when the hub says it changed (board-stream.ts), else every 5 s while the tab is visible, with ETag
 * (304 keeps the last board). `?fixture=1`, or no
 * server on the first load, shows the bundled sample data instead (and keeps showing it).
 */
export function useBoard() {
  const fixtureParam = useUrlState((s) => s.fixture);
  const qc = useQueryClient();
  return useQuery<BoardData>({
    queryKey: ['board', fixtureParam],
    queryFn: async () => {
      if (fixtureParam || cache.last?.fixture)
        return (cache.last = { board: fixtureBoard(), fixture: true });
      // A write is in flight (or started while this poll ran): keep the screen, the write refetches when it ends.
      const shown = () => qc.getQueryData<BoardData>(['board', fixtureParam]);
      if (writeGate.busy && shown()) return shown()!;
      const stamp = writeGate.stamp();
      const got = await fetchLatest();
      return !writeGate.fresh(stamp) && shown() ? shown()! : got;
    },
    refetchInterval: (q) => (q.state.data?.fixture ? false : boardPushed() ? PUSHED_POLL_MS : POLL_MS),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: false,
    staleTime: 0,
  });
}

async function fetchLatest(): Promise<BoardData> {
  const r = await fetchBoard({ etag: cache.etag, firstLoad: !cache.last });
  if (r.kind === 'not-modified' && cache.last) return agedBoard(cache.last, cache.at, Date.now());
  if (r.kind === 'fixture') return (cache.last = { board: r.board, fixture: true });
  if (r.kind === 'board') {
    cache.etag = r.etag;
    cache.at = Date.now();
    return (cache.last = { board: r.board, fixture: false });
  }
  // 304 without a board in memory (should not happen): fetch again without the tag.
  cache.etag = '';
  const again = await fetchBoard({ firstLoad: true });
  if (again.kind === 'board') {
    cache.etag = again.etag;
    cache.at = Date.now();
  }
  const board = again.kind === 'not-modified' ? fixtureBoard() : again.board;
  return (cache.last = { board, fixture: again.kind !== 'board' });
}

/** GET /api/v2/runs/<id>: the run and its summarised log, refreshed every 2 s while it runs or waits in the queue. */
export function useRunLog(runId: string | null, enabled = true) {
  return useQuery<RunLogResponse>({
    queryKey: ['run', runId],
    queryFn: () => getRun(runId!),
    enabled: !!runId && enabled,
    refetchInterval: (q) => {
      const st = q.state.data?.run.state;
      return st === 'running' || st === 'queued' || st === 'awaiting_approval'
        ? RUN_POLL_MS
        : false;
    },
    retry: false,
  });
}

/** GET /api/v2/search?q= (⌘K). Empty query = no request. */
export function useSearch(q: string, enabled: boolean) {
  const t = q.trim();
  return useQuery<SearchResult[]>({
    queryKey: ['search', t],
    queryFn: async ({ signal }) => (await search(t, undefined, signal)).results ?? [],
    enabled: enabled && t.length > 0,
    staleTime: 10_000,
    retry: false,
  });
}

/** GET /api/v2/docs: the docs tree. Refreshed every 30 s (a scan runs in the background every 60 s), every 3 s while
 *  the first scan is still running and has found nothing yet. */
export function useDocsTree() {
  return useQuery<DocsTree>({
    queryKey: ['docs'],
    queryFn: ({ signal }) => getDocsTree(undefined, signal),
    refetchInterval: (q) => (q.state.data?.scan.scanning && !q.state.data.total ? 3000 : 30_000),
    refetchIntervalInBackground: false,
    retry: false,
  });
}

/** GET /api/v2/docs?counts=1: per-space doc totals, only while a project is chosen in the switcher. */
export function useDocCounts(enabled: boolean) {
  return useQuery<DocCounts>({
    queryKey: ['docs', 'counts'],
    queryFn: ({ signal }) => getDocCounts(undefined, signal),
    enabled,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    retry: false,
  });
}

/** GET /api/v2/docs/<id>: one doc with its body, toc, linked tasks, siblings and history. */
export function useDocDetail(id: string) {
  return useQuery<DocDetail>({
    queryKey: ['doc2', id],
    queryFn: ({ signal }) => getDocDetail(id, undefined, signal),
    enabled: !!id,
    retry: false,
  });
}

/** GET /api/v2/blog, newest first; the next page starts at `next_before` (Earlier). */
export function useBlog(enabled = true) {
  return useInfiniteQuery<BlogReply>({
    queryKey: ['blog'],
    queryFn: ({ pageParam, signal }) => getBlog(pageParam as string | null, undefined, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_before ?? undefined,
    enabled,
    retry: false,
  });
}

export const EVENTS_PAGE = 100;

/** GET /api/v2/events, newest first; the next page starts at `next` (Show earlier). Refreshed every 15 s. */
export function useEvents(
  q: { kinds?: readonly string[]; space?: string; project?: string; issue?: string },
  enabled = true,
) {
  return useInfiniteQuery<TimelinePage>({
    queryKey: ['events', q.kinds?.join(',') ?? '', q.space ?? '', q.project ?? '', q.issue ?? ''],
    queryFn: ({ pageParam, signal }) =>
      getEvents({ ...q, before: pageParam as string | null, limit: EVENTS_PAGE }, undefined, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next ?? undefined,
    enabled,
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
    retry: false,
  });
}
