'use client';

import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import { wsKey } from '../changes/queries';
import { Note, StateBadge } from '../workspace-tabs/bits';
import { enc, errMsg, getJson } from '../workspace-tabs/http';
import type { WorkspaceTabProps } from '../workspace-tabs/registry';
import type { ProcessInfo } from '../workspace-tabs/types';
import { duration, useWorkspace } from '../workspace-tabs/workspace';

export const PROC_LABEL: Record<string, string> = {
  setup: '准备脚本',
  agent: 'agent',
  cleanup: '清理脚本',
  dev: 'dev 服务器',
};
const LIVE = new Set(['running', 'starting']);

/** "退出 0 · 38 秒" / "在跑 · 20 分钟" / "排队中". */
export function procMeta(p: ProcessInfo, now = Date.now() / 1000): string {
  if (LIVE.has(p.state)) return `在跑 · ${duration(p.started_at, null, now) || '刚开始'}`;
  const bits = [];
  if (p.exit !== null && p.exit !== undefined) bits.push(`退出 ${p.exit}`);
  else if (p.state === 'stopped') bits.push('已停止');
  else if (p.state === 'failed') bits.push('失败');
  const d = duration(p.started_at, p.ended_at, now);
  if (d) bits.push(d);
  return bits.join(' · ') || p.state;
}

/** 进程: the run's setup / agent / cleanup / dev processes and the selected one's log (docs/api-v3.md § I). */
export function ProcessesTab({ workspaceId: wid }: WorkspaceTabProps) {
  const { workspace } = useWorkspace(wid);
  const rid = workspace?.run?.id ?? '';
  const list = useQuery({
    queryKey: wsKey(wid, 'processes', rid),
    queryFn: async () =>
      (await getJson<{ processes: ProcessInfo[] }>(`/api/v2/runs/${enc(rid)}/processes?tail=0`))
        .processes,
    enabled: !!rid,
    retry: false,
    refetchInterval: 5000,
  });
  const procs = list.data ?? [];
  const [picked, setPicked] = useState('');
  const sel =
    procs.find((p) => p.id === picked) ?? procs.find((p) => p.kind === 'agent') ?? procs[0];
  const live = !!sel && LIVE.has(sel.state);
  const log = useQuery({
    queryKey: wsKey(wid, 'proc-log', sel?.id ?? ''),
    queryFn: () => getJson<{ log: string[] }>(`/api/v2/processes/${enc(sel!.id)}/log?tail=400`),
    enabled: !!sel,
    retry: false,
    refetchInterval: live ? 3000 : false,
  });
  const pre = useRef<HTMLPreElement>(null);
  const lines = log.data?.log ?? [];
  useEffect(() => {
    const el = pre.current;
    if (el && live) el.scrollTop = el.scrollHeight;
  }, [lines.length, live]);

  if (!rid) return <Note>只有 Agent Hub 派发的执行有进程列表。</Note>;
  if (list.isLoading) return <Note>正在读进程…</Note>;
  if (list.error) return <Note error>读不到进程：{errMsg(list.error)}</Note>;
  if (!procs.length) return <Note>这次运行还没有进程（可能还在排队）。</Note>;
  return (
    <div className="procs">
      <div className="plist" role="listbox" aria-label="进程">
        {procs.map((p) => (
          <button
            key={p.id}
            type="button"
            role="option"
            aria-selected={p.id === sel?.id}
            className={p.id === sel?.id ? 'pitem on' : 'pitem'}
            onClick={() => setPicked(p.id)}
          >
            <span className="h">
              <b>{PROC_LABEL[p.kind] ?? p.kind}</b>
              <span className="grow" />
              <StateBadge state={p.state} />
            </span>
            <span className="m">{procMeta(p)}</span>
          </button>
        ))}
      </div>
      {sel ? (
        <div className="plog">
          <div className="h">
            <b>{PROC_LABEL[sel.kind] ?? sel.kind}</b>
            <StateBadge state={sel.state} />
            <span className="grow" />
            <span className="why">
              {live ? '在跑时每 3 秒刷新' : '已结束'}
              {sel.kind === 'agent' ? ' · 只显示摘要，不含工具原始输出' : ''}
            </span>
          </div>
          <pre ref={pre}>
            {log.isLoading
              ? '正在读日志…'
              : log.error
                ? `读不到日志：${errMsg(log.error)}`
                : lines.length
                  ? lines.join('\n')
                  : '（还没有输出）'}
          </pre>
        </div>
      ) : null}
    </div>
  );
}
