'use client';

import { type CSSProperties, useState } from 'react';

import { t } from '@/i18n';

import {
  type Col,
  color,
  fmt,
  type Measure,
  percent,
  type Series,
  stackOf,
  ticks,
  tickText,
} from './chart';

/**
 * Stacked columns, one per day or hour, coloured by model. Hover or focus a column for its figures; a click opens the
 * day. The legend hides and shows a model; `focus` (a hovered legend entry or table row) dims the others.
 */
export function UsageChart({
  cols,
  all,
  measure,
  focus,
  onFocus,
  onOpen,
}: {
  cols: Col[];
  all: Series[];
  measure: Measure;
  focus: string | null;
  onFocus: (id: string | null) => void;
  onOpen?: (id: string) => void;
}) {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [hot, setHot] = useState<number | null>(null);
  const stacks = cols.map((c) => stackOf(c, all, measure, hidden));
  const sums = stacks.map((s) => s.reduce((n, x) => n + x.value, 0));
  const marks = ticks(Math.max(0, ...sums));
  const top = marks[marks.length - 1] || 1;
  const total = all.reduce((n, s) => n + s.value, 0);
  const every = cols.length > 24 ? 3 : cols.length > 12 ? 2 : 1;
  const flip = (id: string) =>
    setHidden((old) => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const tip = hot === null ? undefined : cols[hot];
  const shown = hot === null ? [] : [...(stacks[hot] ?? [])].sort((a, b) => b.value - a.value);

  return (
    <>
      <div className="uc" style={{ '--n': cols.length } as CSSProperties}>
        <div className="uc-y" aria-hidden="true">
          {marks.map((v) => (
            <span key={v} style={{ bottom: `${(v / top) * 100}%` }}>
              {tickText(v, measure)}
            </span>
          ))}
        </div>
        <div
          className="uc-plot"
          role="group"
          aria-label={t('Usage by model')}
          onMouseLeave={() => setHot(null)}
        >
          {marks.map((v) => (
            <i className="uc-grid" key={v} style={{ bottom: `${(v / top) * 100}%` }} />
          ))}
          {cols.map((c, n) => {
            const common = {
              className: 'uc-col',
              'aria-label': `${c.title} · ${fmt(sums[n]!, measure)}`,
              onMouseEnter: () => setHot(n),
              onFocus: () => setHot(n),
              onBlur: () => setHot(null),
            };
            const bar = (
              <span className="uc-bar">
                {[...stacks[n]!].reverse().map((s) => (
                  <i
                    key={s.id}
                    className={focus && focus !== s.id ? 'dim' : undefined}
                    style={{ height: `${(s.value / top) * 100}%`, background: color(s.slot) }}
                  />
                ))}
              </span>
            );
            return onOpen ? (
              <button type="button" key={c.id} onClick={() => onOpen(c.id)} {...common}>
                {bar}
              </button>
            ) : (
              <span key={c.id} role="img" tabIndex={0} {...common}>
                {bar}
              </span>
            );
          })}
          {tip && hot !== null && shown.length ? (
            <div
              className={hot >= cols.length / 2 ? 'uc-tip left' : 'uc-tip'}
              style={{ '--at': hot } as CSSProperties}
              role="status"
            >
              <b>{tip.title}</b>
              {shown.map((s) => (
                <span key={s.id}>
                  <i style={{ background: color(s.slot) }} />
                  <span className="n">{s.label}</span>
                  <span className="v">{fmt(s.value, measure)}</span>
                </span>
              ))}
              <span className="sum">
                <span className="n">{t('Total')}</span>
                <span className="v">{fmt(sums[hot]!, measure)}</span>
              </span>
            </div>
          ) : null}
        </div>
        <div className="uc-x" aria-hidden="true">
          {cols.map((c, n) => (
            <span key={c.id}>{n % every === 0 ? c.label : ''}</span>
          ))}
        </div>
      </div>
      <div className="uc-legend">
        {all.map((s) => (
          <button
            type="button"
            key={s.id}
            aria-pressed={!hidden.has(s.id)}
            title={hidden.has(s.id) ? t('Show') : t('Hide')}
            onClick={() => flip(s.id)}
            onMouseEnter={() => onFocus(s.id)}
            onMouseLeave={() => onFocus(null)}
          >
            <i style={{ background: color(s.slot) }} />
            {s.label} <span>{percent(s.value, total)}</span>
          </button>
        ))}
        {hidden.size ? (
          <button type="button" className="all" onClick={() => setHidden(new Set())}>
            {t('Show all')}
          </button>
        ) : null}
      </div>
    </>
  );
}
