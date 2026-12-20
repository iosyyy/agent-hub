'use client';
import { useState } from 'react';

import { useUrlState } from '@/lib/url-state';

import { ChatPane } from './ChatPane';

/** The chat pane beside the board columns (?chat=<id> or ?chat=new). */
export function BoardChat() {
  const chat = useUrlState((s) => s.chat);
  const issue = useUrlState((s) => s.issue);
  const setChat = useUrlState((s) => s.setChat);
  // the chat this pane just created keeps the same pane (a remount would drop the message being sent)
  const [created, setCreated] = useState('');
  if (!chat) return null;
  const key = chat === 'new' || chat === created ? 'new' : chat;
  return (
    <ChatPane
      key={key}
      chatId={chat === 'new' ? '' : chat}
      issueId={issue || ''}
      onCreated={(id) => {
        setCreated(id);
        setChat(id);
      }}
      onOpenChat={(id) => setChat(id)}
      onClose={() => setChat('')}
    />
  );
}
