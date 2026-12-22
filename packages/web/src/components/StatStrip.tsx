'use client';

import './stat-strip.css';

import { type ReactNode, useRef } from 'react';

import { useRolling } from '@/lib/motion';

export type Stat = {
  label: string;
  value?: ReactNode;
  /** A figure that runs to its new value when it changes; `value` is then not needed. */
  num?: { v: number; format: (v: number) => string };
  /** One quiet line under the figure. */
  sub?: ReactNode;
  href?: string;
  title?: string;
  tone?: 'good';
};

function Rolling({ v, format }: { v: number; format: (v: number) => string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useRolling(ref, v, format);
  return <span ref={ref}>{format(v)}</span>;
}

/** The figures at the top of a page: one card, one cell per figure, hairlines between them. */
export function StatStrip({ items }: { items: Stat[] }) {
  return (
    <div className="stats">
      {items.map((s, n) => {
        const body = (
          <>
            <span className="stats-l">{s.label}</span>
            <b className={s.tone}>{s.num ? <Rolling {...s.num} /> : s.value}</b>
            <span className="stats-s">{s.sub ?? ' '}</span>
          </>
        );
        return s.href ? (
          <a className="stats-c" key={n} href={s.href} title={s.title}>
            {body}
          </a>
        ) : (
          <div className="stats-c" key={n} title={s.title}>
            {body}
          </div>
        );
      })}
    </div>
  );
}
