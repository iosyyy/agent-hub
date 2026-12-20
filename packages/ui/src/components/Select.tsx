'use client';

import { useId, useRef } from 'react';

import { useDomEvent } from '../lib/events';
import { useSkin } from '../lib/skin';

export type SelectOption = { value: string; label: string; disabled?: boolean };
export type SelectProps = {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  label?: string;
  disabled?: boolean;
  className?: string;
};

/** board-v2: `.f select`; material3: md-outlined-select with md-select-option. */
export function Select({ value, onChange, options, label, disabled, className }: SelectProps) {
  const skin = useSkin();
  const id = useId();
  const mdRef = useRef<HTMLElement>(null);
  useDomEvent(mdRef, 'change', (e) => onChange((e.target as HTMLSelectElement).value));
  if (skin === 'material3') {
    return (
      <md-outlined-select ref={mdRef} class={className} label={label} value={value} disabled={disabled} menu-positioning="popover">
        {options.map((o) => (
          <md-select-option key={o.value} value={o.value} selected={o.value === value} disabled={o.disabled}>
            <div slot="headline">{o.label}</div>
          </md-select-option>
        ))}
      </md-outlined-select>
    );
  }
  const sel = (
    <select id={id} className={className} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} aria-label={label ? undefined : 'select'}>
      {options.map((o) => (
        <option key={o.value} value={o.value} disabled={o.disabled}>
          {o.label}
        </option>
      ))}
    </select>
  );
  if (!label) return sel;
  return (
    <div className="f">
      <label htmlFor={id}>{label}</label>
      {sel}
    </div>
  );
}
