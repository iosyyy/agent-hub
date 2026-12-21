'use client';

import type { MouseEvent } from 'react';

import { cx } from '../lib/events';
import { useSkin } from '../lib/skin';

export type FabProps = { label: string; icon?: string; glyph?: string; onClick?: (e: MouseEvent<HTMLElement>) => void; className?: string };

/** The "New task" action. board-v2: the top bar's `.create` button; material3: an extended md-fab. */
export function Fab({ label, icon = 'edit_square', glyph = '+', onClick, className }: FabProps) {
  const skin = useSkin();
  if (skin === 'material3') {
    return (
      <md-fab class={cx('newfab', className)} variant="primary" label={label} onClick={onClick} aria-label={label}>
        <md-icon slot="icon">{icon}</md-icon>
      </md-fab>
    );
  }
  return (
    <button type="button" className={cx('create', className)} onClick={onClick}>
      {glyph} {label}
    </button>
  );
}
