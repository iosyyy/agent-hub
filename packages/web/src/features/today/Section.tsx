'use client';

import './today.css';

import type { ReactNode } from 'react';
import { useState } from 'react';

import { t } from '@/i18n';
import type { Tone } from '@/lib/board';

/** A bordered list with a grey header (designs T1 and T4): the Today lists and the PRs page's three sections. */
export function Section({
  id,
  title,
  dot,
  children,
  className,
}: {
  id: string;
  title: ReactNode;
  /** The coloured dot before the title (Today's Needs you and Done). */
  dot?: Tone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={className ? `td-sect ${className}` : 'td-sect'}
      data-sect={id}
      aria-labelledby={`td-h-${id}`}
    >
      <h2 className="td-h" id={`td-h-${id}`}>
        {dot ? <i className={`td-dot ${dot}`} aria-hidden="true" /> : null}
        {title}
      </h2>
      {children}
    </section>
  );
}

/** One row: the state word in its colour, the text, and one thing on the right (a button or a time). */
export function Row({
  tone,
  status,
  children,
  right,
  kind,
}: {
  tone: Tone | 'blue' | 'none';
  status: ReactNode;
  children: ReactNode;
  right?: ReactNode;
  kind?: string;
}) {
  return (
    <div className="td-row" role="listitem" data-kind={kind}>
      <span className={`td-st ${tone}`}>{status}</span>
      <div className="td-main">{children}</div>
      <span className="td-r">{right}</span>
    </div>
  );
}

/** Rows with the first `first` shown and "N more" under them (click to show all, again to fold). */
export function Rows<T>({
  items,
  first,
  render,
  empty,
}: {
  items: T[];
  first?: number;
  render: (item: T, index: number) => ReactNode;
  empty?: string;
}) {
  const [all, setAll] = useState(false);
  const cut = first != null && items.length > first;
  const shown = cut && !all ? items.slice(0, first) : items;
  if (!items.length) return empty ? <div className="td-empty">{empty}</div> : null;
  return (
    <>
      <div role="list">{shown.map(render)}</div>
      {cut ? (
        <button
          type="button"
          className="td-more"
          aria-expanded={all}
          onClick={() => setAll((x) => !x)}
        >
          {all ? t('Show less') : t('{n} more', { n: items.length - first })}
        </button>
      ) : null}
    </>
  );
}
