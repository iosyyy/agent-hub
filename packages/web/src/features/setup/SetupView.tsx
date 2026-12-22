'use client';

import './setup.css';

import { Button, Dialog, useSkin, useToast } from '@agent-hub/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import { AgentLogo } from '@/components/AgentLogo';
import { t } from '@/i18n';

import { errMsg, getJson, post } from '../workspace-tabs/http';
import {
  AGENT_NAME,
  changeText,
  groupLabel,
  howSteps,
  rowDetail,
  rowLabel,
  type SetupAgent,
  type SetupInstallReply,
  type SetupRow,
  type SetupStatus,
  STATE_GLYPH,
  stateText,
  summaryText,
} from './setup';

export const SETUP_KEY = ['setup'] as const;

/**
 * GET /api/v2/setup, shared by the page and the board's first-run banner. `once` (the banner) asks a single time per
 * page load instead of again whenever the window gets focus.
 */
export function useSetup(enabled = true, once = false) {
  return useQuery({
    queryKey: SETUP_KEY,
    queryFn: () => getJson<SetupStatus>('/api/v2/setup'),
    retry: false,
    enabled,
    staleTime: once ? Infinity : 30_000,
    refetchOnWindowFocus: !once,
  });
}

type CheckReply = { ok: true; check: { ok: boolean; ms: number; note: string } };

/** "How": the steps only the user can do, in a small popover under the button. Esc or a click outside closes it. */
function How({ row }: { row: SetupRow }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const how = howSteps(row);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
      box.current?.querySelector<HTMLElement>('button, md-outlined-button')?.focus();
    };
    const down = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', key, true);
    document.addEventListener('mousedown', down);
    return () => {
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('mousedown', down);
    };
  }, [open]);
  if (!how.steps.length) return null;
  return (
    <span className="stp-howbox" ref={box}>
      <Button onClick={() => setOpen((o) => !o)} expanded={open} title={how.title}>
        {t('How')}
      </Button>
      {open ? (
        <div className="stp-how" role="dialog" aria-label={how.title}>
          <b>{how.title}</b>
          <ol>
            {how.steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        </div>
      ) : null}
    </span>
  );
}

/** /setup (design T2): hub agents check and hub doctor as a page. Nothing is installed without a click. */
export function SetupView() {
  const m3 = useSkin() === 'material3';
  const toast = useToast();
  const qc = useQueryClient();
  const q = useSetup();
  const s = q.data;
  const now = s?.now ?? 0;
  const [plan, setPlan] = useState<SetupInstallReply | null>(null);
  const fail = (e: unknown) => toast.show(errMsg(e), 'error');

  const recheck = useMutation({
    mutationFn: () => getJson<SetupStatus>('/api/v2/setup?fresh=1'),
    onSuccess: (d) => qc.setQueryData(SETUP_KEY, d),
    onError: fail,
  });
  const dry = useMutation({
    mutationFn: (agent: SetupAgent) =>
      post<SetupInstallReply>('/api/v2/setup/install', { agent, dry_run: true }),
    onSuccess: setPlan,
    onError: fail,
  });
  const install = useMutation({
    mutationFn: (agent: SetupAgent) =>
      post<SetupInstallReply>('/api/v2/setup/install', { agent, dry_run: false }),
    onSuccess: (r) => {
      setPlan(null);
      // a step the installer could not do (the claude CLI refusing `mcp add`) is said, not hidden behind "Installed"
      if (r.failed?.length) toast.show(r.failed[0]!, 'error');
      else toast.show(t('Installed'), 'ok');
      recheck.mutate();
    },
    onError: fail,
  });
  const test = useMutation({
    mutationFn: (name: string) => post<CheckReply>(`/api/v2/executors/${encodeURIComponent(name)}/check`, {}),
    onSuccess: (r, name) => {
      toast.show(
        r.check.ok
          ? t('{name} works ({v1} s)', { name, v1: (r.check.ms / 1000).toFixed(1) })
          : t('{name} failed: {note}', { name, note: r.check.note }),
        r.check.ok ? 'ok' : 'error',
      );
      recheck.mutate();
    },
    onError: fail,
  });

  const action = (r: SetupRow) => {
    if (r.action === 'install' && r.agent) {
      const busy = dry.isPending && dry.variables === r.agent;
      return (
        <Button variant="primary" disabled={busy} onClick={() => dry.mutate(r.agent!)}>
          {t('Install')}
        </Button>
      );
    }
    if (r.action === 'test' && r.executor) {
      const busy = test.isPending && test.variables === r.executor;
      return (
        <Button disabled={busy} onClick={() => test.mutate(r.executor!)}>
          {busy ? t('Testing…') : t('Test')}
        </Button>
      );
    }
    return r.action === 'how' ? <How row={r} /> : null;
  };

  return (
    <div className="stp">
      <div className="stp-head">
        <h1>{t('Setup check')}</h1>
        {s ? <span className="stp-sum">{summaryText(s)}</span> : null}
        <span className="stp-grow" />
        <Button icon="refresh" disabled={recheck.isPending || q.isLoading} onClick={() => recheck.mutate()}>
          {m3 ? null : <span aria-hidden="true">↻ </span>}
          {recheck.isPending ? t('Checking…') : t('Check again')}
        </Button>
      </div>
      <p className="stp-sub">
        {t('Agents need the hooks and MCP to report status, file and name themselves')}
      </p>
      {q.isLoading ? <div className="stp-note">{t('Checking…')}</div> : null}
      {q.error ? (
        <div className="stp-note" role="alert">
          {t('Couldn\'t check the setup: ')}
          {errMsg(q.error)}
        </div>
      ) : null}
      {(s?.groups ?? []).map((g) => (
        <section className="stp-card" key={g.id} aria-label={groupLabel(g)}>
          <h2>
            {g.vendor ? <AgentLogo vendor={g.vendor} size={22} /> : null}
            {groupLabel(g)}
          </h2>
          {g.rows.map((r) => (
            <div className="stp-row" key={r.id} data-row={r.id} data-state={r.state}>
              <b className="stp-name">{rowLabel(r)}</b>
              <span className="stp-detail" title={r.version}>
                {rowDetail(r, now)}
              </span>
              <span className={`stp-state ${r.state}`}>
                <span aria-hidden="true">{STATE_GLYPH[r.state]}</span> {stateText(r)}
              </span>
              <span className="stp-act">{action(r)}</span>
            </div>
          ))}
        </section>
      ))}
      <Dialog
        open={!!plan}
        onClose={() => setPlan(null)}
        title={plan ? t('Install for {name}?', { name: AGENT_NAME[plan.agent] }) : ''}
        actions={
          <>
            <Button variant={m3 ? 'text' : 'secondary'} onClick={() => setPlan(null)}>
              {t('Cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={install.isPending}
              onClick={() => plan && install.mutate(plan.agent)}
            >
              {t('Install')}
            </Button>
          </>
        }
      >
        <div className="hint stp-dlg-hint">
          {t('These files change. A backup is kept next to each')}
        </div>
        <ul className="stp-files">
          {(plan?.files ?? []).map((f) => (
            <li key={f.path} data-change={f.change}>
              <span className="mono">{f.path}</span>
              <span>{changeText(f)}</span>
            </li>
          ))}
        </ul>
        {plan?.commands.length ? (
          <div className="stp-cmds">
            <span>{t('Also runs')}</span>
            {plan.commands.map((c) => (
              <code className="mono" key={c}>
                {c}
              </code>
            ))}
          </div>
        ) : null}
        {plan?.notes.length ? (
          <ul className="stp-notes">
            {plan.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        ) : null}
      </Dialog>
    </div>
  );
}
