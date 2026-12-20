'use client';

import { cx } from '../lib/events';
import { useSkin } from '../lib/skin';
import { Icon } from './Icon';

export type SegmentedItem = {
  id: string;
  label: string;
  icon?: string;
  disabled?: boolean;
  title?: string;
};
export type SegmentedProps = {
  items: SegmentedItem[];
  value: string;
  onChange: (id: string) => void;
  label: string;
  /** material3 only: the 32 px variant used inside toolbars (the settings rows use the 40 px default). */
  small?: boolean;
  disabled?: boolean;
};

/**
 * A segmented button group: `.seg` with `button.on` in both skins (design/board-m3.html draws it the same way;
 * design/v2-workspace.html adds the board-v2 look). material3 shows the item's Material Symbol before the label.
 */
export function Segmented({ items, value, onChange, label, small, disabled }: SegmentedProps) {
  const m3 = useSkin() === 'material3';
  return (
    <div className={cx('seg', m3 && small && 'sm')} role="group" aria-label={label}>
      {items.map((it) => (
        <button
          key={it.id}
          type="button"
          className={it.id === value ? 'on' : undefined}
          aria-pressed={it.id === value}
          disabled={disabled || it.disabled}
          title={it.title}
          onClick={() => it.id !== value && onChange(it.id)}
        >
          {m3 && it.icon ? <Icon name={it.icon} className="seg-ic" /> : null}
          {it.label}
        </button>
      ))}
    </div>
  );
}
