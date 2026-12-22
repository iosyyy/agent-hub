// Pure helpers for the docs space (design D1, docs/design-d1.md). The view lives in features/docs/.
import type { DocGroup, DocItem, DocsTree, DocType, DocTypeInfo } from '@shared/types';

import { t } from '@/i18n';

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

/** Docs shown per tree group before "Show N more"; each click shows up to MORE more (SHOP has ~500 with no requirement). */
export const GROUP_PAGE = 30;
export const GROUP_MORE = 100;

export type TreeGroup = {
  /** Fold / "show more" key: `p:<project id>` for a requirement, `u:<space>` for a space's docs with no requirement. */
  key: string;
  project_id: string | null;
  title: string;
  color: string;
  docs: DocItem[];
};
export type TreeSpace = { key: string; name: string; color: string; groups: TreeGroup[] };

export const UNSORTED_COLOR = '#8c8f97';

/** A requirement's name as the sidebar writes it (lib/board projectName): "KEY title" unless the title starts with it. */
export const reqName = (g: Pick<DocGroup, 'key' | 'title'>) =>
  g.key && !g.title.trimStart().toUpperCase().startsWith(g.key.toUpperCase())
    ? `${g.key} ${g.title}`
    : g.title;

export const groupKey = (g: Pick<DocGroup, 'project_id' | 'space'>) =>
  g.project_id ? `p:${g.project_id}` : `u:${g.space ?? ''}`;

function matches(d: DocItem, q: string): boolean {
  if (!q) return true;
  const hay = [d.title, d.rel, d.path, d.type_label, d.author?.name, d.author?.session_title]
    .join('\n')
    .toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

/**
 * The tree in D1's order: per space (the server's `spaces` order), its requirements (server order), then the space's
 * "No requirement" group last (docs nothing ties to a requirement: listed where they live). `filter` keeps docs whose title, path, type or author contain every word; empty groups and spaces
 * are dropped while filtering.
 */
export function buildTree(tree: DocsTree | undefined, filter = ''): TreeSpace[] {
  if (!tree) return [];
  const q = filter.trim();
  const order: string[] = (tree.spaces ?? []).map((s) => s.key);
  for (const g of tree.groups) if (!order.includes(g.space ?? '')) order.push(g.space ?? '');
  return order
    .map((key) => {
      const info = tree.spaces?.find((s) => s.key === key);
      const own = tree.groups.filter((g) => (g.space ?? '') === key);
      const groups = [...own.filter((g) => g.project_id), ...own.filter((g) => !g.project_id)]
        .map((g) => ({
          key: groupKey(g),
          project_id: g.project_id,
          title: g.project_id ? reqName(g) : t('No requirement'),
          color: g.project_id ? g.color || UNSORTED_COLOR : UNSORTED_COLOR,
          docs: g.docs.filter((d) => matches(d, q)),
        }))
        .filter((g) => g.docs.length || !q);
      return {
        key,
        name: info?.name || key || t('Other'),
        color: info?.color || UNSORTED_COLOR,
        groups,
      };
    })
    .filter((s) => s.groups.length);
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
