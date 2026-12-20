'use client';

import type { MouseEvent, ReactNode } from 'react';

import { cx } from '../lib/events';
import { useSkin } from '../lib/skin';

export type IconButtonProps = {
  /** Material Symbols name (material3). */
  icon: string;
  /** What board-v2 draws inside `.ibtn` (the draft's glyph or svg). Defaults to the icon name. */
  glyph?: ReactNode;
  label: string;
  onClick?: (e: MouseEvent<HTMLElement>) => void;
  badge?: number | string | null;
  pressed?: boolean;
  disabled?: boolean;
  className?: string;
  id?: string;
  filled?: boolean;
};

/** board-v2: `.ibtn` with the `.b` badge; material3: md-icon-button (toggle when `pressed` is given) + M3 badge. */
export function IconButton({ icon, glyph, label, onClick, badge, pressed, disabled, className, id, filled }: IconButtonProps) {
  const skin = useSkin();
  const showBadge = badge !== undefined && badge !== null && badge !== 0 && badge !== '';
  if (skin === 'material3') {
    const Tag = filled ? 'md-filled-icon-button' : 'md-icon-button';
    const btn = (
      <Tag
        id={id}
        class={className}
        aria-label={label}
        title={label}
        onClick={onClick}
        disabled={disabled}
        toggle={pressed !== undefined ? true : undefined}
        selected={pressed}
      >
        <md-icon>{icon}</md-icon>
      </Tag>
    );
    if (!showBadge) return btn;
    return (
      <span className="badge-wrap">
        {btn}
        <span className="badge">{badge}</span>
      </span>
    );
  }
  return (
    <button
      id={id}
      className={cx('ibtn', className)}
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
      disabled={disabled}
    >
      {glyph ?? icon}
      {showBadge ? <span className="b">{badge}</span> : null}
    </button>
  );
}
