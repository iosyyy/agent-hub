'use client';

import type { MouseEvent, ReactNode } from 'react';

import { cx } from '../lib/events';
import { useSkin } from '../lib/skin';
import { useUiText } from '../lib/text';

/** The left navigation. board-v2: the draft's `.side` sidebar; material3: an expanded M3 navigation rail. */
export function NavRail({ children, label, className }: { children: ReactNode; label?: string; className?: string }) {
  const text = useUiText();
  return (
    <nav className={cx('side', className)} id="side" aria-label={label ?? text.navigation}>
      {children}
    </nav>
  );
}

export type NavIcon =
  /** A coloured square with a letter (requirements). */
  | { letter: string; color: string; ink?: string }
  /** A fixed entry: board-v2 draws `glyph` on `color`, material3 draws the Material Symbol. */
  | { symbol: string; glyph: string; color: string; ink?: string }
  /** A small colour square (board design B's requirement rows). */
  | { swatch: string }
  /** No icon (board design B's fixed entries). */
  | { none: true }
  /** A drawn icon (an inline SVG in currentColor), the same in both skins. */
  | { svg: ReactNode };

export type NavItemProps = {
  label: string;
  icon: NavIcon;
  href?: string;
  active?: boolean;
  count?: number | string | null;
  pinned?: boolean;
  onClick?: (e: MouseEvent<HTMLElement>) => void;
  expanded?: boolean;
  /** Colour of the count: 'warn' = yellow (design B's Waiting on me). */
  countTone?: 'warn';
};

export function NavItem({ label, icon, href, active, count, pinned, onClick, expanded, countTone }: NavItemProps) {
  const text = useUiText();
  const skin = useSkin();
  const m3 = skin === 'material3';
  const ic =
    'none' in icon ? null : 'svg' in icon ? (
      <span className={m3 ? 'ic sym ic-svg' : 'ic ic-svg'} aria-hidden="true">
        {icon.svg}
      </span>
    ) : 'swatch' in icon ? (
      <span className="sq" style={{ background: icon.swatch }} aria-hidden="true" />
    ) : 'symbol' in icon && m3 ? (
      <span className="ic sym" aria-hidden="true">
        {icon.symbol}
      </span>
    ) : (
      <span className="ic" style={{ background: icon.color, color: icon.ink }} aria-hidden="true">
        {'symbol' in icon ? icon.glyph : icon.letter}
      </span>
    );
  const body = (
    <>
      {ic}
      <span className="n">{label}</span>
      {pinned ? <span className="pin">{text.pinned}</span> : null}
      <span className={cx('c', countTone)}>{count ?? ''}</span>
      {m3 ? <md-ripple /> : null}
    </>
  );
  if (href) {
    return (
      <a className={cx('nav', active && 'on')} href={href} onClick={onClick} aria-current={active ? 'page' : undefined}>
        {body}
      </a>
    );
  }
  return (
    <button type="button" className={cx('nav navbtn', active && 'on')} onClick={onClick} aria-expanded={expanded}>
      {body}
    </button>
  );
}
