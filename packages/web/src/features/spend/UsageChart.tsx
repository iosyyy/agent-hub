'use client';

import { type CSSProperties, useEffect, useRef, useState } from 'react';

import { t } from '@/i18n';
import { stillMotion } from '@/lib/motion';

import { type BarsInput, barsOption, type Drawn, PLOT, sumsOf } from './bars';
import { type Col, color, fmt, type Measure, percent, type Series, stackOf } from './chart';
import type { Bars } from './echarts-bars';

type Shown = Omit<BarsInput, 'narrow' | 'still'>;

/** The drawn part: ECharts, loaded when it is first needed. It only draws; the columns over it take the pointer and the
 *  keyboard. */
function Drawing({ cols, all, measure, hidden, focus }: Shown) {
  const box = useRef<HTMLDivElement>(null);
  const bars = useRef<Bars | null>(null);
  const latest = useRef<Shown>({ cols, all, measure, hidden, focus });
  const drawn = useRef<Drawn | null>(null);
  const draw = () => {
    if (!bars.current) return;
    const input = { ...latest.current, narrow: window.innerWidth <= 580, still: stillMotion() };
    const next = barsOption(input, drawn.current);
    drawn.current = next.drawn;
    bars.current.set(next.option);
  };
  // a hovered column renders this again with the same data: nothing to draw then
  useEffect(() => {
    latest.current = { cols, all, measure, hidden, focus };
    draw();
  }, [cols, all, measure, hidden, focus]);
  useEffect(() => {
    let gone = false;
    let watch: ResizeObserver | undefined;
    void import('./echarts-bars').then(({ mount }) => {
      if (gone || !box.current) return;
      bars.current = mount(box.current);
      draw();
      if (typeof ResizeObserver === 'function') {
        watch = new ResizeObserver(() => bars.current?.resize());
        watch.observe(box.current);
      }
    });
    return () => {
      gone = true;
      watch?.disconnect();
      bars.current?.dispose();
      bars.current = null;
      drawn.current = null;
    };
  }, []);
  return <div className="uc-draw" ref={box} aria-hidden="true" />;
}

/**
 * Stacked columns, one per day or hour, coloured by model. Hover or focus a column for its figures; a click opens the
 * day. The legend hides and shows a model; `focus` (a hovered legend entry or table row) dims the others. `every` is all
 * models of the range, `all` those with a value in the current measure: a switch moves the bars instead of redrawing them.
 */
export function UsageChart({
  cols,
  every,
  all,
  measure,
  focus,
  onFocus,
  onOpen,
}: {
  cols: Col[];
  every: Series[];
  all: Series[];
  measure: Measure;
  focus: string | null;
  onFocus: (id: string | null) => void;
  onOpen?: (id: string) => void;
}) {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [hot, setHot] = useState<number | null>(null);
  const { sums } = sumsOf({ cols, all: every, measure, hidden });
  const total = all.reduce((n, s) => n + s.value, 0);
  const flip = (id: string) =>
    setHidden((old) => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const tip = hot === null ? undefined : cols[hot];
  const shown = tip ? stackOf(tip, every, measure, hidden).sort((a, b) => b.value - a.value) : [];

  return (
    <>
      <div className="uc" style={{ '--n': cols.length, height: PLOT.height } as CSSProperties}>
        <Drawing cols={cols} all={every} measure={measure} hidden={hidden} focus={focus} />
        <div
          className="uc-plot"
          role="group"
          aria-label={t('Usage by model')}
          onMouseLeave={() => setHot(null)}
        >
          {cols.map((c, n) => {
            const common = {
              className: 'uc-col',
              'aria-label': `${c.title} · ${fmt(sums[n]!, measure)}`,
              onMouseEnter: () => setHot(n),
              onFocus: () => setHot(n),
              onBlur: () => setHot(null),
            };
            return onOpen ? (
              <button
                type="button"
                key={c.id}
                onClick={() => {
                  setHot(null);
                  onOpen(c.id);
                }}
                {...common}
              />
            ) : (
              <span key={c.id} role="img" tabIndex={0} {...common} />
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
