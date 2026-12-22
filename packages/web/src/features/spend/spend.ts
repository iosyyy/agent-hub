// Pure helpers of the Spend page (design T3): money and token text, day labels, bar sizes, row names and links.
import type {
  AgentVendorName,
  SpendDay,
  SpendNotCounted,
  SpendRange,
  SpendReport,
  SpendRequirement,
  SpendTier,
} from '@shared/types';

import { t, tn } from '@/i18n';

export type { SpendDay, SpendNotCounted, SpendRange, SpendReport, SpendRequirement, SpendTier };

const DOT = ' · ';

export const RANGES: readonly SpendRange[] = ['today', '7d', '30d'];
/** Stack order in a day's bar, top to bottom (design T3), and the legend's order, left to right. */
export const STACK: readonly AgentVendorName[] = ['gemini', 'openai', 'claude'];
export const LEGEND: readonly { vendor: AgentVendorName; label: string }[] = [
  { vendor: 'claude', label: 'Claude' },
  { vendor: 'openai', label: 'Codex' },
  { vendor: 'gemini', label: 'Gemini' },
];

export const rangeLabel = (r: SpendRange): string =>
  r === 'today' ? t('Today') : r === '7d' ? t('7 days') : t('30 days');

export const totalLabel = (r: SpendRange): string =>
  r === 'today' ? t('Total today') : r === '7d' ? t('Total, 7 days') : t('Total, 30 days');

/** "$41.80"; from $1,000 up no cents ("$1,893"); a cost below one cent is "<$0.01", never "$0.00". */
export function money(v: number): string {
  const n = Number(v) || 0;
  if (n > 0 && n < 0.005) return '<$0.01';
  if (n >= 1000) return `$${Math.round(n).toLocaleString('en-US')}`;
  return `$${n.toFixed(2)}`;
}

/** "38.2M", "8.67B", "12.3K", "950". */
export function tokensText(n: number): string {
  const v = Number(n) || 0;
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/** Under a bar: the weekday for a week, the day of the month for 30 days, "Today" for one day. */
export function dayLabel(day: string, range: SpendRange): string {
  const [y, m, d] = day.split('-').map(Number);
  if (range === 'today') return t('Today');
  if (range === '30d') return String(d ?? '');
  return t(WEEKDAYS[new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1).getDay()]!);
}

/** Heights (percent of the chart) of a day's stack, in STACK order; the tallest day fills the chart. */
export function stack(day: SpendDay, max: number): { vendor: AgentVendorName; pct: number }[] {
  return STACK.map((vendor) => ({
    vendor,
    pct: max > 0 ? Math.max(0, ((day.vendors[vendor] ?? 0) / max) * 100) : 0,
  }));
}

export const maxDay = (days: SpendDay[]): number => Math.max(0, ...days.map((d) => d.cost));

/** A row's bar: its share of the most expensive row, in percent (a row with any cost shows at least a sliver). */
export function share(cost: number, max: number): number {
  if (!(max > 0) || !(cost > 0)) return 0;
  return Math.max(2, Math.round((cost / max) * 100));
}

export function requirementName(r: Pick<SpendRequirement, 'id' | 'title' | 'key'>): string {
  if (!r.id) return t('Unsorted');
  const title = (r.title ?? '').trim() || t('Untitled requirement');
  return r.key && !title.toUpperCase().startsWith(r.key.toUpperCase()) ? `${r.key} ${title}` : title;
}

export const requirementHref = (r: Pick<SpendRequirement, 'id'>): string =>
  r.id ? `/project?id=${encodeURIComponent(r.id)}` : '/inbox';

/** The filtered list of the tasks an agent of this tier worked on. */
export const tierHref = (r: Pick<SpendTier, 'tier'>): string => `/list?agent=${encodeURIComponent(r.tier)}`;

export const taskHref = (id: string): string => `/issue?id=${encodeURIComponent(id)}`;

export function notCountedText(n: SpendNotCounted): string {
  return n.reason === 'no_price'
    ? `${t('no price')}${DOT}${t('{v0} tokens', { v0: tokensText(n.tokens) })}`
    : `${t('no usage data')}${DOT}${tn(n.count, '{n} conversation', '{n} conversations')}`;
}

/** The chart for screen readers: "Mon $5.20, Tue $0.00, …". */
export function chartSummary(r: Pick<SpendReport, 'by_day' | 'range'>): string {
  return r.by_day.map((d) => `${dayLabel(d.day, r.range)} ${money(d.cost)}`).join(t(', '));
}
