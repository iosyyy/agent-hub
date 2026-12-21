// Board design B (docs/design-b.md § Lanes): one lane per requirement with cards in the filtered list, plus Unsorted.
// Pure helpers, unit tested; the fold state lives in features/board/lane-fold.ts.
import type { Board, Issue, Project } from '@shared/types';

import { t } from '@/i18n';

import { isLive, needsMe, projectById, projectName, taskId } from './board';

export const INBOX_LANE = 'inbox';
/** Unsorted's colour square (the design's #626f86). */
export const INBOX_COLOR = '#626f86';

export type Lane = {
  /** The requirement id, or INBOX_LANE for Unsorted. */
  key: string;
  project?: Project;
  label: string;
  color: string;
  issues: Issue[];
  /** Cards waiting on the user (Needs you or CI red), the yellow "· M need you". */
  waiting: number;
  /** A card is in In progress or has a live agent. */
  running: boolean;
  /** Latest activity of any card in the lane. */
  lastAt: number;
  /** Parent lanes: the parent task the lane stands for. */
  parent?: Issue;
  /** The lane header's count noun: "N tasks" (requirement lanes) or "N subtasks" (parent lanes). */
  unit?: string;
};

export const laneKeyOf = (i: Pick<Issue, 'project_id'>) => i.project_id || INBOX_LANE;

/** Lanes for the filtered list in a fixed order (laneOrder). A requirement whose id is not on the board falls into Unsorted. */
/** Fixed lane order by ID: requirement ID
 *  (space, then number: HUB-R2 before HUB-R10), lanes without one after them by key; Unsorted / No subtasks last. Activity
 *  and state never move a lane. */
export function laneOrder(x: Lane, y: Lane): number {
  const last = (l: Lane) => Number(l.key === INBOX_LANE || l.key === NO_PARENT_LANE);
  const id = (l: Lane) => {
    const r = (l.project?.rid || (l.parent ? taskId(l.parent) : '') || '').match(/^(.*?)(\d+)$/);
    return r ? ([r[1]!, Number(r[2])] as const) : null;
  };
  const a = id(x),
    b = id(y);
  return (
    last(x) - last(y) ||
    Number(!a) - Number(!b) ||
    (a && b ? a[0].localeCompare(b[0]) || a[1] - b[1] : 0) ||
    x.key.localeCompare(y.key)
  );
}

export function buildLanes(b: Board | undefined, list: Issue[]): Lane[] {
  const m = new Map<string, Issue[]>();
  for (const i of list) {
    const p = projectById(b, i.project_id);
    const key = p ? p.id : INBOX_LANE;
    m.set(key, [...(m.get(key) ?? []), i]);
  }
  return [...m.entries()]
    .map(([key, issues]): Lane => {
      const p = key === INBOX_LANE ? undefined : projectById(b, key);
      return {
        key,
        project: p,
        label: p ? projectName(p) : t('Unsorted'),
        color: p ? p.color || INBOX_COLOR : INBOX_COLOR,
        issues,
        waiting: issues.filter(needsMe).length,
        running: issues.some((i) => i.column === 'running' || isLive(i)),
        lastAt: issues.reduce((tv, i) => Math.max(tv, i.last_at || 0), 0),
      };
    })
    .sort((x, y) => laneOrder(x, y));
}

/** Lane key of No subtasks when lanes are per parent task. */
export const NO_PARENT_LANE = 'parent:none';

/** Jira's "Group: Subtask": one lane per parent task with sub-tasks in the filtered list (header: parent ID + title +
 *  "N subtasks"; the parent itself is the header, not a card), every other task in a last lane No subtasks. Lane order
 *  as buildLanes; No subtasks always last. */
export function buildParentLanes(b: Board | undefined, list: Issue[]): Lane[] {
  const onBoard = new Map((b?.issues ?? []).map((i) => [i.id, i]));
  const kids = new Map<string, Issue[]>();
  for (const i of list) {
    const p = i.parent_id ? onBoard.get(i.parent_id) : undefined;
    if (p) kids.set(p.id, [...(kids.get(p.id) ?? []), i]);
  }
  const rest = list.filter((i) => !kids.has(i.id) && !(i.parent_id && onBoard.has(i.parent_id)));
  const lane = (key: string, label: string, color: string, issues: Issue[]): Lane => ({
    key,
    label,
    color,
    issues,
    unit: key === NO_PARENT_LANE ? t(' tasks') : t(' subtasks'),
    waiting: issues.filter(needsMe).length,
    running: issues.some((i) => i.column === 'running' || isLive(i)),
    lastAt: issues.reduce((tv, i) => Math.max(tv, i.last_at || 0), 0),
  });
  const lanes = [...kids.entries()]
    .map(([id, issues]) => {
      const p = onBoard.get(id)!;
      const proj = projectById(b, p.project_id);
      return {
        ...lane(
          `parent:${id}`,
          [taskId(p), p.title].filter(Boolean).join(' '),
          proj?.color || INBOX_COLOR,
          issues,
        ),
        parent: p,
      };
    })
    .sort((x, y) => laneOrder(x, y));
  return rest.length
    ? [...lanes, lane(NO_PARENT_LANE, t('No subtasks'), INBOX_COLOR, rest)]
    : lanes;
}

/** Lane keys from storage (JSON array of strings); anything else reads as "nothing folded". */
export function parseFolded(raw: string | null): Set<string> {
  try {
    const v: unknown = JSON.parse(raw ?? '[]');
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

/** The folded set with `key` flipped, as stored text (sorted, so the same set always writes the same string). */
export function toggleFolded(raw: string | null, key: string): string {
  const s = parseFolded(raw);
  if (s.has(key)) s.delete(key);
  else s.add(key);
  return JSON.stringify([...s].sort());
}

/** Lanes in the order the user dragged them (saved keys first, in that order), the rest after them in the fixed
 *  order they came in. Unsorted / No subtasks stay last unless the user moved them. */
export function applyLaneOrder<T extends { key: string }>(
  lanes: T[],
  saved: readonly string[],
): T[] {
  if (!saved.length) return lanes;
  const at = new Map(saved.map((k, n) => [k, n]));
  return lanes
    .map((l, n) => ({ l, n }))
    .sort((x, y) => (at.get(x.l.key) ?? Infinity) - (at.get(y.l.key) ?? Infinity) || x.n - y.n)
    .map((x) => x.l);
}
