// Design H1 (docs/design-h1.md): theme → requirement → subtask by category. Pure helpers for the requirement page, the card
// category icon and the panel; the server decides categories (agent_hub/categories.py), the web only falls back
// for boards without them (the bundled fixture, an older hub).
import type { Board, Category, CategorySource, Issue, Pr, Project } from '@shared/types';

import { lazyRows, t } from '@/i18n';
import { ZH_CATEGORY_PREFIX, ZH_THEME_NAMES } from '@/i18n/zh-data';

import { issueById, issuePrs, projectName, repoSide, taskId } from './board';

/** Category id, chip label, long label (picker), in the picker's order. */
export const CATEGORIES = lazyRows<readonly [Category, string, string]>([
  ['pm', 'PM', () => t('Product')],
  ['design', () => t('Design'), () => t('Design')],
  ['data', () => t('Data'), () => t('Data / ML')],
  ['backend', () => t('Backend'), () => t('Backend')],
  ['frontend', () => t('Frontend'), () => t('Frontend')],
  ['qa', () => t('QA'), () => t('QA / testing')],
  ['ops', () => t('Ops'), () => t('Ops / deploy')],
  ['docs', () => t('Docs'), () => t('Docs')],
  ['research', () => t('Research'), () => t('Research')],
  ['bug', () => t('Bug fix'), () => t('Bug fix')],
  ['refactor', () => t('Refactor'), () => t('Refactor')],
  ['security', () => t('Security'), () => t('Security')],
  ['misc', () => t('Misc'), () => t('Misc')],
]);
export const catLabel = (c: string | null | undefined) =>
  CATEGORIES.find((x) => x[0] === c)?.[1] ?? t('Misc');
export const catLong = (c: string | null | undefined) =>
  CATEGORIES.find((x) => x[0] === c)?.[2] ?? t('Misc');

export const CAT_SOURCE_LABEL: Record<CategorySource, string> = {
  get user() {
    return t('chosen by you');
  },
  get agent() {
    return t('chosen by the agent');
  },
  get ai() {
    return t('AI suggestion');
  },
  get title() {
    return t('by title prefix');
  },
  get repo() {
    return t('by repo');
  },
  get default() {
    return t('default');
  },
};

const PREFIX: Record<string, Category> = {
  pm: 'pm',
  prd: 'pm',
  design: 'design',
  ui: 'design',
  ux: 'design',
  ml: 'data',
  data: 'data',
  ai: 'data',
  be: 'backend',
  backend: 'backend',
  fe: 'frontend',
  frontend: 'frontend',
  web: 'frontend',
  h5: 'frontend',
  qa: 'qa',
  test: 'qa',
  e2e: 'qa',
  ops: 'ops',
  deploy: 'ops',
  doc: 'docs',
  docs: 'docs',
  research: 'research',
  spike: 'research',
  bug: 'bug',
  fix: 'bug',
  refactor: 'refactor',
  sec: 'security',
  security: 'security',
  misc: 'misc',
  chore: 'misc',
  ...ZH_CATEGORY_PREFIX,
};

/** The task's category and where it came from: the server's when the board has one, else the same fallback order
 *  (title prefix, repo side, misc). */
export function categoryOf(i: Pick<Issue, 'title' | 'repo' | 'category' | 'category_source'>): {
  cat: Category;
  src: CategorySource;
} {
  if (i.category) return { cat: i.category, src: i.category_source ?? 'default' };
  // [prefix] or the full-width bracketed prefix agents write in Chinese titles
  const m = /^\s*[[\u3010]\s*([^\]\u3011]{1,20}?)\s*[\]\u3011]/.exec(i.title || '');
  const tv = m ? PREFIX[m[1]!.toLowerCase().replace(/\s+/g, ' ')] : undefined;
  if (tv) return { cat: tv, src: 'title' };
  const side = repoSide(i.repo);
  if (side?.kind === 'front') return { cat: 'frontend', src: 'repo' };
  if (side?.kind === 'back') return { cat: 'backend', src: 'repo' };
  return { cat: 'misc', src: 'default' };
}

/** The requirement's ID: HUB-R3, else its ticket key, else ''. */
export const reqId = (p: Pick<Project, 'rid' | 'key'> | undefined) =>
  p ? p.rid || p.key || '' : '';

const THEME_COLORS = [
  '#85b8ff',
  '#b8acf6',
  '#4bce97',
  '#f797d2',
  '#fea362',
  '#9dd9ee',
  '#f5cd47',
  '#b3df72',
];
// the artboard's three, then the obvious ones; other names get a stable pick from the palette
const KNOWN_THEME: Record<string, string> = {
  Frontend: '#85b8ff',
  Collaboration: '#b8acf6',
  Data: '#4bce97',
  Backend: '#7ee2b8',
  Design: '#f797d2',
  Testing: '#f5cd47',
  Ops: '#fea362',
  Docs: '#9dd9ee',
};
/** A theme's colour square: the artboard's colour for its themes, else a stable pick from the board-v2 palette. */
export function themeColor(name: string): string {
  const known = KNOWN_THEME[ZH_THEME_NAMES[name] ?? name];
  if (known) return known;
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return THEME_COLORS[h % THEME_COLORS.length]!;
}

/** A pull request of a requirement with the task it belongs to. */
export type ReqPr = { pr: Pr; issue: Issue };
/** Every PR the hub knows of these tasks, each once: the ones their conversations carry, plus the board's own lists
 *  (`prs`, `merged_prs`). A PR seen both open and merged is merged: a merge is never undone. */
export function requirementPrs(b: Board | undefined, list: Issue[]): ReqPr[] {
  const by = new Map(list.map((i) => [i.id, i]));
  const out = new Map<string, ReqPr>();
  const add = (pr: Pr, issue: Issue | undefined) => {
    if (!issue) return;
    const had = out.get(pr.url);
    if (!had || (pr.state === 'MERGED' && had.pr.state !== 'MERGED')) out.set(pr.url, { pr, issue: had?.issue ?? issue });
  };
  for (const i of list) for (const p of issuePrs(i)) add(p, i);
  for (const p of [...(b?.prs ?? []), ...(b?.merged_prs ?? [])]) add(p, by.get(p.issue_id));
  return [...out.values()];
}

/** The requirement's planned finish: the latest of its types' dates ('' when none is set). */
export const plannedFinish = (eta: Record<string, string> | undefined): string =>
  Object.values(eta ?? {}).filter(Boolean).sort().at(-1) ?? '';

/** "12-24" this year, "2027-01-08" otherwise. */
export function planDay(date: string, now = Date.now()): string {
  return date.startsWith(`${new Date(now).getFullYear()}-`) ? date.slice(5) : date;
}

/** Done / In progress / To do counts of a requirement's live tasks (attention and review count as In progress). */
export function progressOf(list: Issue[]): {
  done: number;
  doing: number;
  todo: number;
  pct: number;
} {
  const live = list.filter((i) => !i.archived);
  const done = live.filter((i) => i.column === 'done').length;
  const todo = live.filter((i) => i.column === 'todo').length;
  const doing = live.length - done - todo;
  return { done, doing, todo, pct: live.length ? Math.round((done * 100) / live.length) : 0 };
}

/** The sum of Estimate over the tasks that have one; null when none has. */
export function estimateSum(list: Issue[]): number | null {
  const xs = list.map((i) => i.estimate).filter((x): x is number => typeof x === 'number');
  return xs.length ? xs.reduce((a, x) => a + x, 0) : null;
}

export const fmtNum = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/** The description shown under the title: the requirement's own, else the first agent's claim text on its oldest
 *  task, else its oldest task's body. */
export function reqDescription(p: Project, list: Issue[]): string {
  if (p.body) return p.body;
  const old = [...list].sort((a, z) => (a.num ?? 0) - (z.num ?? 0));
  for (const i of old) {
    const tv = (i.claims ?? []).map((c) => c.text).find(Boolean);
    if (tv) return tv;
  }
  return old.map((i) => i.body).find((x) => !!x) ?? '';
}

export type Activity = {
  ts: number;
  kind: 'state' | 'pr' | 'claim' | 'doc' | 'event' | 'created';
  text: string;
  issueId: string;
  /** kind 'event': the board event's own kind (needs_attention, turn_done, run_done, ci_red, …). */
  event?: string;
  count?: number;
};

/** The board event for a conversation ending a turn (the timeline's TURN_KIND). */
const TURN_EVENT = 'turn_done';

/** Jira's Activity → History from what the board already has, newest first: board events (Needs you / finished / CI /
 *  mergeable / breakthrough), PRs opened or updated, agent claims and their status lines, each task's latest activity. */
export function activityOf(b: Board | undefined, list: Issue[], limit = 30): Activity[] {
  const ids = new Set(list.map((i) => i.id));
  const out: Activity[] = [];
  for (const e of b?.events ?? []) {
    const iid = (e.ref || '').startsWith('issue:') ? e.ref.slice(6) : '';
    if (iid && ids.has(iid))
      out.push({ ts: e.ts, kind: 'event', text: e.text, issueId: iid, event: e.kind });
  }
  for (const i of list) {
    const id = taskId(i);
    for (const c of i.claims ?? []) {
      if (c.claimed_at)
        out.push({
          ts: c.claimed_at,
          kind: 'claim',
          text: t('{v0} claimed {id}{v2}', {
            v0: c.agent || 'agent',
            id,
            v2: c.requirement
              ? t(', filed under "{requirement}"', { requirement: c.requirement })
              : '',
          }),
          issueId: i.id,
        });
      if (c.text && c.updated_at && c.updated_at !== c.claimed_at)
        out.push({
          ts: c.updated_at,
          kind: 'claim',
          text: t('{id}: {text}', { id, text: c.text }),
          issueId: i.id,
        });
    }
    const seen = new Set<string>();
    for (const w of i.workspaces) {
      for (const p of w.prs ?? []) {
        if (seen.has(p.url)) continue;
        seen.add(p.url);
        const ts = p.updated_at ? Date.parse(p.updated_at) / 1000 : 0;
        if (ts)
          out.push({
            ts,
            kind: 'pr',
            text: t('{id} PR #{number} {v2}', {
              id,
              number: p.number,
              v2:
                p.state === 'MERGED'
                  ? t('merged')
                  : p.state === 'CLOSED'
                    ? t('closed')
                    : t('updated'),
            }),
            issueId: i.id,
          });
      }
    }
    if (i.last_at)
      out.push({
        ts: i.last_at,
        kind: 'state',
        text: t('{id} is now "{v1}" · {title}', {
          id,
          v1: COL_ZH[i.column] ?? i.column,
          title: i.title,
        }),
        issueId: i.id,
      });
  }
  // A task's back-to-back repeats fold into the newest one with a count, like the timeline does (foldRepeats): the
  // same line again, or one more finished turn whatever its text (Turn finished × 12). Back-to-back is per task:
  // another task's rows in between do not break a run, any other row of the same task does.
  const folded: Activity[] = [];
  const last = new Map<string, Activity>();
  for (const a of out.sort((x, z) => z.ts - x.ts)) {
    const prev = last.get(a.issueId);
    const sameTurn = a.event === TURN_EVENT && prev?.event === TURN_EVENT;
    if (prev && prev.kind === a.kind && (sameTurn || (prev.text === a.text && prev.event === a.event))) {
      prev.count = (prev.count ?? 1) + 1;
      continue;
    }
    const row = { ...a };
    folded.push(row);
    last.set(a.issueId, row);
  }
  return folded.slice(0, limit);
}
const COL_ZH: Record<string, string> = {
  get todo() {
    return t('To do');
  },
  get attention() {
    return t('Needs you');
  },
  get running() {
    return t('In progress');
  },
  get review() {
    return t('In review');
  },
  get done() {
    return t('Done');
  },
};

/** Tasks linked to a requirement's tasks from outside it (Jira's "Linked work items"). */
export function linkedOutside(
  b: Board | undefined,
  list: Issue[],
): Array<{ from: Issue; type: string; to: Issue }> {
  const ids = new Set(list.map((i) => i.id));
  const out: Array<{ from: Issue; type: string; to: Issue }> = [];
  for (const i of list)
    for (const r of i.relations ?? []) {
      const to = issueById(b, r.issue_id);
      if (to) out.push({ from: i, type: r.type, to });
    }
  return out.filter(
    (x, n, arr) =>
      arr.findIndex((y) => y.from.id === x.from.id && y.to.id === x.to.id && y.type === x.type) ===
        n &&
      (ids.has(x.from.id) || ids.has(x.to.id)),
  );
}

/** Date helpers for the ETA rows: today's YYYY-MM-DD (local time) and whether a date is past. */
export function today(now = Date.now()): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export const isOverdue = (date: string, now = Date.now()) => !!date && date < today(now);

export const reqTitle = (p: Project | undefined) => (p ? projectName(p) : '');
