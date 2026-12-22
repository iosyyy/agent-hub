'use client';

import { type ReactNode, useRef } from 'react';

import { useDomEvent } from '../lib/events';
import { useSkin } from '../lib/skin';
import { Icon } from './Icon';

/** `lead` / `trail`: custom content before / after the label (a colour square, counts); `selected`: the current one.
 *  `domId`: the row's DOM id; `title`: its tooltip; `keepOpen`: choosing the row leaves the menu open (a toggle). */
export type MenuItem = {
  id: string;
  label: string;
  icon?: string;
  lead?: ReactNode;
  trail?: ReactNode;
  selected?: boolean;
  disabled?: boolean;
  onSelect: () => void;
  domId?: string;
  title?: string;
  keepOpen?: boolean;
};
export type MenuProps = { open: boolean; anchorId: string; items: MenuItem[]; onClose: () => void; label?: string; className?: string };

/** board-v2: a `.menu` list styled like the palette rows; material3: md-menu anchored to `anchorId`. */
export function Menu({ open, anchorId, items, onClose, label, className }: MenuProps) {
  const skin = useSkin();
  const mdRef = useRef<HTMLElement>(null);
  useDomEvent(mdRef, 'closed', () => onClose());
  if (skin === 'material3') {
    return (
      <md-menu ref={mdRef} class={className} anchor={anchorId} open={open} positioning="popover" aria-label={label}>
        {items.map((it) => (
          <md-menu-item
            key={it.id}
            id={it.domId}
            title={it.title}
            class={it.selected ? 'on' : undefined}
            selected={it.selected}
            aria-current={it.selected || undefined}
            disabled={it.disabled}
            keep-open={it.keepOpen || undefined}
            onClick={() => it.onSelect()}
          >
            {it.lead ? <span slot="start">{it.lead}</span> : it.icon ? <Icon name={it.icon} slot="start" /> : null}
            <div slot="headline">{it.label}</div>
            {it.trail ? <span slot="end">{it.trail}</span> : null}
          </md-menu-item>
        ))}
      </md-menu>
    );
  }
  if (!open) return null;
  return (
    <div className={className ? `menu ${className}` : 'menu'} role="menu" aria-label={label}>
      {items.map((it) => (
        <button
          key={it.id}
          id={it.domId}
          title={it.title}
          type="button"
          role="menuitem"
          className={it.selected ? 'it on' : 'it'}
          aria-current={it.selected || undefined}
          disabled={it.disabled}
          onClick={() => {
            it.onSelect();
            if (!it.keepOpen) onClose();
          }}
        >
          {it.lead}
          <span className="itl">{it.label}</span>
          {it.trail}
        </button>
      ))}
    </div>
  );
}
