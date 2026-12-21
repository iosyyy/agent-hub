'use client';

import { Button, cx, useSkin, useToast } from '@agent-hub/ui';
import type { Conversation, ConversationRun } from '@shared/types';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import { AgentBadge } from '@/components/AgentLogo';
import { t, tn } from '@/i18n';
import { stopRun } from '@/lib/api';
import { AV, profileLetter } from '@/lib/board';

import { errMsg } from '../workspace-tabs/http';
import type { ApprovalRow } from '../workspace-tabs/types';
import { costLine } from '../workspace-tabs/workspace';
import { ApprovalBlock, EXECUTOR_LABEL, Items } from './ChatPane';
import { FullscreenButton, JumpToLatest, useChatFullscreen, useStickToBottom } from './chrome';
import { Composer, useComposer } from './Composer';
import {
  conversationKey,
  createChat,
  newRunSession,
  sendMessage,
  sendToRun,
  usePendingApprovals,
} from './queries';
import { ChatStream, type ChatView, reduceAll, type StreamEvent } from './stream';

export const SOURCE_LABEL: Record<string, string> = {
  get 'hub-run'() {
    return t('Agent Hub dispatch');
  },
  desktop: 'Claude Desktop',
  'claude-cli': 'Claude Code CLI',
  codex: 'Codex',
  antigravity: 'Antigravity',
};

type LiveState = { run: ConversationRun | null; turnAt: number | null; live: boolean };

/** "2 min 05 s" / "45 s" / "1 h 3 min". */
export function elapsed(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  if (s < 60) return t('{s} s', { s });
  if (s < 3600)
    return t('{v0} min {v1} s', { v0: Math.floor(s / 60), v1: String(s % 60).padStart(2, '0') });
  return t('{v0} h {v1} min', { v0: Math.floor(s / 3600), v1: Math.floor((s % 3600) / 60) });
}

/**
 * The status line of a followed conversation: what the agent is doing now (Thinking / Running <tool> / Waiting for your approval),
 * how long this turn has run and what it cost, or why it stopped.
 */
export function statusLine(
  view: ChatView | null,
  conv: Conversation,
  live: LiveState,
  waitingApproval: boolean,
  now: number,
): { doing: string; time: string; cost: string; pending: string } {
  const run = live.run ?? conv.run;
  const running = view?.state === 'running';
  const last = view?.items[view.items.length - 1];
  let doing = '';
  if (running) {
    if (waitingApproval) doing = t('Waiting for your approval');
    else if (run && (run.state === 'queued' || run.state === 'starting'))
      doing = run.state === 'queued' ? t('Queued') : t('Preparing');
    else if (last && last.kind === 'tool' && last.result === undefined)
      doing = t('Running {name}', { name: last.name });
    else if (conv.source !== 'hub-run') doing = t('Running elsewhere');
    else doing = t('Thinking');
  } else if (run) {
    doing = run.needs
      ? t('Waiting for your reply: {needs}', { needs: run.needs })
      : run.state === 'failed'
        ? t('Stopped with an error{v0}', {
            v0: run.error ? t(': {error}', { error: run.error }) : '',
          })
        : run.state === 'stopped'
          ? t('Stopped')
          : t('This turn is done');
  }
  const start = live.turnAt ?? run?.started_at ?? null;
  const time = running && start ? elapsed(now - start) : '';
  const cost = run ? costLine(run.cost_usd, run.budget_usd) : '';
  const pending = run?.pending
    ? tn(
        run.pending,
        '1 message queued; sent when this turn ends',
        '{n} messages queued; sent when this turn ends',
      )
    : '';
  return { doing, time, cost, pending };
}

function useLive(wid: string, conv: Conversation) {
  const qc = useQueryClient();
  const [view, setView] = useState<ChatView | null>(() => ({
    items: [],
    state: conv.state,
    cost: null,
    skipping: false,
  }));
  const [live, setLive] = useState<LiveState>({ run: conv.run, turnAt: null, live: conv.live });
  const [status, setStatus] = useState<'open' | 'reconnecting' | 'closed'>('closed');
  useEffect(() => {
    const s = new ChatStream({
      url: `/api/v2/workspaces/${encodeURIComponent(wid)}/conversation/stream`,
      onEvents: (evs: StreamEvent[]) => {
        setView((v) => (v ? reduceAll(v, evs) : v));
        const st = [...evs].reverse().find((e) => e.event === 'state');
        if (st) {
          const d = st.data as {
            run?: ConversationRun | null;
            turn_at?: number | null;
            live?: boolean;
          };
          setLive({ run: d.run ?? null, turnAt: d.turn_at ?? null, live: !!d.live });
        }
        if (evs.some((e) => e.event === 'tool')) qc.invalidateQueries({ queryKey: ['approvals'] });
      },
      onStatus: setStatus,
    });
    s.start();
    return () => s.stop();
  }, [wid, qc]);
  return { view, live, status };
}

export type LiveChatProps = {
  wid: string;
  issueId?: string;
  conv: Conversation;
  /** A hub chat took the conversation over (a copy, or a CLI / Codex session resumed in place). */
  onOpenChat: (chatId: string) => void;
  /** New session for a session started elsewhere: a new hub chat in the same directory. */
  onNewChat: () => void;
};

/**
 * Chat of a run Agent Hub dispatched, or of a session started elsewhere: its conversation followed live (assistant
 * text, tool calls with results, a status line), with a composer that writes into the same conversation (a run:
 * the same run and session; a CLI / Codex session that is not running: resumed in place; Desktop: a copy).
 */
export function LiveChat({ wid, issueId = '', conv, onOpenChat, onNewChat }: LiveChatProps) {
  const m3 = useSkin() === 'material3';
  const toast = useToast();
  const qc = useQueryClient();
  const { view, live, status } = useLive(wid, conv);
  const comp = useComposer();
  const [sending, setSending] = useState(false);
  const [freshNext, setFreshNext] = useState(false);
  const [now, setNow] = useState(() => Date.now() / 1000);
  const running = view?.state === 'running';
  const run = live.run ?? conv.run;
  const approvals = usePendingApprovals(!!run && running && run.permission_mode === 'approve');
  const mine = (approvals.data ?? []).filter(
    (a) => !!run && a.run_id === run.id && a.state === 'pending',
  ) as ApprovalRow[];
  useEffect(() => {
    if (!running) return;
    const tv = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(tv);
  }, [running]);
  const msgs = useRef<HTMLDivElement>(null);
  const count = view?.items.length ?? 0;
  const lastItem = view?.items[count - 1];
  const lastLen = lastItem && lastItem.kind === 'assistant' ? lastItem.text.length : 0;
  const { atBottom, toBottom } = useStickToBottom(msgs, [count, lastLen, mine.length]);
  const fs = useChatFullscreen();

  const line = statusLine(view, conv, live, mine.length > 0, now);
  const isRun = conv.source === 'hub-run' && !!run;

  const send = async () => {
    const text = comp.text.trim();
    if (!text || sending) return;
    setSending(true);
    const images = comp.atts.map((a) => a.path);
    try {
      if (isRun) {
        if (freshNext) {
          await newRunSession(run!.id, text, images);
          setFreshNext(false);
          toast.show(t('New session started; continuing in the same workspace'), 'ok');
        } else {
          await sendToRun(run!.id, text, images);
          if (running) toast.show(t('Queued: sent in this session when this turn ends'), 'ok');
        }
        comp.clear();
        qc.invalidateQueries({ queryKey: conversationKey(wid) });
      } else {
        if (conv.executor === 'antigravity') return; // read-only: no composer is shown for it
        const r = await createChat({
          executor: conv.executor,
          wid,
          ...(issueId ? { issue_id: issueId } : {}),
          resume_session: conv.session_id,
          fork: conv.send !== 'resume',
        });
        await sendMessage(r.chat.id, text, images);
        comp.clear();
        onOpenChat(r.chat.id);
      }
    } catch (e) {
      toast.show(errMsg(e), 'error');
    } finally {
      setSending(false);
    }
  };
  const stop = async () => {
    if (!run) return;
    try {
      await stopRun(run.id);
      toast.show(t('Stopped'), 'ok');
    } catch (e) {
      toast.show(errMsg(e), 'error');
    }
  };

  const letter = profileLetter(conv.model || conv.executor || 'c');
  const hint = isRun
    ? freshNext
      ? t('The next message starts a new session in this workspace (same run)')
      : running
        ? t('Messages sent now are queued and sent in this session when this turn ends')
        : t('Continue this session (the same session, not a copy)')
    : conv.send === 'resume'
      ? t('Sending continues this conversation directly (the same session, not a copy)')
      : conv.source === 'desktop'
        ? t(
            'Sending continues a copy (--fork-session); the original Desktop conversation is not written to',
          )
        : t(
            'It is still running elsewhere: sending continues a copy, and the original is not written to',
          );
  return (
    <aside
      className={cx('chat', 'inline', 'livechat', fs.full && 'chat-full')}
      aria-label={t('Chat pane')}
    >
      <div className="ch">
        <AgentBadge
          name={`${conv.model} ${conv.executor}`}
          letter={letter}
          color={AV[letter] ?? '#9fadbc'}
        />
        <div className="tt">
          <b>{conv.title || t('Conversation')}</b>
          <span>
            {[SOURCE_LABEL[conv.source] ?? conv.source, EXECUTOR_LABEL[conv.executor], conv.model]
              .filter((x, i, all) => !!x && all.indexOf(x) === i)
              .join(' · ')}
          </span>
        </div>
        <span className="grow" />
        <FullscreenButton full={fs.full} onToggle={fs.toggle} />
        <Button
          variant={m3 ? 'text' : 'secondary'}
          icon="add_comment"
          onClick={() => (isRun ? setFreshNext((x) => !x) : onNewChat())}
        >
          {isRun && freshNext ? t('Continue the session') : t('New session')}
        </Button>
      </div>
      <div className="cfg livestat" role="status" aria-live="polite">
        {running ? (
          m3 ? (
            <md-circular-progress
              indeterminate
              style={{ '--md-circular-progress-size': '18px' } as React.CSSProperties}
            />
          ) : (
            <i className="pulse" />
          )
        ) : null}
        <b className="doing">
          {line.doing ||
            (conv.available ? t('Follow only (read-only)') : t('No conversation record yet'))}
        </b>
        {line.time ? <span className="sep">{line.time}</span> : null}
        {line.pending ? <span className="sep">{line.pending}</span> : null}
        {line.cost ? <span className="cost">{line.cost}</span> : null}
      </div>
      <div className="msgs" ref={msgs} aria-live="polite">
        {view && !view.items.length ? (
          <div className="msg sys">
            {conv.available
              ? t('Reading the conversation…')
              : t('This conversation has no record yet (it may still be queued or preparing).')}
          </div>
        ) : null}
        <Items items={view?.items ?? []} />
        {mine.map((a) => (
          <ApprovalBlock
            key={a.id}
            a={a}
            onDone={() => qc.invalidateQueries({ queryKey: ['approvals'] })}
          />
        ))}
        {status === 'reconnecting' ? (
          <div className="msg sys">{t('Connection lost; reconnecting…')}</div>
        ) : null}
        <JumpToLatest show={!atBottom} onClick={toBottom} />
      </div>
      {conv.send === 'none' ? (
        <div className="cfg readonly-note" role="note">
          {t('Read-only here. Continue in Antigravity.')}
        </div>
      ) : (
        <Composer
          c={comp}
          onSend={() => void send()}
          canSend={!sending && !!comp.text.trim() && (isRun || !!conv.session_id)}
          sendLabel={isRun && running && !freshNext ? t('Queue') : t('Send')}
          placeholder={
            running && isRun
              ? t('Continue… (sent when this turn ends, ⌘↵ to send)')
              : t('Continue… (⌘↵ to send, images can be pasted)')
          }
          hint={hint}
          extra={
            isRun && running ? (
              <Button icon="stop" onClick={() => void stop()}>
                {t('Stop')}
              </Button>
            ) : null
          }
        />
      )}
    </aside>
  );
}
