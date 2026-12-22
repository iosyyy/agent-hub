'use client';

import './choice-chips.css';

import { cx } from '@agent-hub/ui';
import type { ReactNode } from 'react';

export type ChoiceChip = { id: string; label: string; count?: number };

/** One-of-many chips (designs U1 and U2): the timeline's modes, the docs' types. The picked one is blue; `children` is a
 *  last chip of the caller's own (the docs' "More"). Same markup in both skins. */
export function ChoiceChips({
  label,
  items,
  value,
  onChange,
  children,
}: {
  label: string;
  items: ChoiceChip[];
  value: string;
  onChange: (id: string) => void;
  children?: ReactNode;
}) {
  return (
    <div className="pchips" role="group" aria-label={label}>
      {items.map((x) => (
        <button
          key={x.id}
          type="button"
          className={cx('pchip', x.id === value && 'on')}
          aria-pressed={x.id === value}
          data-id={x.id}
          onClick={() => onChange(x.id)}
        >
          {x.label}
          {x.count != null ? <span className="pcn">{x.count}</span> : null}
        </button>
      ))}
      {children}
    </div>
  );
}
