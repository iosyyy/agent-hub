// The Usage page's chart as data: columns (days or hours), series in colour order, stacks, axis steps.
import type { SpendDay, SpendHour, SpendModel, SpendPart } from '@shared/types';

import { t } from '@/i18n';

import { money, tokensText } from './spend';

/** What the chart and the bars measure: list price, plan quota in plan money, tokens. */
export type Measure = 'cost' | 'plan' | 'tokens';
export const fmt = (v: number, m: Measure): string => (m === 'tokens' ? tokensText(v) : money(v));

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const at = (day: string): Date => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
};
/** "12-20". */
export const shortDay = (day: string): string => day.slice(5);
/** "Sun 12-20". */
export const longDay = (day: string): string =>
  `${t(WEEKDAYS[at(day).getDay()]!)} ${shortDay(day)}`;

export const OTHER = 'other';
/** One column of the chart: a day or an hour. */
export type Col = { id: string; label: string; title: string; parts: Record<string, SpendPart> };

export const dayCols = (days: SpendDay[]): Col[] =>
  days.map((d) => ({
    id: d.day,
    label: days.length > 7 ? shortDay(d.day) : longDay(d.day).replace(' ', '\n'),
    title: longDay(d.day),
    parts: d.models,
  }));

const hh = (h: number): string => String(h % 24).padStart(2, '0');
export const hourCols = (hours: SpendHour[]): Col[] =>
  hours.map((h) => ({
    id: String(h.hour),
    label: hh(h.hour),
    title: `${hh(h.hour)}:00–${hh(h.hour + 1)}:00`,
    parts: h.models,
  }));

export type Series = { id: string; label: string; slot: number | null; value: number };

export const modelValue = (x: SpendModel, m: Measure): number => x[m] ?? 0;

/** Models with usage that the measure has no figure for (no price, or no quota data): said under the chart, because a
 *  model that is just missing looks as if it had not been counted. A free model has one: nothing. */
export const unmeasured = (models: SpendModel[], m: Measure): SpendModel[] =>
  models.filter((x) => x[m] === null && x.tokens > 0).sort((a, b) => b.tokens - a.tokens);

/** The chart's series in colour order (the stack from the bottom up): the models with a colour, then Other. */
export function series(models: SpendModel[], m: Measure): Series[] {
  const own = models
    .filter((x) => x.slot !== null && modelValue(x, m) > 0)
    .sort((a, b) => a.slot! - b.slot!)
    .map((x) => ({ id: x.model, label: x.model, slot: x.slot, value: modelValue(x, m) }));
  const rest = models.filter((x) => x.slot === null).reduce((n, x) => n + modelValue(x, m), 0);
  return rest > 0 ? [...own, { id: OTHER, label: t('Other'), slot: null, value: rest }] : own;
}

export const color = (slot: number | null | undefined): string =>
  slot === null || slot === undefined ? 'var(--viz-other)' : `var(--viz-${slot})`;

/** A column's values per series (hidden ones left out), in series order. */
export function stackOf(
  col: Col,
  all: Series[],
  m: Measure,
  hidden: ReadonlySet<string>,
): Series[] {
  const known = new Set(all.map((s) => s.id));
  const sums = new Map<string, number>();
  for (const [model, p] of Object.entries(col.parts)) {
    const id = known.has(model) ? model : OTHER;
    sums.set(id, (sums.get(id) ?? 0) + p[m]);
  }
  return all
    .filter((s) => !hidden.has(s.id) && (sums.get(s.id) ?? 0) > 0)
    .map((s) => ({ ...s, value: sums.get(s.id)! }));
}

/** 0 and up to five round steps that reach the largest value. */
export function ticks(max: number): number[] {
  if (!(max > 0)) return [0];
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * pow).find((s) => s >= raw)!;
  const out = [0];
  while (out[out.length - 1]! < max) out.push(Number((out.length * step).toPrecision(12)));
  return out;
}

export function tickText(v: number, m: Measure): string {
  if (m !== 'tokens') return `$${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  const [n, unit] =
    v >= 1e9 ? [v / 1e9, 'B'] : v >= 1e6 ? [v / 1e6, 'M'] : v >= 1e3 ? [v / 1e3, 'K'] : [v, ''];
  return `${Number(n.toPrecision(4))}${unit}`;
}

export function percent(v: number, all: number): string {
  if (!(all > 0) || !(v > 0)) return '0%';
  const p = (v / all) * 100;
  return p < 0.1 ? '<0.1%' : `${p.toFixed(1)}%`;
}

/** The share of input that came from the cache, in percent; null without any input. */
export function cacheHit(models: SpendModel[]): number | null {
  const read = models.reduce((n, x) => n + x.cache_read, 0);
  const all = models.reduce((n, x) => n + x.cache_read + x.cache_write + x.input, 0);
  return all > 0 ? (read / all) * 100 : null;
}

export const peak = (days: SpendDay[], m: Measure): SpendDay | null =>
  days.reduce<SpendDay | null>((a, d) => (d[m] > (a?.[m] ?? 0) ? d : a), null);
