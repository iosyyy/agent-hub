'use client';

import { Button, cx, useSkin, useToast } from '@agent-hub/ui';
import type { Conversation, ConversationRun } from '@shared/types';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import { AgentBadge } from '@/components/AgentLogo';
import { stopRun } from '@/lib/api';
import { AV, profileLetter } from '@/lib/board';

import { errMsg } from '../workspace-tabs/http';
import type { ApprovalRow } from '../workspace-tabs/types';
import { costLine } from '../workspace-tabs/workspace';
import { ApprovalBlock, EXECUTOR_LABEL, Items } from './ChatPane';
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
  'hub-run': 'Agent Hub 派发',
  desktop: 'Claude Desktop',
  'claude-cli': 'Claude Code CLI',
  codex: 'Codex',
};

type LiveState = { run: ConversationRun | null; turnAt: number | null; live: boolean };

/** "2 分 05 秒" / "45 秒" / "1 小时 3 分". */
export function elapsed(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  if (s < 60) return `${s} 秒`;
  if (s < 3600) return `${Math.floor(s / 60)} 分 ${String(s % 60).padStart(2, '0')} 秒`;
  return `${Math.floor(s / 3600)} 小时 ${Math.floor((s % 3600) / 60)} 分`;
}

/**
 * The status line of a followed conversation: what the agent is doing now (正在思考 / 正在运行 <tool> / 等你批准),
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
    if (waitingApproval) doing = '等你批准';
    else if (run && (run.state === 'queued' || run.state === 'starting')) doing = run.state === 'queued' ? '排队中' : '正在准备';
    else if (last && last.kind === 'tool' && last.result === undefined) doing = `正在运行 ${last.name}`;
    else if (conv.source !== 'hub-run') doing = '在别处运行中';
    else doing = '正在思考';
  } else if (run) {
    doing = run.needs
      ? `等你回复：${run.needs}`
      : run.state === 'failed'
        ? `出错停下了${run.error ? `：${run.error}` : ''}`
        : run.state === 'stopped'
          ? '已停止'
          : '这一轮做完了';
  }
  const start = live.turnAt ?? run?.started_at ?? null;
  const time = running && start ? elapsed(now - start) : '';
  const cost = run ? costLine(run.cost_usd, run.budget_usd) : '';
  const pending = run?.pending ? `${run.pending} 条消息排队，这一轮结束后发出` : '';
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
          const d = st.data as { run?: ConversationRun | null; turn_at?: number | null; live?: boolean };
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
  /** 新开会话 for a session started elsewhere: a new hub chat in the same directory. */
  onNewChat: () => void;
};

/**
 * 聊天 of a run Agent Hub dispatched, or of a session started elsewhere: its conversation followed live (assistant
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
    const t = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(t);
  }, [running]);
  const msgs = useRef<HTMLDivElement>(null);
  const count = view?.items.length ?? 0;
  useEffect(() => {
    const el = msgs.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 200) el.scrollTop = el.scrollHeight;
  }, [count, mine.length]);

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
          toast.show('已新开会话，在同一个工作区里接着做', 'ok');
        } else {
          await sendToRun(run!.id, text, images);
          if (running) toast.show('已排队：这一轮结束后接着这个会话发出', 'ok');
        }
        comp.clear();
        qc.invalidateQueries({ queryKey: conversationKey(wid) });
      } else {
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
      toast.show('已停止', 'ok');
    } catch (e) {
      toast.show(errMsg(e), 'error');
    }
  };

  const letter = profileLetter(conv.model || conv.executor || 'c');
  const hint = isRun
    ? freshNext
      ? '下一条消息会在这个工作区新开一个会话（同一个运行）'
      : running
        ? '现在发的消息会排队，这一轮结束后接着这个会话发出'
        : '接着这个会话聊（同一个会话，不是复制）'
    : conv.send === 'resume'
      ? '发出后直接接着这个对话（同一个会话，不是复制）'
      : conv.source === 'desktop'
        ? '发出后会复制一份接着聊（--fork-session），Desktop 的原对话不会被写入'
        : '它还在别处运行：发出后会复制一份接着聊，原对话不会被写入';
  return (
    <aside className={cx('chat', 'inline', 'livechat')} aria-label="聊天栏">
      <div className="ch">
        <AgentBadge name={`${conv.model} ${conv.executor}`} letter={letter} color={AV[letter] ?? '#9fadbc'} />
        <div className="tt">
          <b>{conv.title || '对话'}</b>
          <span>
            {[SOURCE_LABEL[conv.source] ?? conv.source, EXECUTOR_LABEL[conv.executor], conv.model]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </div>
        <span className="grow" />
        <Button
          variant={m3 ? 'text' : 'secondary'}
          icon="add_comment"
          onClick={() => (isRun ? setFreshNext((x) => !x) : onNewChat())}
        >
          {isRun && freshNext ? '接着原会话' : '新开会话'}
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
        <b className="doing">{line.doing || (conv.available ? '只读跟随' : '还没有对话记录')}</b>
        {line.time ? <span className="sep">{line.time}</span> : null}
        {line.pending ? <span className="sep">{line.pending}</span> : null}
        {line.cost ? <span className="cost">{line.cost}</span> : null}
      </div>
      <div className="msgs" ref={msgs} aria-live="polite">
        {view && !view.items.length ? (
          <div className="msg sys">{conv.available ? '正在读对话记录…' : '这个对话还没有记录（可能还在排队或准备）。'}</div>
        ) : null}
        <Items items={view?.items ?? []} />
        {mine.map((a) => (
          <ApprovalBlock key={a.id} a={a} onDone={() => qc.invalidateQueries({ queryKey: ['approvals'] })} />
        ))}
        {status === 'reconnecting' ? <div className="msg sys">连接断了，正在重连…</div> : null}
      </div>
      <Composer
        c={comp}
        onSend={() => void send()}
        canSend={!sending && !!comp.text.trim() && (isRun || !!conv.session_id)}
        sendLabel={isRun && running && !freshNext ? '排队发送' : '发送'}
        placeholder={running && isRun ? '接着说…（这一轮结束后发出，⌘↵ 发送）' : '接着说…（⌘↵ 发送，可粘贴图片）'}
        hint={hint}
        extra={
          isRun && running ? (
            <Button icon="stop" onClick={() => void stop()}>
              停止
            </Button>
          ) : null
        }
      />
    </aside>
  );
}
