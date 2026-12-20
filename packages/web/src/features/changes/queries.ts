'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { del, enc, getJson, post } from '../workspace-tabs/http';
import type {
  DiffFiles,
  FileDiff,
  ReviewComment,
  ReviewSendReply,
  Side,
} from '../workspace-tabs/types';

export const wsKey = (wid: string, ...rest: string[]) => ['ws', wid, ...rest] as const;
const base = (wid: string) => `/api/v2/workspaces/${enc(wid)}`;

export function useDiffFiles(wid: string, enabled = true) {
  return useQuery({
    queryKey: wsKey(wid, 'diff'),
    queryFn: () => getJson<DiffFiles>(`${base(wid)}/diff`),
    enabled: enabled && !!wid,
    retry: false,
    staleTime: 10_000,
  });
}

export function useFileDiff(wid: string, path: string) {
  return useQuery({
    queryKey: wsKey(wid, 'diff', path),
    queryFn: () => getJson<FileDiff>(`${base(wid)}/diff?file=${enc(path)}&context=3`),
    enabled: !!wid && !!path,
    retry: false,
    staleTime: 10_000,
  });
}

export function useComments(wid: string, enabled = true) {
  return useQuery({
    queryKey: wsKey(wid, 'comments'),
    queryFn: async () =>
      (await getJson<{ comments: ReviewComment[] }>(`${base(wid)}/comments`)).comments,
    enabled: enabled && !!wid,
    retry: false,
  });
}

export function useCommentActions(wid: string) {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: wsKey(wid, 'comments') });
  const add = useMutation({
    mutationFn: (c: { path: string; line: number; side: Side; text: string }) =>
      post<{ ok: true; comment: ReviewComment }>(`${base(wid)}/comments`, c),
    onSuccess: done,
  });
  const remove = useMutation({
    mutationFn: (id: string) => del<{ ok: true }>(`${base(wid)}/comments/${enc(id)}`),
    onSuccess: done,
  });
  const send = useMutation({
    mutationFn: (extra: string) =>
      post<ReviewSendReply>(
        `${base(wid)}/review/send`,
        extra.trim() ? { extra: extra.trim() } : {},
      ),
    onSuccess: done,
  });
  return { add, remove, send };
}
