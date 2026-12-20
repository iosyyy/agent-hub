'use client';

import { useRef } from 'react';

import { cx, useDomEvent } from '../lib/events';
import { useSkin } from '../lib/skin';

export type SwitchProps = { checked: boolean; onChange: (checked: boolean) => void; label: string; disabled?: boolean };

/** board-v2: a `.sw` toggle (product addition; the draft has none); material3: md-switch. */
export function Switch({ checked, onChange, label, disabled }: SwitchProps) {
  const skin = useSkin();
  const mdRef = useRef<HTMLElement>(null);
  useDomEvent(mdRef, 'change', (e) => onChange((e.target as HTMLElement & { selected: boolean }).selected));
  if (skin === 'material3') {
    return <md-switch ref={mdRef} selected={checked} disabled={disabled} aria-label={label} />;
  }
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={cx('sw', checked && 'on')}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <i />
    </button>
  );
}
