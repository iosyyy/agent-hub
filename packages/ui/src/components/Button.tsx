'use client';

import type { MouseEvent, ReactNode } from 'react';

import { cx } from '../lib/events';
import { useSkin } from '../lib/skin';
import { Icon } from './Icon';

export type ButtonVariant = 'primary' | 'secondary' | 'tonal' | 'text' | 'danger';

export type ButtonProps = {
  variant?: ButtonVariant;
  children: ReactNode;
  onClick?: (e: MouseEvent<HTMLElement>) => void;
  href?: string;
  target?: string;
  disabled?: boolean;
  title?: string;
  /** Material Symbols name, shown before the label in material3. */
  icon?: string;
  className?: string;
  type?: 'button' | 'submit';
  /** A toggle in a group of choices: sets aria-pressed (the selected one is usually `primary`). board-v2 only:
   *  Material Web buttons do not pass aria-pressed on, so a material3 set of choices uses Segmented. */
  pressed?: boolean;
  /** The button opens a popover: sets aria-expanded (both skins). */
  expanded?: boolean;
};

const MD_TAG = {
  primary: 'md-filled-button',
  secondary: 'md-outlined-button',
  tonal: 'md-filled-tonal-button',
  text: 'md-text-button',
  danger: 'md-outlined-button',
} as const;

/** board-v2: `.btn` / `.btn.pri` / `.btn.danger` / `.link` (text); material3: the matching md-*-button. */
export function Button({ variant = 'secondary', children, onClick, href, target, disabled, title, icon, className, type = 'button', pressed, expanded }: ButtonProps) {
  const skin = useSkin();
  // a string, not a boolean: React writes `true` on a custom element (md-*-button) as an empty attribute
  const ariaPressed = pressed === undefined ? undefined : pressed ? 'true' : 'false';
  const ariaExpanded = expanded === undefined ? undefined : expanded ? 'true' : 'false';
  if (skin === 'material3') {
    const Tag = MD_TAG[variant];
    return (
      <Tag
        class={cx(variant === 'danger' && 'm3-danger', className)}
        onClick={onClick}
        href={disabled ? undefined : href}
        target={target}
        disabled={disabled}
        title={title}
        type={type}
        aria-expanded={ariaExpanded}
      >
        {icon ? <Icon name={icon} slot="icon" /> : null}
        {children}
      </Tag>
    );
  }
  const cls = variant === 'text' ? cx('link linkbtn', className) : cx('btn', variant === 'primary' && 'pri', variant === 'danger' && 'danger', className);
  if (href && !disabled) {
    return (
      <a className={cls} href={href} target={target} rel={target ? 'noopener' : undefined} title={title} onClick={onClick}>
        {children}
      </a>
    );
  }
  return (
    <button className={cls} type={type} onClick={onClick} disabled={disabled} title={title} aria-pressed={ariaPressed} aria-expanded={ariaExpanded}>
      {children}
    </button>
  );
}
