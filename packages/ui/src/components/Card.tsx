'use client';

import type { KeyboardEvent, MouseEvent, PointerEvent, ReactNode } from 'react';

import { cx } from '../lib/events';
import { useSkin } from '../lib/skin';

export type CardProps = {
  children: ReactNode;
  selected?: boolean;
  focused?: boolean;
  archived?: boolean;
  label: string;
  onClick?: (e: MouseEvent<HTMLDivElement>) => void;
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  className?: string;
  dataIssue?: string;
  /** Pointer drag between columns (optional; the board passes these): `grab` shows the grab cursor, `dragging` dims
   *  the card in place while its clone follows the pointer. */
  grab?: boolean;
  dragging?: boolean;
  onPointerDown?: (e: PointerEvent<HTMLDivElement>) => void;
};

/** A board card. Same `.card` markup in both skins (layout container); material3 adds a ripple. */
export function Card({ children, selected, focused, archived, label, onClick, onKeyDown, className, dataIssue, grab, dragging, onPointerDown }: CardProps) {
  const skin = useSkin();
  return (
    <div
      className={cx('card', selected && 'sel', focused && 'focus', archived && 'arch', grab && 'grab', dragging && 'dragging', className)}
      tabIndex={0}
      role="button"
      aria-label={label}
      aria-pressed={selected}
      data-issue={dataIssue}
      onClick={onClick}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
    >
      {children}
      {skin === 'material3' ? <md-ripple /> : null}
    </div>
  );
}
