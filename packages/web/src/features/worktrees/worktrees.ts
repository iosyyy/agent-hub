// Pure helpers for the worktrees page (docs/api-v3.md § I).
import type { Board } from '@shared/types';

import { t, tn } from '@/i18n';

import type { CleanupReply, WorktreeRow } from '../workspace-tabs/types';
import { sizeText } from '../workspace-tabs/workspace';

/** The board workspace of a worktree's run (its id is what the workspace routes take). */
export function widOf(board: Board | undefined, w: WorktreeRow): string {
  if (!w.run_id) return '';
  for (const i of board?.issues ?? []) {
    for (const ws of i.workspaces) if (ws.run?.id === w.run_id) return ws.id;
  }
  return `w_hub-run_${w.run_id}`; // agent_hub/workspace_ops.py HUB_PREFIX
}

export function summary(rows: WorktreeRow[]): { count: number; size: string; orphans: number } {
  const kb = rows.reduce((tv, w) => tv + (w.size_kb ?? 0), 0);
  return { count: rows.length, size: sizeText(kb), orphans: rows.filter((w) => w.orphaned).length };
}

/** "agent-hub/.claude/worktrees/hub-12" from the absolute path, with the repo's own folder kept. */
export function shortPath(w: WorktreeRow): string {
  const p = w.path;
  const rp = w.repo_path?.replace(/\/+$/, '');
  if (rp && p.startsWith(rp + '/')) return `${rp.split('/').pop()}${p.slice(rp.length)}`;
  return p.replace(/^\/Users\/[^/]+\/code\//, '').replace(/^\/Users\/[^/]+\//, '~/');
}

/** The sentence after a real clean-up: what went, what stayed and why. */
export function cleanupResult(r: CleanupReply): string {
  const kept = r.kept.length
    ? t('; kept {n} ({v1})', {
        n: r.kept.length,
        v1: r.kept.map((k) => k.note || t('has uncommitted changes')).join(t(' / ')),
      })
    : '';
  return tn(r.removed.length, 'Deleted {n} orphan worktree{kept}. Branches are all kept.', 'Deleted {n} orphan worktrees{kept}. Branches are all kept.', {
    kept,
  });
}

export const OPEN_APPS = [
  {
    app: 'editor',
    get label() {
      return t('Editor');
    },
    icon: 'code',
    get title() {
      return t('Open in editor');
    },
  },
  {
    app: 'terminal',
    get label() {
      return t('Terminal');
    },
    icon: 'terminal',
    get title() {
      return t('Open in terminal');
    },
  },
  {
    app: 'finder',
    label: 'Finder',
    icon: 'folder_open',
    get title() {
      return t('Open in Finder');
    },
  },
] as const;
