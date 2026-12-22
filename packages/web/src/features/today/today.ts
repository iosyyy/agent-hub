// The Today page's data (GET /api/v2/today, docs/api-v3.md § N) and the pure helpers that turn it into rows.
import type { Today, TodayDone, TodayNeed, TodaySeenReply } from '@shared/types';

import { t, tn } from '@/i18n';
import { read, write } from '@/lib/api';
import { hhmm, type Tone } from '@/lib/board';

type Fetch = typeof fetch;

export const getToday = (space = '', fetchImpl?: Fetch, signal?: AbortSignal) =>
  read<Today>(
    `/api/v2/today${space ? `?space=${encodeURIComponent(space)}` : ''}`,
    fetchImpl,
    signal,
  );
export const markTodaySeen = (fetchImpl?: Fetch) =>
  write<TodaySeenReply>('POST', '/api/v2/today/seen', {}, fetchImpl);

export const usd = (v: number | null | undefined) => `$${(Number(v) || 0).toFixed(2)}`;

/** Rows a list shows before "N more". */
export const DONE_ROWS = 3;

const pad = (n: number) => String(n).padStart(2, '0');
const dayOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** "today 09:12", "yesterday 22:40", else "12-20 22:40" (the browser's own time zone). */
export function whenText(ts: number, now: number): string {
  const d = new Date(ts * 1000);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const days = Math.round((dayOf(new Date(now * 1000)) - dayOf(d)) / 86_400_000);
  if (days === 0) return t('today {time}', { time });
  if (days === 1) return t('yesterday {time}', { time });
  return hhmm(ts);
}

/** The line next to the title: since the last "Mark all as seen", or the last 24 hours when never marked. */
export const sinceText = (seenAt: number | null | undefined, now: number): string =>
  seenAt
    ? t('Since you last looked ({when})', { when: whenText(seenAt, now) })
    : t('Last 24 hours');

/** The agent's own progress as the cards write it: "72%" for a percent, "3/5" for steps. */
export function progressText(p: string | null | undefined): string {
  if (!p) return '';
  if (/^\d+\/\d+$/.test(p)) return p;
  const n = Number(p);
  return Number.isFinite(n) ? `${Math.max(0, Math.min(100, Math.round(n)))}%` : '';
}

export type RowLine = {
  tone: Tone | 'blue' | 'none';
  /** The one-word state on the left. */
  status: string;
  text: string;
  /** Shown in a code font after the text (what an approval wants to run). */
  code?: string;
};

/** The task as a row names it: its ID, else its title. */
const who = (r: { key: string; title: string }) => r.key || r.title || t('Untitled');

export function needLine(n: TodayNeed): RowLine {
  const key = who(n);
  switch (n.kind) {
    case 'approval': {
      const tool = n.tool ?? '';
      const what = n.summary
        ? tool && tool !== 'Bash'
          ? `${tool} ${n.summary}`
          : n.summary
        : tool;
      return {
        tone: 'warn',
        status: t('Approve'),
        text: t('{key} wants to run', { key }),
        code: what,
      };
    }
    case 'dispatch':
      return {
        tone: 'warn',
        status: t('Approve'),
        text: t('{key} wants to start {profile}', { key, profile: n.profile ?? '' }),
      };
    case 'question':
      return {
        tone: 'warn',
        status: t('Answer'),
        text: n.text
          ? t('{key} asks: {text}', { key, text: n.text })
          : t('{key} is waiting for your reply', { key }),
      };
    case 'ci_failed': {
      const names = (n.failed ?? []).slice(0, 2).join(', ');
      const num = n.pr?.number ?? 0;
      return {
        tone: 'bad',
        status: t('CI failed'),
        text: names
          ? t("{key}'s PR #{num}: {names} failed", { key, num, names })
          : tn(
              n.fail ?? 0,
              "{key}'s PR #{num}: {n} check failed",
              "{key}'s PR #{num}: {n} checks failed",
              { key, num },
            ),
      };
    }
    default:
      return {
        tone: 'bad',
        status: t('Maybe stuck'),
        text: t('{key} is In progress but quiet for {min} min', { key, min: n.minutes ?? 0 }),
      };
  }
}

export function doneStatus(d: Pick<TodayDone, 'kind'>): Pick<RowLine, 'tone' | 'status'> {
  if (d.kind === 'merged') return { tone: 'ok', status: t('Merged') };
  if (d.kind === 'review') return { tone: 'blue', status: t('In review') };
  return { tone: 'ok', status: t('Done') };
}

export type HourBar = { hour: number; pct: number; ahead: boolean };

/** Today's spend per local hour as bar heights (percent of the busiest hour); `ahead` = this hour or later. */
export function hourBars(hours: number[] | null | undefined, now: number): HourBar[] {
  if (!hours || hours.length !== 24) return [];
  const max = Math.max(...hours, 0);
  const cur = new Date(now * 1000).getHours();
  return hours.map((v, hour) => ({
    hour,
    pct: max > 0 ? Math.round((Math.max(0, v) / max) * 100) : 0,
    ahead: hour >= cur,
  }));
}
