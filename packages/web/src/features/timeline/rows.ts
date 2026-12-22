// The timeline's rows as data (design U1): which events are important, how repeats fold, and what a row says.
// No page state here: the requirement page draws the same rows (EventRow.tsx).
import type { Board, BoardEvent, Issue, TimelineEvent } from '@shared/types';

import { agentShort, checksText } from '@/features/prs/prs';
import { t } from '@/i18n';
import { hhmm, repoShort, taskId } from '@/lib/board';
import { titleText } from '@/views/bits';

/** A conversation ending a turn (the server tells it apart from `run_done`, a hub run that finished). It happens all day
 *  and does not change the task's state. */
export const TURN_KIND = 'turn_done';

/** What "Important" shows: the events that change where a task stands. */
export const IMPORTANT = ['merged', 'ci_red', 'needs_attention', 'review', 'done'] as const;
export const isImportant = (kind: string) => (IMPORTANT as readonly string[]).includes(kind);

/** Events that say nothing about the task's state: they fold across each other. */
const QUIET = new Set([TURN_KIND, 'progress', 'start']);

export type RowTone = 'ok' | 'bad' | 'warn' | 'blue' | '';
const KINDS: Record<string, { word: () => string; tone: RowTone }> = {
  merged: { word: () => t('Merged'), tone: 'ok' },
  ci_red: { word: () => t('CI failed'), tone: 'bad' },
  needs_attention: { word: () => t('Needs you'), tone: 'warn' },
  review: { word: () => t('Moved to In review'), tone: 'blue' },
  done: { word: () => t('Done'), tone: 'ok' },
  [TURN_KIND]: { word: () => t('Turn finished'), tone: '' },
  progress: { word: () => t('Progress'), tone: 'blue' },
  start: { word: () => t('Started'), tone: '' },
  run_done: { word: () => t('Run finished'), tone: '' },
  run_failed: { word: () => t('Failed'), tone: 'bad' },
  pr_ready: { word: () => t('Ready to merge'), tone: '' },
  major: { word: () => t('Breakthrough'), tone: '' },
  ai_filed: { word: () => t('Filed by AI'), tone: '' },
};

/** Local calendar day label: Today / Yesterday / M/D (with the year when it is not this year's). */
export function dayLabel(ts: number, now: number): string {
  const d = new Date(ts * 1000);
  const n = new Date(now * 1000);
  const diff = daysAgo(ts, now);
  if (diff === 0) return t('Today');
  if (diff === 1) return t('Yesterday');
  const md = t('{v0}/{v1}', { v0: d.getMonth() + 1, v1: d.getDate() });
  return d.getFullYear() === n.getFullYear() ? md : t('{md}, {v0}', { v0: d.getFullYear(), md });
}

/** Whole local calendar days between a time and now (0 = today). */
export function daysAgo(ts: number, now: number): number {
  const start = (s: number) => {
    const x = new Date(s * 1000);
    return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  };
  return Math.round((start(now) - start(ts)) / 86400000);
}

/** 15:02 (local). */
export function clockTime(ts: number): string {
  const d = new Date(ts * 1000);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** The time of a row that has no day heading over it: 15:02, Yesterday 15:02, 12-18 15:02. */
export function dayTime(ts: number, now: number): string {
  const n = daysAgo(ts, now);
  return n === 0 ? clockTime(ts) : n === 1 ? `${t('Yesterday')} ${clockTime(ts)}` : hhmm(ts);
}

const newestFirst = (a: { ts: number; id: number }, b: { ts: number; id: number }) => b.ts - a.ts || b.id - a.id;

/** Events newest first, cut into days. */
export function groupByDay<E extends { ts: number; id: number }>(evs: E[], now: number): { day: string; items: E[] }[] {
  const out: { day: string; items: E[] }[] = [];
  for (const e of evs.slice().sort(newestFirst)) {
    const day = dayLabel(e.ts, now);
    const last = out[out.length - 1];
    if (last && last.day === day) last.items.push(e);
    else out.push({ day, items: [e] });
  }
  return out;
}

/** Events newest first, one group per task, the task with the newest event first. */
export function groupByTask(evs: TimelineEvent[]): { issueId: string; items: TimelineEvent[] }[] {
  const by = new Map<string, TimelineEvent[]>();
  for (const e of evs.slice().sort(newestFirst)) by.set(e.issue_id, [...(by.get(e.issue_id) ?? []), e]);
  return [...by].map(([issueId, items]) => ({ issueId, items }));
}

export type Folded = { e: TimelineEvent; count: number; oldest: number };

/** What makes two events of a task the same line. A finished turn always is, whatever its text (a renamed task or a cost
 *  in it is still the same event). */
const sameLine = (e: TimelineEvent) =>
  e.kind === TURN_KIND
    ? TURN_KIND
    : [e.kind, e.text, e.progress ?? '', e.detail ?? '', e.wants?.summary ?? ''].join('\n');

/** Folds each task's back-to-back repeats (newest first) into the newest one, with a count and the earliest time: the
 *  same event again, or one more finished turn. "Back-to-back" is per task, so other tasks' events in between do not
 *  break a run. An event that changes the task's state does; a progress note between two turns does not. */
export function foldRepeats(items: TimelineEvent[]): Folded[] {
  const out: Folded[] = [];
  const open = new Map<string, Map<string, Folded>>();
  for (const e of items) {
    const rows = open.get(e.issue_id) ?? new Map<string, Folded>();
    const key = sameLine(e);
    const prev = rows.get(key);
    if (prev) {
      prev.count += 1;
      prev.oldest = e.ts;
      // for a state change, "back-to-back" is the newest line only
      if (!QUIET.has(e.kind)) open.set(e.issue_id, new Map([[key, prev]]));
      continue;
    }
    const row = { e, count: 1, oldest: e.ts };
    out.push(row);
    const lines = QUIET.has(e.kind) ? new Map([...rows].filter(([, r]) => QUIET.has(r.e.kind))) : new Map<string, Folded>();
    open.set(e.issue_id, lines.set(key, row));
  }
  return out;
}

/** The board payload's newest events as timeline rows: what the page shows while the events route does not answer (the
 *  sample board, an older hub). */
export function fromBoardEvents(events: BoardEvent[]): TimelineEvent[] {
  return events
    .filter((e) => e.ref.startsWith('issue:'))
    .map((e) => {
      const tail = e.text.split(' · ').slice(1).join(' · ');
      const pr = e.kind === 'ci_red' || e.kind === 'pr_ready' ? /^(\S+)#(\d+)$/.exec(tail) : null;
      return {
        id: e.id,
        ts: e.ts,
        kind: e.kind,
        issue_id: e.ref.slice('issue:'.length),
        text: e.text,
        ...(pr ? { pr: { url: '', repo: pr[1]!, number: Number(pr[2]), title: '' } } : {}),
        ...(e.kind === 'major' && tail ? { detail: tail } : {}),
      };
    });
}

export type EventLine = {
  id: number;
  kind: string;
  /** The kind in words, and its colour. */
  word: string;
  tone: RowTone;
  /** A state change: big dot, bold text. */
  big: boolean;
  time: string;
  issueId: string;
  /** The text after the kind word; starts with the task ID. */
  text: string;
  /** The grey second line; '' without one. */
  detail: string;
  count: number;
};

/** What the row says about its task, without the ID. `title` = the text is only the task's own title. */
function subject(e: TimelineEvent, title: string): { text: string; sep: string; title?: boolean } {
  const pr = e.pr ? `${repoShort(e.pr.repo)} #${e.pr.number}` : '';
  if (e.kind === 'ci_red' && pr) return { text: pr, sep: ' · ' };
  if (pr) return { text: e.pr!.title ? `${pr} ${e.pr!.title}` : pr, sep: ' · ' };
  if (e.wants) {
    const { kind, tool, summary } = e.wants;
    if (kind === 'dispatch') return { text: t('wants to start {what}', { what: summary }), sep: ' ' };
    return {
      text:
        tool === 'Bash' && summary
          ? t('wants to run {what}', { what: summary })
          : t('wants to use {what}', { what: [tool, summary].filter(Boolean).join(' ') }),
      sep: ' ',
    };
  }
  if (e.kind === 'progress') {
    const p = e.progress && !e.progress.includes('/') ? `${e.progress}%` : (e.progress ?? '');
    return { text: [p, e.detail].filter(Boolean).join(' · '), sep: ' ' };
  }
  if (e.kind === 'major' && e.detail) return { text: e.detail, sep: ' · ' };
  return { text: title, sep: ' ', title: true };
}

/** The task ID before a text, unless the text (a title) already starts with it. */
export const withId = (id: string, text: string, sep = ' ') =>
  !id || text.toUpperCase().startsWith(id.toUpperCase()) ? text : `${id}${sep}${text}`;

/** One row in words. `bare` leaves out what a heading over the rows already says (the task's ID and title). */
export function eventLine(
  f: Folded,
  issue: Pick<Issue, 'key' | 'num' | 'space' | 'seq' | 'title'> | undefined,
  now: number,
  opts: { bare?: boolean; dated?: boolean } = {},
): EventLine {
  const { e, count, oldest } = f;
  const k = KINDS[e.kind];
  const at = opts.dated ? (ts: number) => dayTime(ts, now) : clockTime;
  const s = subject(e, titleText(issue?.title));
  const id = issue ? taskId(issue) : '';
  const who =
    e.kind === 'start' && e.by ? (e.claimed ? t('{agent} claimed it', { agent: agentShort(e.by, e.by) }) : e.by) : '';
  const body = opts.bare && s.title ? '' : s.text;
  const head = opts.bare || !id ? body : withId(id, body, s.sep);
  const said = e.ci ? checksText({ ci: e.ci }) : e.kind === 'progress' || e.kind === 'major' ? '' : (e.detail ?? '');
  const times =
    count > 1 && at(e.ts) !== at(oldest) ? t('latest {v0}, earliest {v1}', { v0: at(e.ts), v1: at(oldest) }) : '';
  return {
    id: e.id,
    kind: e.kind,
    word: k ? k.word() : e.kind,
    tone: k?.tone ?? '',
    big: isImportant(e.kind),
    time: at(e.ts),
    issueId: e.issue_id,
    text: [head, who].filter(Boolean).join(' · '),
    detail: [said, times].filter(Boolean).join(' · '),
    count,
  };
}

/** The tasks of the board by id, for eventLine. */
export const issuesById = (board: Board | undefined) => new Map((board?.issues ?? []).map((i) => [i.id, i]));
