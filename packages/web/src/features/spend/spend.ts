// Pure helpers of the Usage page: money and token text, bar sizes, row names and links (the chart's: chart.ts).
import type {
  AgentVendorName,
  SpendNotCounted,
  SpendRange,
  SpendReport,
  SpendRequirement,
  SpendSession,
  SpendTier,
} from '@shared/types';

import { t, tn } from '@/i18n';

export type { SpendNotCounted, SpendRange, SpendReport, SpendRequirement, SpendTier };

const DOT = ' · ';

export const RANGES: readonly SpendRange[] = ['today', '7d', '30d'];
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

/** Where the last choice of measure is kept in the browser. */
export const MEASURE_KEY = 'ah.usage.measure';
export const MEASURES = ['plan', 'cost', 'tokens'] as const;
export const measureLabel = (m: (typeof MEASURES)[number]): string =>
  m === 'cost' ? t('API billing') : m === 'plan' ? t('Plan quota') : t('Tokens');

const VENDOR: Record<AgentVendorName, string> = { claude: 'Claude', openai: 'Codex', gemini: 'Gemini' };
export const vendorLabel = (v: AgentVendorName): string => VENDOR[v];

/** Plan money as a share of what the plans cost a month: $81 of two $100 plans is "41%". */
export function planPercent(usd: number, month: number): string {
  const p = month > 0 ? (usd / month) * 100 : 0;
  return p > 0 && p < 1 ? '<1%' : `${Math.round(p).toLocaleString('en-US')}%`;
}

/** The meter's colour: nearly full is a warning, full is an error. */
export const quotaTone = (used: number | null): 'ok' | 'warn' | 'bad' =>
  (used ?? 0) >= 95 ? 'bad' : (used ?? 0) >= 80 ? 'warn' : 'ok';

const two = (n: number): string => String(n).padStart(2, '0');
/** "12-27 09:58", local time. */
export function whenText(ts: number): string {
  const d = new Date(ts * 1000);
  return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

export const sessionName = (s: Pick<SpendSession, 'title'>): string =>
  s.title.trim() || t('Untitled conversation');
export const sessionHref = (s: Pick<SpendSession, 'issue_id'>): string | undefined =>
  s.issue_id ? taskHref(s.issue_id) : undefined;
