'use client';

import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import { t } from '@/i18n';

import { wsKey } from '../changes/queries';
import { Note, StateBadge } from '../workspace-tabs/bits';
import { enc, errMsg, getJson } from '../workspace-tabs/http';
import type { WorkspaceTabProps } from '../workspace-tabs/registry';
import type { ProcessInfo } from '../workspace-tabs/types';
import { duration, useWorkspace } from '../workspace-tabs/workspace';

export const PROC_LABEL: Record<string, string> = {
  get setup() {
    return t('Setup script');
  },
  agent: 'agent',
  get cleanup() {
    return t('Cleanup script');
  },
  get dev() {
    return t('dev server');
  },
};
const LIVE = new Set(['running', 'starting']);

/** "exit 0 · 38 s" / "running · 20 min" / "queued". */
export function procMeta(p: ProcessInfo, now = Date.now() / 1000): string {
  if (LIVE.has(p.state))
    return t('Running · {v0}', { v0: duration(p.started_at, null, now) || t('just started') });
  const bits = [];
  if (p.exit !== null && p.exit !== undefined) bits.push(t('Exited {exit}', { exit: p.exit }));
  else if (p.state === 'stopped') bits.push(t('Stopped'));
  else if (p.state === 'failed') bits.push(t('Failed'));
  const d = duration(p.started_at, p.ended_at, now);
  if (d) bits.push(d);
  return bits.join(' · ') || p.state;
}

/** Processes: the run's setup / agent / cleanup / dev processes and the selected one's log (docs/api-v3.md § I). */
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

  if (!rid) return <Note>{t('Only runs dispatched by Agent Hub have a process list.')}</Note>;
  if (list.isLoading) return <Note>{t('Reading processes…')}</Note>;
  if (list.error)
    return (
      <Note error>
        {t('Cannot read processes: ')}
        {errMsg(list.error)}
      </Note>
    );
  if (!procs.length)
    return <Note>{t('This run has no process yet (it may still be queued).')}</Note>;
  return (
    <div className="procs">
      <div className="plist" role="listbox" aria-label={t('Processes')}>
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
              {live ? t('Refreshes every 3 seconds while running') : t('Finished')}
              {sel.kind === 'agent' ? t(' · summary only, no raw tool output') : ''}
            </span>
          </div>
          <pre ref={pre}>
            {log.isLoading
              ? t('Reading the log…')
              : log.error
                ? t('Cannot read the log: {v0}', { v0: errMsg(log.error) })
                : lines.length
                  ? lines.join('\n')
                  : t('(no output yet)')}
          </pre>
        </div>
      ) : null}
    </div>
  );
}
