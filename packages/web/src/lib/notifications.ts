// The bell: which events count as unread, how they group by task, and what a row says. Pure.
//
// Three kinds count (while unread): a task that needs you (an approval or a question waits) or whose CI failed —
// only while that is still true of the task, the same rule as the sidebar's "Needs me" — and a hub run or a
// progress page that finished or failed. Everything else (a conversation ending a turn, a PR ready to merge, a
// breakthrough, a task the hub filed) is listed under Other and never counted.
import type { Board, BoardEvent, Issue } from '@shared/types';

import { issueById, needsMe, taskId } from './board';

/** Turn-by-turn churn: a session going Needs you -> Finished -> Needs you … (a turn ending reads `turn_done`;
 *  `run_done` is a hub run that finished, and older payloads used it for both). */
const CHURN = new Set(['needs_attention', 'run_done', 'turn_done']);

/** The bell's fold (the timeline has its own, features/timeline/rows.ts). Runs of one task's events (newest first)
 *  become one row that
 *  keeps them: three or more back-to-back turn events (Needs you / Turn finished), or two or more identical ones
 *  (the same text again, e.g. a repeated Waiting for your approval). */
export function foldChurn(items: BoardEvent[]): { e: BoardEvent; folded: BoardEvent[] }[] {
  const out: { e: BoardEvent; folded: BoardEvent[] }[] = [];
  let i = 0;
  while (i < items.length) {
    const head = items[i]!;
    let j = i + 1;
    // a turn run first, so Needs you / Finished of one task fold as one block even where two of them read the same
    if (CHURN.has(head.kind))
      while (j < items.length && items[j]!.ref === head.ref && CHURN.has(items[j]!.kind)) j++;
    if (j - i < 3) {
      j = i + 1;
      while (j < items.length && items[j]!.ref === head.ref && items[j]!.text === head.text) j++;
    }
    out.push({ e: head, folded: items.slice(i + 1, j) });
    i = j;
  }
  return out;
}

export type NoticeKind = 'needs' | 'ci' | 'run' | 'other';

export function noticeKind(kind: string): NoticeKind {
  if (kind === 'needs_attention' || kind === 'attention') return 'needs';
  if (kind === 'ci_red') return 'ci';
  if (kind === 'run_done' || kind === 'run_failed') return 'run';
  return 'other';
}

/** Whether an event of this kind still asks for attention, given its task as the board shows it now. */
export function stillCounts(kind: NoticeKind, i: Issue | undefined): boolean {
  if (kind === 'run') return true;
  if (kind === 'other' || !i || i.archived) return false;
  return kind === 'ci' ? !!i.ci_red : needsMe(i);
}

const SEP = ' · ';

/**
 * An event's text without the conversation title the server put in it ("Finished · <title>"): the row sits under
 * its task ("KEY · title"), so the title would only repeat a raw conversation name. What follows the title (the
 * question, a cost) is kept; texts that name something else (a tool, a PR) are left as they are.
 */
export function noticeText(e: Pick<BoardEvent, 'text'>, i: Issue | undefined): string {
  const at = e.text.indexOf(SEP);
  if (at < 0 || !i) return e.text;
  const label = e.text.slice(0, at);
  const rest = e.text.slice(at + SEP.length);
  const names = [i.title, i.key, taskId(i), ...i.workspaces.map((w) => w.title ?? '')]
    .map((x) => (x ?? '').trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  let tail: string | null = null;
  for (const n of names) {
    if (rest.startsWith(n)) {
      tail = rest.slice(n.length);
      break;
    }
    const cut = rest.indexOf('…'); // the server shortens long titles
    if (cut > 0 && n.startsWith(rest.slice(0, cut).trimEnd())) {
      tail = rest.slice(cut + 1);
      break;
    }
  }
  if (tail === null) return e.text;
  // the server writes ":" and "(" full-width in Chinese (U+FF1A, U+FF08)
  tail = tail.replace(/^\s*[:\uFF1A]\s*/, '').trim();
  if (!tail) return label;
  return /^[(\uFF08]/.test(tail) ? `${label} ${tail}` : `${label}${SEP}${tail}`;
}

export type NoticeRow = {
  e: BoardEvent;
  folded: BoardEvent[];
  kind: NoticeKind;
  /** Counts in the badge and is drawn as unread. */
  unread: boolean;
  text: string;
  issue?: Issue;
};
export type NoticeGroup = {
  issue: Issue;
  id: string;
  rows: NoticeRow[];
  unread: number;
  ts: number;
};
export type Notices = { groups: NoticeGroup[]; other: NoticeRow[]; unread: number };

const ids = (r: Pick<NoticeRow, 'e' | 'folded'>) => [r.e.id, ...r.folded.map((x) => x.id)];
export const rowIds = ids;
export const groupIds = (g: NoticeGroup) => g.rows.flatMap(ids);

/**
 * The bell's content: one group per task for the events that can count (newest group first; within a task,
 * back-to-back repeats fold into one row), then Other. `unread` is the badge: one per unread row.
 */
export function notices(b: Board | undefined, isUnread: (e: BoardEvent) => boolean): Notices {
  const evs = (b?.events ?? []).slice().sort((x, y) => y.ts - x.ts || y.id - x.id);
  const byTask = new Map<string, { issue: Issue; evs: BoardEvent[] }>();
  const rest: BoardEvent[] = [];
  const issueOf = (e: BoardEvent) =>
    e.ref.startsWith('issue:') ? issueById(b, e.ref.slice(6)) : undefined;
  for (const e of evs) {
    const i = issueOf(e);
    if (noticeKind(e.kind) === 'other' || !i) {
      rest.push(e);
      continue;
    }
    const g = byTask.get(i.id) ?? { issue: i, evs: [] };
    g.evs.push(e);
    byTask.set(i.id, g);
  }
  const row = (r: { e: BoardEvent; folded: BoardEvent[] }, i: Issue | undefined): NoticeRow => {
    const kind = noticeKind(r.e.kind);
    return {
      ...r,
      kind,
      issue: i,
      text: noticeText(r.e, i),
      unread: stillCounts(kind, i) && [r.e, ...r.folded].some(isUnread),
    };
  };
  const groups = [...byTask.values()].map(({ issue, evs: list }) => {
    const rows = foldChurn(list).map((r) => row(r, issue));
    return {
      issue,
      id: taskId(issue),
      rows,
      unread: rows.filter((r) => r.unread).length,
      ts: list[0]!.ts,
    };
  });
  groups.sort((x, y) => y.ts - x.ts);
  const other = foldChurn(rest).map((r) => row(r, issueOf(r.e)));
  return { groups, other, unread: groups.reduce((n, g) => n + g.unread, 0) };
}
