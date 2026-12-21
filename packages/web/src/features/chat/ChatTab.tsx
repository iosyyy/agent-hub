'use client';

import { useState } from 'react';

import { t } from '@/i18n';

import type { WorkspaceTabProps } from '../workspace-tabs/registry';
import { useWorkspace } from '../workspace-tabs/workspace';
import { ChatPane } from './ChatPane';
import { LiveChat } from './LiveChat';
import { useConversation } from './queries';

const KEY = 'agent-hub.ws-chat.';
/** Workspaces whose own conversation the tab follows live (docs/api-v3.md § K, "Live conversations"). */
const LIVE_SOURCES = ['hub-run', 'desktop', 'claude-cli', 'codex'];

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

/**
 * Chat: a hub chat shows itself; a dispatched run or a session started elsewhere shows its own conversation live
 * (LiveChat); New session / anything else opens the chat pane (the one opened here last, or a new one).
 */
export function ChatTab({ issueId, workspaceId: wid }: WorkspaceTabProps) {
  const { workspace } = useWorkspace(wid);
  const own = (workspace as unknown as { chat?: { id?: string } } | null)?.chat?.id ?? '';
  const follow = !!workspace && LIVE_SOURCES.includes(workspace.source) && !own;
  // a dispatched run always opens on its own conversation; a session started elsewhere reopens the hub chat that
  // continued it here, if any
  const [picked, setPicked] = useState<string | null>(null);
  const [newChat, setNewChat] = useState(false);
  const last = workspace?.source === 'hub-run' ? '' : remembered(wid);
  const conv = useConversation(follow && !picked && !newChat && !last ? wid : '');
  const open = (cid: string) => {
    remember(wid, cid);
    setPicked(cid);
    setNewChat(false);
  };
  const back = () => {
    remember(wid, '');
    setPicked('');
    setNewChat(false);
  };
  const id = picked ?? (own || last);
  if (follow && !id && !newChat) {
    if (conv.data) {
      return (
        <LiveChat
          key={wid}
          wid={wid}
          issueId={issueId}
          conv={conv.data}
          onOpenChat={open}
          onNewChat={() => setNewChat(true)}
        />
      );
    }
    if (conv.isLoading) return <div className="msg sys">{t('Loading conversation…')}</div>;
  }
  return (
    <ChatPane
      inline
      chatId={id}
      wid={wid}
      issueId={issueId}
      onCreated={open}
      onOpenChat={open}
      onClose={follow ? back : () => open('')}
    />
  );
}
