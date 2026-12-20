'use client';

import { useState } from 'react';

import type { WorkspaceTabProps } from '../workspace-tabs/registry';
import { useWorkspace } from '../workspace-tabs/workspace';
import { ChatPane } from './ChatPane';

const KEY = 'agent-hub.ws-chat.';

function remembered(wid: string): string {
  try {
    return sessionStorage.getItem(KEY + wid) ?? '';
  } catch {
    return '';
  }
}

function remember(wid: string, id: string) {
  try {
    if (id) sessionStorage.setItem(KEY + wid, id);
    else sessionStorage.removeItem(KEY + wid);
  } catch {
    /* private mode */
  }
}

/** 聊天: the chat pane for this workspace — the hub chat it already is, the one opened here last, or a new one. */
export function ChatTab({ issueId, workspaceId: wid }: WorkspaceTabProps) {
  const { workspace } = useWorkspace(wid);
  const own = (workspace as unknown as { chat?: { id?: string } } | null)?.chat?.id ?? '';
  const [picked, setPicked] = useState<string | null>(null);
  const id = picked ?? (own || remembered(wid));
  const open = (cid: string) => {
    remember(wid, cid);
    setPicked(cid);
  };
  return (
    <ChatPane
      inline
      chatId={id}
      wid={wid}
      issueId={issueId}
      onCreated={open}
      onOpenChat={open}
      onClose={() => open('')}
    />
  );
}
