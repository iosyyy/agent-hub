'use client';

import { Button, useToast } from '@agent-hub/ui';
import { Segmented } from '@agent-hub/ui/components/Segmented';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { wsKey } from '../changes/queries';
import { Note, StateBadge } from '../workspace-tabs/bits';
import { enc, errMsg, getJson, post } from '../workspace-tabs/http';
import type { WorkspaceTabProps } from '../workspace-tabs/registry';
import type { DevInfo, RepoSetting } from '../workspace-tabs/types';
import { useWorkspace } from '../workspace-tabs/workspace';

export const DEVICES = [
  { id: 'desk', label: '桌面', icon: 'desktop_windows', width: '100%' },
  { id: 'tab', label: '平板 768', icon: 'tablet', width: '768px' },
  { id: 'phone', label: '手机 390', icon: 'smartphone', width: '390px' },
] as const;
export type DeviceId = (typeof DEVICES)[number]['id'];

export const SANDBOX = 'allow-scripts allow-forms allow-popups allow-same-origin';

/**
 * What the iframe may show: the live-proxy URL (framable) when there is one, else the dev server itself — only an
 * absolute http://127.0.0.1:<port> or http://localhost:<port> URL whose origin is not the board's own (a framed page
 * from the board's origin could use the board's API). Anything else: no frame, and `why` says so.
 */
export function checkPreview(
  d: DevInfo | undefined,
  appOrigin: string,
): { src: string; why?: string } {
  const raw = d?.preview_url || d?.url || '';
  if (!raw) return { src: '', why: '服务器没给预览地址' };
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { src: '', why: `预览地址不是完整的 http 地址（${raw}）` };
  }
  if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(u.hostname) || !u.port) {
    return {
      src: '',
      why: `预览地址只能是本机的 http://127.0.0.1:端口 或 http://localhost:端口（现在是 ${raw}）`,
    };
  }
  if (u.origin === appOrigin)
    return { src: '', why: `预览地址和看板同源（${u.origin}），为了安全不放进框里` };
  return { src: u.href };
}

/** "dev 脚本：pnpm dev · 端口变量 FRONTEND_PORT" (what 启动 will run). */
export function devHint(r: RepoSetting | undefined): string {
  if (!r) return '还没启动';
  if (!r.dev_script) return `仓库 ${r.name} 没设 dev 脚本（只能在 config.json 里设）`;
  return `dev 脚本：${r.dev_script}${r.dev_port_env && r.dev_port_env !== 'PORT' ? ` · 端口变量 ${r.dev_port_env}` : ''}`;
}

/** 预览: start / stop the repo's dev script in this workspace and show it at desktop / tablet / phone width (§ I). */
export function PreviewTab({ workspaceId: wid }: WorkspaceTabProps) {
  const toast = useToast();
  const qc = useQueryClient();
  const [device, setDevice] = useState<DeviceId>('desk');
  const { workspace, issue } = useWorkspace(wid);
  const repo = String((workspace as Record<string, unknown> | null)?.repo || issue?.repo || '');
  const repoQ = useQuery({
    queryKey: ['repo', repo],
    queryFn: () => getJson<RepoSetting>(`/api/v2/repos/${enc(repo)}`),
    enabled: !!repo,
    retry: false,
    staleTime: 60_000,
  });
  const dev = useQuery({
    queryKey: wsKey(wid, 'dev'),
    queryFn: async () =>
      (await getJson<{ dev: DevInfo }>(`/api/v2/workspaces/${enc(wid)}/dev`)).dev,
    retry: false,
    refetchInterval: (q) => (q.state.data?.state === 'starting' ? 1000 : 10_000),
  });
  const act = useMutation({
    mutationFn: (what: 'start' | 'stop') =>
      post<{ dev: DevInfo }>(`/api/v2/workspaces/${enc(wid)}/dev/${what}`),
    onSuccess: (r, what) => {
      qc.setQueryData(wsKey(wid, 'dev'), r.dev);
      toast.show(what === 'start' ? 'dev 服务器在启动' : 'dev 服务器已停止', 'ok');
      qc.invalidateQueries({ queryKey: wsKey(wid, 'processes') });
    },
    onError: (e) => toast.show(errMsg(e), 'error'),
  });
  if (dev.isLoading) return <Note>正在读 dev 服务器状态…</Note>;
  if (dev.error) return <Note error>读不到 dev 服务器状态：{errMsg(dev.error)}</Note>;
  const d = dev.data!;
  const on = d.state === 'running';
  const busy = d.state === 'starting' || act.isPending;
  const { src, why } = checkPreview(d, typeof window === 'undefined' ? '' : window.location.origin);
  const width = DEVICES.find((x) => x.id === device)!.width;
  const start = (
    <Button variant="primary" icon="play_arrow" onClick={() => act.mutate('start')} disabled={busy}>
      {d.state === 'starting' ? '正在启动…' : '启动 dev 服务器'}
    </Button>
  );
  return (
    <div className="pv">
      <div className="pvbar">
        <StateBadge
          state={d.state === 'none' ? 'stopped' : d.state}
          label={d.state === 'none' ? '没在跑' : undefined}
        />
        <span className="url">
          {on || d.state === 'starting'
            ? d.url || ''
            : d.error
              ? `上次失败：${d.error}`
              : devHint(repoQ.data)}
        </span>
        <Segmented
          label="预览宽度"
          small
          value={device}
          onChange={(v) => setDevice(v as DeviceId)}
          disabled={!on}
          items={DEVICES.map(({ id, label, icon }) => ({ id, label, icon }))}
        />
        {on ? (
          <>
            {src ? (
              <Button icon="open_in_new" href={src} target="_blank">
                新窗口打开
              </Button>
            ) : null}
            <Button
              variant="danger"
              icon="stop"
              onClick={() => act.mutate('stop')}
              disabled={act.isPending}
            >
              停止
            </Button>
          </>
        ) : (
          start
        )}
      </div>
      <div className="pvframe">
        {on && src ? (
          <iframe title="dev 预览" src={src} style={{ width }} sandbox={SANDBOX} />
        ) : on ? (
          <div className="pvempty" role="alert">
            <h3>dev 服务器在跑，但预览地址不在这里显示</h3>
            <div>{why}</div>
          </div>
        ) : (
          <div className="pvempty">
            <h3>
              {d.state === 'starting'
                ? 'dev 服务器正在启动'
                : d.state === 'failed'
                  ? 'dev 服务器没起来'
                  : 'dev 服务器没在跑'}
            </h3>
            <div>
              {d.state === 'failed' && d.error
                ? d.error
                : '启动后在这里显示页面；端口只开在 127.0.0.1。'}
            </div>
            {start}
          </div>
        )}
      </div>
    </div>
  );
}
