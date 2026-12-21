'use client';

import { Button, useToast } from '@agent-hub/ui';
import { Segmented } from '@agent-hub/ui/components/Segmented';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { t } from '@/i18n';

import { wsKey } from '../changes/queries';
import { Note, StateBadge } from '../workspace-tabs/bits';
import { enc, errMsg, getJson, post } from '../workspace-tabs/http';
import type { WorkspaceTabProps } from '../workspace-tabs/registry';
import type { DevInfo, RepoSetting } from '../workspace-tabs/types';
import { useWorkspace } from '../workspace-tabs/workspace';

export const DEVICES = [
  {
    id: 'desk',
    get label() {
      return t('Desktop');
    },
    icon: 'desktop_windows',
    width: '100%',
  },
  {
    id: 'tab',
    get label() {
      return t('Tablet 768');
    },
    icon: 'tablet',
    width: '768px',
  },
  {
    id: 'phone',
    get label() {
      return t('Phone 390');
    },
    icon: 'smartphone',
    width: '390px',
  },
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
  if (!raw) return { src: '', why: t('The server gave no preview address') };
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { src: '', why: t('The preview address is not a full http address ({raw})', { raw }) };
  }
  if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(u.hostname) || !u.port) {
    return {
      src: '',
      why: t(
        'The preview address can only be http://127.0.0.1:port or http://localhost:port on this machine (now {raw})',
        { raw },
      ),
    };
  }
  if (u.origin === appOrigin)
    return {
      src: '',
      why: t(
        'The preview address has the same origin as the board ({origin}), so it is not framed, for safety',
        { origin: u.origin },
      ),
    };
  return { src: u.href };
}

/** "dev script: pnpm dev · port variable FRONTEND_PORT" (what Start will run). */
export function devHint(r: RepoSetting | undefined): string {
  if (!r) return t('Not started yet');
  if (!r.dev_script)
    return t('Repo {name} has no dev script (it can only be set in config.json)', { name: r.name });
  return t('dev script: {dev_script}{v1}', {
    dev_script: r.dev_script,
    v1:
      r.dev_port_env && r.dev_port_env !== 'PORT'
        ? t(' · port variable {dev_port_env}', { dev_port_env: r.dev_port_env })
        : '',
  });
}

/** Preview: start / stop the repo's dev script in this workspace and show it at desktop / tablet / phone width (§ I). */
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
      toast.show(
        what === 'start' ? t('The dev server is starting') : t('The dev server stopped'),
        'ok',
      );
      qc.invalidateQueries({ queryKey: wsKey(wid, 'processes') });
    },
    onError: (e) => toast.show(errMsg(e), 'error'),
  });
  if (dev.isLoading) return <Note>{t('Reading the dev server status…')}</Note>;
  if (dev.error)
    return (
      <Note error>
        {t('Cannot read the dev server status: ')}
        {errMsg(dev.error)}
      </Note>
    );
  const d = dev.data!;
  const on = d.state === 'running';
  const busy = d.state === 'starting' || act.isPending;
  const { src, why } = checkPreview(d, typeof window === 'undefined' ? '' : window.location.origin);
  const width = DEVICES.find((x) => x.id === device)!.width;
  const start = (
    <Button variant="primary" icon="play_arrow" onClick={() => act.mutate('start')} disabled={busy}>
      {d.state === 'starting' ? t('Starting…') : t('Start the dev server')}
    </Button>
  );
  return (
    <div className="pv">
      <div className="pvbar">
        <StateBadge
          state={d.state === 'none' ? 'stopped' : d.state}
          label={d.state === 'none' ? t('Not running') : undefined}
        />
        <span className="url">
          {on || d.state === 'starting'
            ? d.url || ''
            : d.error
              ? t('Last failure: {error}', { error: d.error })
              : devHint(repoQ.data)}
        </span>
        <Segmented
          label={t('Preview width')}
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
                {t('Open in a new window')}
              </Button>
            ) : null}
            <Button
              variant="danger"
              icon="stop"
              onClick={() => act.mutate('stop')}
              disabled={act.isPending}
            >
              {t('Stop')}
            </Button>
          </>
        ) : (
          start
        )}
      </div>
      <div className="pvframe">
        {on && src ? (
          <iframe title={t('dev preview')} src={src} style={{ width }} sandbox={SANDBOX} />
        ) : on ? (
          <div className="pvempty" role="alert">
            <h3>{t('The dev server is running, but its preview address is not shown here')}</h3>
            <div>{why}</div>
          </div>
        ) : (
          <div className="pvempty">
            <h3>
              {d.state === 'starting'
                ? t('The dev server is starting up')
                : d.state === 'failed'
                  ? t('The dev server did not start')
                  : t('The dev server is not running')}
            </h3>
            <div>
              {d.state === 'failed' && d.error
                ? d.error
                : t('Once started, the page shows here; the port is opened on 127.0.0.1 only.')}
            </div>
            {start}
          </div>
        )}
      </div>
    </div>
  );
}
