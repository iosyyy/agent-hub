'use client';

import type { Board, Issue, Workspace } from '@shared/types';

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
  desktop: 'Desktop 对话',
  'claude-cli': 'Claude Code CLI',
  codex: 'Codex',
  'hub-run': 'Agent Hub 派发',
  'hub-chat': '看板聊天',
  manual: '手动',
};
export const wsKind = (w: Workspace) => KIND[w.source] ?? w.source;

/** The heading for a workspace: its branch, else its worktree's last segment, else its title. */
export function wsName(w: Workspace): string {
  const wt = w.worktree || w.run?.worktree || '';
  return w.branch || w.run?.branch || wt.split('/').filter(Boolean).pop() || w.title || w.id;
}

export const money = (v: number | null | undefined) =>
  typeof v === 'number' && Number.isFinite(v) ? `$${Number.isInteger(v) ? v : v.toFixed(2)}` : '—';

/** "已花 $0.84 / 上限 $3", or "已花 $0.84 / 不限" for a run or chat without a budget cap. */
export function costLine(
  cost: number | null | undefined,
  budget: number | null | undefined,
): string {
  const lim = typeof budget === 'number' && budget > 0 ? ` / 上限 ${money(budget)}` : ' / 不限';
  return `已花 ${money(cost ?? 0)}${lim}`;
}

export const STATE_LABEL: Record<string, string> = {
  running: '在跑',
  starting: '启动中',
  queued: '排队中',
  done: '完成',
  failed: '失败',
  stopped: '已停止',
  waiting: '等你',
  idle: '空闲',
  none: '没启动',
  closed: '已关闭',
  error: '出错',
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
export function shortTime(t: number | string | null | undefined): string {
  if (t === null || t === undefined || t === '') return '';
  const d = typeof t === 'number' ? new Date(t * 1000) : new Date(t);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** "38 秒" / "20 分钟" / "3 小时" between two epoch seconds (end defaults to now). */
export function duration(
  start: number | null | undefined,
  end?: number | null,
  now = Date.now() / 1000,
): string {
  if (!start) return '';
  const s = Math.max(0, Math.round((end ?? now) - start));
  if (s < 60) return `${s} 秒`;
  if (s < 3600) return `${Math.round(s / 60)} 分钟`;
  return `${(s / 3600).toFixed(s < 36000 ? 1 : 0)} 小时`;
}

/** "402 MB" / "1.7 GB" from KB. */
export function sizeText(kb: number | null | undefined): string {
  if (kb === null || kb === undefined) return '—';
  if (kb < 1024) return `${kb} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${Math.round(mb)} MB`;
  return `${(mb / 1024).toFixed(1)} GB`;
}
