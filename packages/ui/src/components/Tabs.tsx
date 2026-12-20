'use client';

import { type ReactNode, useRef } from 'react';

import { cx, useDomEvent } from '../lib/events';
import { useSkin } from '../lib/skin';

/** `icon`: drawn before the label in board-v2 (board design B); material3 keeps text-only tabs (its own design). */
export type TabItem = { id: string; label: string; href?: string; disabled?: boolean; title?: string; icon?: ReactNode };
export type TabsProps = { items: TabItem[]; active: string; onChange?: (id: string) => void; label?: string };

/** board-v2: `.tabs` with `.tab.on` links (disabled ones are `.tab.off`); material3: md-tabs with md-primary-tab. */
export function Tabs({ items, active, onChange, label }: TabsProps) {
  const skin = useSkin();
  const mdRef = useRef<HTMLElement>(null);
  useDomEvent(mdRef, 'change', (e) => {
    const i = (e.target as HTMLElement & { activeTabIndex: number }).activeTabIndex;
    const it = items[i];
    if (it && !it.disabled && it.id !== active) onChange?.(it.id);
  });
  if (skin === 'material3') {
    return (
      <div className="tabsline">
        <md-tabs ref={mdRef} aria-label={label}>
          {items.map((t) => (
            <md-primary-tab key={t.id} active={t.id === active} aria-disabled={t.disabled || undefined} title={t.title}>
              {/* a box around the label: the first paint (before Material Web has loaded) draws the active indicator
                  under it, as wide as the label (material3.css, md-primary-tab:not(:defined)) */}
              <span className="tablbl">{t.label}</span>
            </md-primary-tab>
          ))}
        </md-tabs>
      </div>
    );
  }
  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {items.map((t) =>
        t.disabled ? (
          <span key={t.id} className="tab off" title={t.title}>
            {t.icon}
            {t.label}
          </span>
        ) : (
          <a
            key={t.id}
            className={cx('tab', t.id === active && 'on')}
            href={t.href ?? '#'}
            role="tab"
            aria-selected={t.id === active}
            onClick={(e) => {
              if (onChange) {
                e.preventDefault();
                onChange(t.id);
              }
            }}
          >
            {t.icon}
            {t.label}
          </a>
        ),
      )}
    </div>
  );
}
