// Pure helpers for the docs space (design D1, docs/design-d1.md). The view lives in features/docs/.
import type { DocGroup, DocItem, DocsTree, DocType, DocTypeInfo } from '@shared/types';

import { agentShort } from '@/features/prs/prs';
import { t } from '@/i18n';

import { clockTime, daysAgo } from './board';

/** Type chips (bg / fg) from docs/design-d1.md; the server sends the same table in `types`, this is the fallback. */
export const DOC_TYPES: Record<DocType, { label: string; bg: string; fg: string }> = {
  prd: { label: 'PRD', bg: '#1c3329', fg: '#7ee2b8' },
  meeting: {
    get label() {
      return t('Meeting notes');
    },
    bg: '#2a2440',
    fg: '#b8acf6',
  },
  codex_review: {
    get label() {
      return t('Codex reviews');
    },
    bg: '#3d2a1a',
    fg: '#fea362',
  },
  report: {
    get label() {
      return t('Reports');
    },
    bg: '#1c2b41',
    fg: '#85b8ff',
  },
  design: {
    get label() {
      return t('Designs');
    },
    bg: '#3a1f2c',
    fg: '#f797d2',
  },
  spec: {
    get label() {
      return t('Specs');
    },
    bg: '#2e2f32',
    fg: '#cecfd2',
  },
  progress: {
    get label() {
      return t('Progress pages');
    },
    bg: '#13302f',
    fg: '#6cc3e0',
  },
};

export function typeStyle(
  types: DocTypeInfo[] | undefined,
  type: string,
  label?: string,
): { label: string; bg: string; fg: string } {
  const tv = types?.find((x) => x.id === type);
  if (tv) return { label: label || tv.label, bg: tv.bg, fg: tv.fg };
  const d = DOC_TYPES[type as DocType];
  return d
    ? { ...d, label: label || d.label }
    : { label: label || type || t('Docs'), bg: '#2e2f32', fg: '#cecfd2' };
}

/** One word per type for the page list, its filter chips and the reader's chip (design U2), in the chips' order: the
 *  first MAIN_TYPES are chips, the rest sit behind "More". */
const TYPE_WORDS: readonly [DocType, () => string][] = [
  ['spec', () => t('Spec')],
  ['report', () => t('Report')],
  ['meeting', () => t('Minutes')],
  ['design', () => t('Design draft')],
  ['prd', () => 'PRD'],
  ['codex_review', () => t('Codex review')],
  ['progress', () => t('Progress page')],
];
export const MAIN_TYPES = 4;
export const typeWord = (type: string, label = '') => TYPE_WORDS.find((x) => x[0] === type)?.[1]() ?? (label || type);

/** How many docs of each type there are, every known type included. */
export function typeCounts(docs: DocItem[]): { id: string; label: string; count: number }[] {
  const n = new Map<string, number>(TYPE_WORDS.map(([id]) => [id, 0]));
  for (const d of docs) n.set(d.type, (n.get(d.type) ?? 0) + 1);
  return [...n].map(([id, count]) => ({ id, label: typeWord(id), count }));
}

/** When the doc was written: its author's first write, else the file's own date. */
export const writtenAt = (d: Pick<DocItem, 'author' | 'date'>) => d.author?.at || d.date || 0;

/** Who wrote it, in one word (Opus, Codex); '' when no conversation is known to have written it. */
export const writer = (d: Pick<DocItem, 'author'>) =>
  d.author?.session_id ? agentShort(d.author.model || d.author.name) : '';

export const RECENT_DAYS = 7;
/** Rows of "Last 7 days" before "Show all N". */
export const RECENT_ROWS = 8;
/** Docs a group shows when it opens; each "Show N more" adds up to MORE more (one group can hold hundreds). */
export const GROUP_PAGE = 30;
export const GROUP_MORE = 100;

export type TreeGroup = {
  /** Fold / "show more" key: `p:<project id>` for a requirement, `u:<space>` for a project's docs with no requirement. */
  key: string;
  project_id: string | null;
  title: string;
  docs: DocItem[];
};

/** A requirement's name as the sidebar writes it (lib/board projectName): "KEY title" unless the title starts with it. */
export const reqName = (g: Pick<DocGroup, 'key' | 'title'>) =>
  g.key && !g.title.trimStart().toUpperCase().startsWith(g.key.toUpperCase())
    ? `${g.key} ${g.title}`
    : g.title;

export const groupKey = (g: Pick<DocGroup, 'project_id' | 'space'>) =>
  g.project_id ? `p:${g.project_id}` : `u:${g.space ?? ''}`;

/** Every word of `q` is in the doc's title, path, type, author or task ID. */
export function matches(d: DocItem, q: string): boolean {
  if (!q) return true;
  const hay = [d.title, d.rel, d.path, d.type_label, typeWord(d.type), d.author?.name, d.author?.session_title, d.task?.key]
    .join('\n')
    .toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

/** All docs of the tree, the most recently written first. */
export function newestFirst(tree: DocsTree | undefined): DocItem[] {
  return (tree?.groups ?? []).flatMap((g) => g.docs).sort((a, b) => writtenAt(b) - writtenAt(a));
}

/** The docs of the last 7 days (`docs` newest first). */
export const recentDocs = (docs: DocItem[], now: number) =>
  docs.filter((d) => writtenAt(d) > now - RECENT_DAYS * 86400);

/**
 * "By requirement": the requirements (server order), then one "No requirement (<project>)" group per project (the
 * server's `spaces` order). Each group's docs are newest first; only the docs in `keep` stay, and groups left empty
 * are dropped.
 */
export function docGroups(tree: DocsTree | undefined, keep: (d: DocItem) => boolean = () => true): TreeGroup[] {
  if (!tree) return [];
  const spaces = (tree.spaces ?? []).map((s) => s.key);
  const at = (g: DocGroup) => (spaces.indexOf(g.space ?? '') + 1 || spaces.length + 1);
  const named = tree.groups.filter((g) => g.project_id);
  const loose = tree.groups.filter((g) => !g.project_id).sort((a, b) => at(a) - at(b));
  return [...named, ...loose]
    .map((g) => ({
      key: groupKey(g),
      project_id: g.project_id,
      title: g.project_id
        ? reqName(g)
        : t('No requirement ({name})', {
            name: tree.spaces?.find((s) => s.key === g.space)?.name || g.space || t('Other'),
          }),
      docs: g.docs.filter(keep).sort((a, b) => writtenAt(b) - writtenAt(a)),
    }))
    .filter((g) => g.docs.length);
}

/** The docs a group shows: the first `limit`, stretched so the selected doc is never cut off. */
export function visibleDocs(
  docs: DocItem[],
  limit: number,
  selected = '',
): { shown: DocItem[]; hidden: number } {
  const at = selected ? docs.findIndex((d) => d.id === selected) : -1;
  const n = Math.max(limit, at + 1);
  return { shown: docs.slice(0, n), hidden: Math.max(0, docs.length - n) };
}

/** Where a doc sits in the tree (its group and space), or null. */
export function locateDoc(
  tree: DocsTree | undefined,
  id: string,
): { doc: DocItem; group: DocGroup } | null {
  for (const g of tree?.groups ?? []) {
    const doc = g.docs.find((d) => d.id === id);
    if (doc) return { doc, group: g };
  }
  return null;
}

/** "/Users/me/x" -> "~/x" (also /home/<user>/); other paths unchanged. */
export function tildePath(p: string | null | undefined): string {
  const s = String(p ?? '');
  return s.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
}

/** The path as people name it: from the docs folder on ("docs/specs/a.md"); the full path is the tooltip. */
export function shortPath(d: Pick<DocItem, 'root' | 'rel' | 'path'>): string {
  const root = (d.root || '').replace(/\/+$/, '').split('/').pop() ?? '';
  return d.rel ? [root, d.rel].filter(Boolean).join('/') : tildePath(d.path);
}

/** Today / Yesterday / 3 d ago within a week, then the date; `clock` adds the time to today and yesterday. */
export function whenText(ts: number, now: number, clock = false): string {
  if (!ts) return '';
  const n = daysAgo(ts, now);
  if (n > 1) return n < RECENT_DAYS ? t('{v0} d ago', { v0: n }) : n < 300 ? dayText(ts) : dateText(ts);
  return [n === 1 ? t('Yesterday') : t('Today'), clock ? clockTime(ts) : ''].filter(Boolean).join(' ');
}

/** 12-18 (local), '' without a time. */
export function dayText(ts: number | null | undefined): string {
  if (!ts) return '';
  const d = new Date(ts * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 2026-12-18 (local), '' without a time. */
export function dateText(ts: number | null | undefined): string {
  if (!ts) return '';
  const d = new Date(ts * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const week = () => [t('Sun'), t('Mon'), t('Tue'), t('Wed'), t('Thu'), t('Fri'), t('Sat')];
/** A blog post's date line: "12-18 Thu". `date` is the server's local YYYY-MM-DD. */
export function postDay(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return date;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return `${m[2]}-${m[3]} ${week()[d.getDay()]}`;
}
