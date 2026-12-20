// Pure helpers for the worktrees page (docs/api-v3.md § I).
import type { Board } from '@shared/types';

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
  const kb = rows.reduce((t, w) => t + (w.size_kb ?? 0), 0);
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
    ? `；保留 ${r.kept.length} 个（${r.kept.map((k) => k.note || '有没提交的改动').join('、')}）`
    : '';
  return `删掉了 ${r.removed.length} 个孤儿 worktree${kept}。分支都保留。`;
}

export const OPEN_APPS = [
  { app: 'editor', label: '编辑器', icon: 'code', title: '编辑器打开' },
  { app: 'terminal', label: '终端', icon: 'terminal', title: '终端打开' },
  { app: 'finder', label: 'Finder', icon: 'folder_open', title: 'Finder 打开' },
] as const;
