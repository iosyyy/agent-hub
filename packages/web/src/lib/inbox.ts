// Unsorted (design R2): which tasks have a suggestion, where each suggestion sends its task, the groups of tasks
// that share a destination, and the selection helpers. Pure: no React, no fetch.
import type { Board, InboxSuggestion, Issue, Project, Workspace } from '@shared/types';

import { handlingWorkspace, projectById, wsMark } from './board';

/** The card the board folds finished one-off Codex runs into (agent_hub.board.ONEOFF_ID). */
export const ONEOFF_ID = 'i_codex_oneoff';

export type InboxTab = 'sug' | 'none' | 'filed';
export type Dest =
  | { kind: 'project'; project: Project }
  | { kind: 'new'; title: string }
  | { kind: 'archive'; oneoff: boolean };
export type InboxRow = { issue: Issue; sg?: InboxSuggestion; dest?: Dest };
export type InboxGroup = { key: string; dest: Dest; rows: InboxRow[]; tasks: number };

/** Where a suggestion sends its task; undefined when it names a requirement that is gone or has no name to make. */
export function destOf(
  b: Board | undefined,
  sg: InboxSuggestion | undefined,
  i: Issue,
): Dest | undefined {
  if (!sg) return undefined;
  const action = sg.action ?? 'project';
  if (action === 'archive') return { kind: 'archive', oneoff: !!i.collapsed };
  if (action === 'new') {
    const title = (sg.new_title ?? '').trim();
    return title ? { kind: 'new', title } : undefined;
  }
  const p = projectById(b, sg.project_id);
  return p && !p.archived ? { kind: 'project', project: p } : undefined;
}

const destKey = (d: Dest) =>
  d.kind === 'project'
    ? `project:${d.project.id}`
    : d.kind === 'new'
      ? `new:${d.title.toLowerCase()}`
      : d.oneoff
        ? 'archive:oneoff'
        : 'archive';

/** How many tasks a row stands for: the folded card counts every run folded into it. */
export const rowTasks = (r: InboxRow) => r.issue.collapsed?.count ?? 1;

/**
 * The three tabs of Unsorted for a space ('' = all): tasks with a usable suggestion, tasks without one (both newest
 * first), and tasks the hub filed itself (membership source 'ai'), newest filing first.
 */
export function inboxRows(
  b: Board | undefined,
  space = '',
): { sug: InboxRow[]; none: InboxRow[]; filed: Issue[] } {
  const live = (b?.issues ?? []).filter((i) => !i.archived && (!space || i.space === space));
  const bySg = new Map((b?.inbox_suggestions ?? []).map((s) => [s.issue_id, s]));
  const sug: InboxRow[] = [];
  const none: InboxRow[] = [];
  for (const issue of live
    .filter((i) => !i.project_id)
    .sort((x, y) => y.last_at - x.last_at)) {
    const sg = bySg.get(issue.id);
    const dest = destOf(b, sg, issue);
    if (dest) sug.push({ issue, sg, dest });
    else none.push({ issue });
  }
  const filed = live
    .filter((i) => i.project_id && i.membership?.source === 'ai')
    .sort(
      (x, y) =>
        (y.membership.filed_at ?? y.last_at) - (x.membership.filed_at ?? x.last_at),
    );
  return { sug, none, filed };
}

const KIND_RANK = { project: 0, new: 1, archive: 2 } as const;

/** Rows that share a destination, as one group: existing requirements first, then new ones, then archive; within a
 *  kind the larger group first. Rows keep their order. */
export function groupRows(rows: InboxRow[]): InboxGroup[] {
  const by = new Map<string, InboxGroup>();
  for (const r of rows) {
    if (!r.dest) continue;
    const key = destKey(r.dest);
    const g = by.get(key) ?? { key, dest: r.dest, rows: [], tasks: 0 };
    g.rows.push(r);
    g.tasks += rowTasks(r);
    by.set(key, g);
  }
  return [...by.values()]
    .map((g, n) => [g, n] as const)
    .sort(
      ([x, a], [y, c]) =>
        KIND_RANK[x.dest.kind] - KIND_RANK[y.dest.kind] || y.rows.length - x.rows.length || a - c,
    )
    .map(([g]) => g);
}

/**
 * The selection after a click on `id`'s check box. With shift and an anchor (the row clicked before), every row
 * between the two in `order` takes the clicked row's new state; else only `id` flips.
 */
export function toggleSelection(
  order: string[],
  selected: ReadonlySet<string>,
  id: string,
  opts: { shift?: boolean; anchor?: string | null } = {},
): Set<string> {
  const next = new Set(selected);
  const on = !selected.has(id);
  const from = opts.shift && opts.anchor ? order.indexOf(opts.anchor) : -1;
  const to = order.indexOf(id);
  const ids =
    from >= 0 && to >= 0 ? order.slice(Math.min(from, to), Math.max(from, to) + 1) : [id];
  for (const x of ids) {
    if (on) next.add(x);
    else next.delete(x);
  }
  return next;
}

/** The agent behind a task's conversation, by name: Antigravity and Codex by their app, else the model's vendor. */
export function agentName(w: Pick<Workspace, 'source' | 'model' | 'run' | 'vendor'> | undefined) {
  if (!w) return '';
  if (w.source === 'antigravity') return 'Antigravity';
  if (w.source === 'codex') return 'Codex';
  const v = wsMark(w)?.vendor;
  return v === 'openai' ? 'Codex' : v === 'gemini' ? 'Gemini' : v === 'claude' ? 'Claude' : '';
}

export const issueAgent = (i: Issue) => agentName(handlingWorkspace(i));
