// Pure helpers for the changes view: the file tree, split-view pairing, where a comment anchors, totals.
import type { DiffFile, DiffLine, Hunk, ReviewComment, Side } from '../workspace-tabs/types';

export type TreeGroup = { dir: string; files: DiffFile[] };

/** Files grouped by directory (one level, like the draft), directories and files sorted by path. */
export function buildTree(files: DiffFile[]): TreeGroup[] {
  const by = new Map<string, DiffFile[]>();
  for (const f of files) {
    const i = f.path.lastIndexOf('/');
    const dir = i >= 0 ? f.path.slice(0, i) : '';
    const list = by.get(dir) ?? [];
    list.push(f);
    by.set(dir, list);
  }
  return [...by.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([dir, list]) => ({ dir, files: list.sort((x, y) => x.path.localeCompare(y.path)) }));
}

export const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1);

export type SplitRow = { left: DiffLine | null; right: DiffLine | null };

/**
 * Side-by-side rows: context lines on both sides; within a change block, the n-th deleted line sits next to the n-th
 * added line, and the longer side keeps going with an empty cell opposite.
 */
export function splitRows(h: Hunk): SplitRow[] {
  const out: SplitRow[] = [];
  const ls = h.lines;
  let i = 0;
  while (i < ls.length) {
    const l = ls[i]!;
    if (l.t === ' ') {
      out.push({ left: l, right: l });
      i++;
      continue;
    }
    const dels: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (i < ls.length && ls[i]!.t === '-') dels.push(ls[i++]!);
    while (i < ls.length && ls[i]!.t === '+') adds.push(ls[i++]!);
    for (let k = 0; k < Math.max(dels.length, adds.length); k++)
      out.push({ left: dels[k] ?? null, right: adds[k] ?? null });
  }
  return out;
}

export type Anchor = { side: Side; line: number };

/** Where a comment on this line lands: the new file's line when it has one, else (a deleted line) the old file's. */
export function anchorOf(l: DiffLine): Anchor | null {
  if (l.b !== null) return { side: 'new', line: l.b };
  if (l.a !== null) return { side: 'old', line: l.a };
  return null;
}

export const anchorKey = (a: Anchor) => `${a.side}:${a.line}`;

/** Comments of one file keyed by anchor ("new:45"). */
export function commentsByAnchor(
  comments: ReviewComment[],
  path: string,
): Map<string, ReviewComment[]> {
  const m = new Map<string, ReviewComment[]>();
  for (const c of comments) {
    if (c.path !== path) continue;
    const k = anchorKey({ side: c.side, line: c.line });
    m.set(k, [...(m.get(k) ?? []), c]);
  }
  return m;
}

export function totals(files: DiffFile[]) {
  return files.reduce((t, f) => ({ adds: t.adds + (f.adds ?? 0), dels: t.dels + (f.dels ?? 0) }), {
    adds: 0,
    dels: 0,
  });
}

export const unsent = (comments: ReviewComment[]) => comments.filter((c) => !c.sent);

/** The file to show first: the first one with comments not sent yet, else the first file. */
export function initialFile(files: DiffFile[], comments: ReviewComment[]): string {
  const pending = new Set(unsent(comments).map((c) => c.path));
  const sorted = buildTree(files).flatMap((g) => g.files);
  return (sorted.find((f) => pending.has(f.path)) ?? sorted[0])?.path ?? '';
}
