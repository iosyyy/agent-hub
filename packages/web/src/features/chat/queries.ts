'use client';

import type { ChatMessage, ConversationReply, CreateChatBody } from '@shared/types';
import { useQuery } from '@tanstack/react-query';

import { t } from '@/i18n';

import { enc, getJson, post } from '../workspace-tabs/http';
import type { ApprovalRow, ChatRow, SettingsData, UploadReply } from '../workspace-tabs/types';

export const chatKey = (id: string) => ['chat', id] as const;

export function useChatDetail(id: string) {
  return useQuery({
    queryKey: chatKey(id),
    queryFn: () => getJson<{ chat: ChatRow; messages: ChatMessage[] }>(`/api/v2/chats/${enc(id)}`),
    enabled: !!id,
    retry: false,
    // read back from the CLI's session file every time a pane opens: a turn may have finished while it was closed
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
  });
}

export function useIssueChats(issueId: string) {
  return useQuery({
    queryKey: ['chats', issueId],
    queryFn: async () =>
      (await getJson<{ chats: ChatRow[] }>(`/api/v2/chats?issue_id=${enc(issueId)}`)).chats,
    enabled: !!issueId,
    retry: false,
  });
}

/** Pending approvals, polled every 5 s while a chat in "approve" mode runs (and right after each tool call). */
export function usePendingApprovals(enabled: boolean) {
  return useQuery({
    queryKey: ['approvals'],
    queryFn: async () =>
      (await getJson<{ approvals: ApprovalRow[] }>('/api/v2/approvals')).approvals,
    enabled,
    retry: false,
    refetchInterval: enabled ? 5000 : false,
  });
}

export function useSettings() {
  return useQuery({
    queryKey: ['settings'],
    queryFn: () => getJson<SettingsData>('/api/v2/settings'),
    retry: false,
    staleTime: 30_000,
  });
}

export type NewChat = CreateChatBody;

export const createChat = (body: NewChat) =>
  post<{ ok: true; chat: ChatRow }>('/api/v2/chats', body);
export const sendMessage = (id: string, text: string, images: string[]) =>
  post<{ ok: true; chat: ChatRow }>(
    `/api/v2/chats/${enc(id)}/messages`,
    images.length ? { text, images } : { text },
  );
export const interruptChat = (id: string) =>
  post<{ ok: true; chat: ChatRow }>(`/api/v2/chats/${enc(id)}/interrupt`);
export const closeChat = (id: string) =>
  post<{ ok: true; chat: ChatRow }>(`/api/v2/chats/${enc(id)}/close`);

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
export const MAX_IMAGE = 10 * 1024 * 1024;

/** Reads a pasted / picked image and stores it through POST /api/v2/uploads (docs/api-v3.md § G). */
export async function uploadImage(file: File): Promise<UploadReply> {
  if (!IMAGE_TYPES.includes(file.type))
    throw new Error(t('Only png / jpg / gif / webp images can be attached'));
  if (file.size > MAX_IMAGE) throw new Error(t('The image is over 10 MB'));
  const data = await new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => rej(new Error(t('Cannot read this image')));
    r.readAsDataURL(file);
  });
  return post<UploadReply>('/api/v2/uploads', {
    name: file.name || 'paste.png',
    mime: file.type,
    data_base64: data,
  });
}

// ---- live conversations of dispatched runs and sessions started elsewhere (docs/api-v3.md § K)

export const conversationKey = (wid: string) => ['conversation', wid] as const;

export function useConversation(wid: string) {
  return useQuery({
    queryKey: conversationKey(wid),
    queryFn: async () =>
      (await getJson<ConversationReply>(`/api/v2/workspaces/${enc(wid)}/conversation`))
        .conversation,
    enabled: !!wid,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

/** Into the same run: queued while it works, else its next turn (--resume of the same session). */
export const sendToRun = (rid: string, text: string, images: string[]) =>
  post<{ ok: true; run: { state: string; turn: number } }>(
    `/api/v2/runs/${enc(rid)}/message`,
    images.length ? { text, images } : { text },
  );
/** A fresh agent session in the run's worktree (same run, next turn). */
export const newRunSession = (rid: string, text: string, images: string[]) =>
  post<{ ok: true; run: { state: string; turn: number } }>(
    `/api/v2/runs/${enc(rid)}/new-session`,
    images.length ? { text, images } : { text },
  );
