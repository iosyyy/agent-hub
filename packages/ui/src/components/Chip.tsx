'use client';

import type { MouseEvent } from 'react';

import { cx } from '../lib/events';
import { useSkin } from '../lib/skin';

export type ChipProps = {
  label: string;
  selected?: boolean;
  onClick?: () => void;
  disabled?: boolean;
  title?: string;
  className?: string;
};

/** A filter chip. board-v2: `.facet` / `.facet.on`; material3: md-filter-chip (state stays controlled by props). */
export function Chip({ label, selected = false, onClick, disabled, title, className }: ChipProps) {
  const skin = useSkin();
  if (skin === 'material3') {
    return (
      <md-filter-chip
        class={className}
        label={label}
        selected={selected}
        disabled={disabled}
        title={title}
        onClick={(e: MouseEvent<HTMLElement>) => {
          // md-filter-chip toggles itself; cancelling the click keeps `selected` owned by React.
          e.preventDefault();
          onClick?.();
        }}
      />
    );
  }
  return (
    <button
      type="button"
      className={cx('facet', selected && 'on', className)}
      aria-pressed={selected}
      onClick={onClick}
      disabled={disabled}
      title={title}
    >
      {label}
    </button>
  );
}

/** Wraps chips: a plain fragment in board-v2, md-chip-set in material3. */
export function ChipSet({ children, label }: { children: React.ReactNode; label?: string }) {
  const skin = useSkin();
  if (skin === 'material3') return <md-chip-set aria-label={label}>{children}</md-chip-set>;
  return <>{children}</>;
}
