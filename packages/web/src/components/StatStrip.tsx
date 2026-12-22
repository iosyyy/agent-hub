import './stat-strip.css';

import type { ReactNode } from 'react';

export type Stat = {
  label: string;
  value: ReactNode;
  /** One quiet line under the figure. */
  sub?: ReactNode;
  href?: string;
  title?: string;
  tone?: 'good';
};

/** The figures at the top of a page: one card, one cell per figure, hairlines between them. */
export function StatStrip({ items }: { items: Stat[] }) {
  return (
    <div className="stats">
      {items.map((s) => {
        const body = (
          <>
            <span className="stats-l">{s.label}</span>
            <b className={s.tone}>{s.value}</b>
            <span className="stats-s">{s.sub ?? ' '}</span>
          </>
        );
        return s.href ? (
          <a className="stats-c" key={s.label} href={s.href} title={s.title}>
            {body}
          </a>
        ) : (
          <div className="stats-c" key={s.label} title={s.title}>
            {body}
          </div>
        );
      })}
    </div>
  );
}
