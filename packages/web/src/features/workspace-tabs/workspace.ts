'use client';

import type { Board, Issue, Workspace } from '@shared/types';

import { t } from '@/i18n';
import { useBoard } from '@/lib/queries';

export type WsRecord = Record<string, unknown>;

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** The workspace has a directory the server can resolve to a git checkout (worktree, cwd, or its run's worktree). */
export function hasDir(w: WsRecord): boolean {
  const run = (w.run && typeof w.run === 'object' ? w.run : {}) as WsRecord;
  return !!(str(w.worktree) || str(w.cwd) || str(run.worktree));
}

/** An Agent Hub run (dispatch): processes and new-session apply. */
export function isHubRun(w: WsRecord): boolean {
  return !!(w.run && typeof w.run === 'object' && str((w.run as WsRecord).id));
}

export function findWorkspace(
  board: Board | undefined,
  wid: string,
): { issue: Issue | null; workspace: Workspace | null } {
  for (const issue of board?.issues ?? []) {
    const workspace = issue.workspaces.find((w) => w.id === wid);
    if (workspace) return { issue, workspace };
  }
  return { issue: null, workspace: null };
}

export function useWorkspace(wid: string) {
  const { data, isLoading } = useBoard();
  const found = findWorkspace(data?.board, wid);
  return { ...found, board: data?.board, loading: isLoading && !data, fixture: !!data?.fixture };
}

const KIND: Record<string, string> = {
  get desktop() {
    return t('Desktop conversation');
  },
  'claude-cli': 'Claude Code CLI',
  codex: 'Codex',
  get 'hub-run'() {
    return t('Agent Hub dispatch');
  },
  get 'hub-chat'() {
    return t('Board chat');
  },
  get manual() {
    return t('Manual');
  },
};
export const wsKind = (w: Workspace) => KIND[w.source] ?? w.source;

/** The heading for a workspace: its branch, else its worktree's last segment, else its title. */
export function wsName(w: Workspace): string {
  const wt = w.worktree || w.run?.worktree || '';
  return w.branch || w.run?.branch || wt.split('/').filter(Boolean).pop() || w.title || w.id;
}

export const money = (v: number | null | undefined) =>
  typeof v === 'number' && Number.isFinite(v) ? `$${Number.isInteger(v) ? v : v.toFixed(2)}` : '—';

/** "Spent $0.84 / cap $3", or "Spent $0.84 / no cap" for a run or chat without a budget cap. */
export function costLine(
  cost: number | null | undefined,
  budget: number | null | undefined,
): string {
  const lim =
    typeof budget === 'number' && budget > 0
      ? t(' / cap {v0}', { v0: money(budget) })
      : t(' / no cap');
  return t('Spent {v0}{lim}', { v0: money(cost ?? 0), lim });
}

export const STATE_LABEL: Record<string, string> = {
  get running() {
    return t('Active');
  },
  get starting() {
    return t('Starting');
  },
  get queued() {
    return t('Queued');
  },
  get done() {
    return t('Complete');
  },
  get failed() {
    return t('Failed');
  },
  get stopped() {
    return t('Stopped');
  },
  get waiting() {
    return t('Waiting on you');
  },
  get idle() {
    return t('Idle');
  },
  get none() {
    return t('Not started');
  },
  get closed() {
    return t('Closed');
  },
  get error() {
    return t('Errored');
  },
};
export type Tone = 'green' | 'yellow' | 'red' | 'grey' | 'blue';
export const STATE_TONE: Record<string, Tone> = {
  running: 'green',
  starting: 'yellow',
  queued: 'yellow',
  waiting: 'yellow',
  done: 'grey',
  stopped: 'grey',
  none: 'grey',
  idle: 'grey',
  closed: 'grey',
  failed: 'red',
  error: 'red',
};

export function toneVar(tone: Tone, m3: boolean): string {
  if (m3) {
    return {
      green: 'var(--md-sys-color-primary)',
      yellow: 'var(--md-sys-color-warning)',
      red: 'var(--md-sys-color-error)',
      grey: 'var(--md-sys-color-outline)',
      blue: 'var(--md-sys-color-tertiary)',
    }[tone];
  }
  return {
    green: 'var(--green)',
    yellow: 'var(--yellow)',
    red: 'var(--red)',
    grey: 'var(--ter)',
    blue: 'var(--blue)',
  }[tone];
}

/** "12-19 23:02" in local time from epoch seconds or an ISO string. */
export function shortTime(tv: number | string | null | undefined): string {
  if (tv === null || tv === undefined || tv === '') return '';
  const d = typeof tv === 'number' ? new Date(tv * 1000) : new Date(tv);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** "38 s" / "20 min" / "3 h" between two epoch seconds (end defaults to now). */
export function duration(
  start: number | null | undefined,
  end?: number | null,
  now = Date.now() / 1000,
): string {
  if (!start) return '';
  const s = Math.max(0, Math.round((end ?? now) - start));
  if (s < 60) return t('{s} s', { s });
  if (s < 3600) return t('{v0} min', { v0: Math.round(s / 60) });
  return t('{v0} h', { v0: (s / 3600).toFixed(s < 36000 ? 1 : 0) });
}

/** "402 MB" / "1.7 GB" from KB. */
export function sizeText(kb: number | null | undefined): string {
  if (kb === null || kb === undefined) return '—';
  if (kb < 1024) return `${kb} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${Math.round(mb)} MB`;
  return `${(mb / 1024).toFixed(1)} GB`;
}
