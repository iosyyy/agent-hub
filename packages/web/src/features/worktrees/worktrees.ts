// Pure helpers for the worktrees page (docs/api-v3.md § I).
import { t, tn } from '@/i18n';

import { sizeText } from '../workspace-tabs/workspace';
import type { CleanupReply, Maker, SkippedRow, WorktreeRow, WorktreeState } from './types';

export type Filter = 'all' | 'cleanable' | 'dirty' | 'in_use';
export const FILTERS: readonly Filter[] = ['all', 'cleanable', 'dirty', 'in_use'];

export function filterLabel(f: Filter): string {
  if (f === 'all') return t('All');
  return stateLabel({ state: f, reason: '' });
}

export function makerLabel(m: Maker): string {
  if (m === 'hub') return 'Agent Hub';
  if (m === 'claude') return 'Claude';
  if (m === 'antigravity') return 'Antigravity';
  if (m === 'codex') return 'Codex';
  return t('Other');
}

/** The state column's words. */
export function stateLabel(w: Pick<WorktreeRow, 'state' | 'reason'>): string {
  switch (w.state) {
    case 'cleanable':
      return t('Can clean up');
    case 'dirty':
      return t('Has uncommitted changes');
    case 'unpushed':
      return t('Has unpushed commits');
    case 'in_use':
      return t('In use');
    default:
      if (w.reason === 'task_open') return t('Task open');
      if (w.reason === 'recent') return t('Under 7 days');
      return t('Not checked');
  }
}

/** The longer sentence behind a state (tooltip, and the reason in the clean-up dialog). */
export function stateHint(
  w: Pick<WorktreeRow, 'state' | 'reason' | 'dirty' | 'unpushed' | 'note'>,
): string {
  switch (w.state) {
    case 'cleanable':
      return t('Nothing uncommitted or unpushed. Its branch stays');
    case 'dirty':
      return tn(w.dirty ?? 0, '{n} file not committed', '{n} files not committed');
    case 'unpushed':
      return tn(
        w.unpushed ?? 0,
        '{n} commit on no remote or default branch',
        '{n} commits on no remote or default branch',
      );
    case 'in_use':
      if (w.reason === 'hub') return t('Agent Hub itself runs from here');
      if (w.reason === 'session') return t('A session is working in it');
      if (w.reason === 'locked') return t('Locked by git');
      return t('A process is running in it');
    default:
      if (w.reason === 'task_open') return t("Its task isn't done yet");
      if (w.reason === 'recent') return t('No task, and touched in the last 7 days');
      return w.note
        ? t("git couldn't check it: {note}", { note: w.note })
        : t("git couldn't check it");
  }
}

/** Why the clean-up left a path. */
export function skipReason(w: SkippedRow): string {
  if (w.why === 'gone') return t('No longer a worktree');
  if (w.why === 'failed')
    return w.note ? t('git refused: {note}', { note: w.note }) : t('git refused');
  return `${stateLabel(w)} · ${stateHint(w)}`;
}

export const STATE_TONE: Record<WorktreeState, 'green' | 'yellow' | 'blue' | 'grey'> = {
  cleanable: 'green',
  dirty: 'yellow',
  unpushed: 'yellow',
  in_use: 'blue',
  keep: 'grey',
};

export type Summary = {
  count: number;
  kb: number;
  /** Some sizes are still being measured: totals are a lower bound. */
  partial: boolean;
  cleanableKb: number;
  makers: Record<Maker, number>;
  filters: Record<Filter, number>;
};

export function summary(rows: WorktreeRow[]): Summary {
  const makers: Record<Maker, number> = { hub: 0, claude: 0, antigravity: 0, codex: 0, other: 0 };
  const filters: Record<Filter, number> = { all: rows.length, cleanable: 0, dirty: 0, in_use: 0 };
  let kb = 0;
  let cleanableKb = 0;
  let partial = false;
  for (const w of rows) {
    makers[w.maker] = (makers[w.maker] ?? 0) + 1;
    if (w.state === 'cleanable' || w.state === 'dirty' || w.state === 'in_use')
      filters[w.state] += 1;
    kb += w.size_kb ?? 0;
    if (w.state === 'cleanable') cleanableKb += w.size_kb ?? 0;
    if (w.size_pending) partial = true;
  }
  return { count: rows.length, kb, partial, cleanableKb, makers, filters };
}

/** The rows of a filter, the ones that can be cleaned up first (the server's order otherwise). */
export function shown(rows: WorktreeRow[], f: Filter): WorktreeRow[] {
  if (f !== 'all') return rows.filter((w) => w.state === f);
  const can = (w: WorktreeRow) => w.state === 'cleanable';
  return [...rows.filter(can), ...rows.filter((w) => !can(w))];
}

/** Clean-up requests go in batches: every path is checked again on the server, and a hundred of them in one request
 *  would leave the page without a sign of life for minutes. */
export const BATCH = 10;
export async function inBatches(
  paths: string[],
  send: (paths: string[]) => Promise<CleanupReply>,
  onDone: (n: number) => void,
): Promise<CleanupReply> {
  let sum: CleanupReply | null = null;
  for (let i = 0; i < paths.length; i += BATCH) {
    const r = await send(paths.slice(i, i + BATCH));
    sum = sum
      ? {
          ...r,
          would_remove: [...sum.would_remove, ...r.would_remove],
          removed: [...sum.removed, ...r.removed],
          skipped: [...sum.skipped, ...r.skipped],
          freed_kb: sum.freed_kb + r.freed_kb,
        }
      : r;
    onDone(Math.min(i + BATCH, paths.length));
  }
  return sum!;
}

/** "1.9 GB"; "…" while it is being measured; "—" when it could not be. */
export function rowSize(w: Pick<WorktreeRow, 'size_kb' | 'size_pending'>): string {
  if (w.size_kb === null || w.size_kb === undefined) return w.size_pending ? '…' : '—';
  return sizeText(w.size_kb);
}

/** A total: "38.4 GB", with "+" while some sizes are still being measured. */
export const totalSize = (kb: number, partial: boolean): string =>
  `${sizeText(kb)}${partial ? '+' : ''}`;

/** The path split for a middle ellipsis: the head shrinks, the last segment always shows. */
export function splitPath(short: string): [string, string] {
  const i = short.replace(/\/+$/, '').lastIndexOf('/');
  return i <= 0 ? ['', short] : [short.slice(0, i), short.slice(i)];
}

/** "Claude · HUB-1"; the maker alone when no task works in it. */
export const whoText = (w: Pick<WorktreeRow, 'maker' | 'task'>): string =>
  w.task ? `${makerLabel(w.maker)} · ${w.task}` : makerLabel(w.maker);

/** The sentence after a real clean-up: what went, how much it freed, what stayed. */
export function cleanupResult(r: CleanupReply): string {
  const skipped = r.skipped.length ? t('; skipped {n}', { n: r.skipped.length }) : '';
  return tn(
    r.removed.length,
    'Removed {n} worktree, freed {size}{skipped}',
    'Removed {n} worktrees, freed {size}{skipped}',
    { size: sizeText(r.freed_kb), skipped },
  );
}

export const OPEN_APPS = [
  {
    app: 'editor',
    get label() {
      return t('Editor');
    },
    icon: 'code',
  },
  {
    app: 'terminal',
    get label() {
      return t('Terminal');
    },
    icon: 'terminal',
  },
  {
    app: 'finder',
    label: 'Finder',
    icon: 'folder_open',
  },
] as const;
