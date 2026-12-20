'use client';

import { type KeyboardEvent, type Ref, useId, useRef } from 'react';

import { cx, useDomEvent } from '../lib/events';
import { useSkin } from '../lib/skin';
import { Icon } from './Icon';

export type TextFieldProps = {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  placeholder?: string;
  /** "filter" is the board's search box (`.bsearch`); "form" is a labelled dialog field (`.f`). */
  variant?: 'filter' | 'form';
  leadingIcon?: string;
  prefix?: string;
  type?: string;
  required?: boolean;
  disabled?: boolean;
  className?: string;
  ref?: Ref<HTMLInputElement>;
  onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void;
  ariaLabel?: string;
  dataKeep?: string;
};

export function TextField(props: TextFieldProps) {
  const { value, onChange, label, placeholder, variant = 'form', leadingIcon, prefix, type = 'text', required, disabled, className, onKeyDown, ariaLabel, ref, dataKeep } = props;
  const skin = useSkin();
  const id = useId();
  const mdRef = useRef<HTMLElement>(null);
  useDomEvent(mdRef, 'input', (e) => onChange((e.target as HTMLInputElement).value));
  if (skin === 'material3') {
    return (
      <md-outlined-text-field
        ref={mdRef}
        class={cx(variant === 'filter' && 'bsearch', className)}
        label={variant === 'form' ? label : undefined}
        placeholder={placeholder}
        value={value}
        type={type}
        required={required}
        disabled={disabled}
        prefix-text={prefix}
        aria-label={ariaLabel ?? label ?? placeholder}
        onKeyDown={onKeyDown}
        data-keep={dataKeep}
      >
        {leadingIcon ? <Icon name={leadingIcon} slot="leading-icon" /> : null}
      </md-outlined-text-field>
    );
  }
  const input = (
    <input
      id={id}
      ref={ref}
      className={variant === 'filter' ? cx('bsearch', className) : className}
      value={value}
      placeholder={placeholder}
      type={type}
      required={required}
      disabled={disabled}
      aria-label={variant === 'filter' ? (ariaLabel ?? placeholder) : ariaLabel}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
      data-keep={dataKeep}
    />
  );
  if (variant === 'filter' || !label) return input;
  return (
    <div className="f">
      <label htmlFor={id}>{label}</label>
      {input}
    </div>
  );
}

export type TextAreaProps = {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  placeholder?: string;
  rows?: number;
  className?: string;
  ariaLabel?: string;
};

/** board-v2: `.f textarea`; material3: md-outlined-text-field type=textarea. */
export function TextArea({ value, onChange, label, placeholder, rows = 3, className, ariaLabel }: TextAreaProps) {
  const skin = useSkin();
  const id = useId();
  const mdRef = useRef<HTMLElement>(null);
  useDomEvent(mdRef, 'input', (e) => onChange((e.target as HTMLTextAreaElement).value));
  if (skin === 'material3') {
    return (
      <md-outlined-text-field
        ref={mdRef}
        class={className}
        type="textarea"
        rows={rows}
        label={label}
        placeholder={placeholder}
        value={value}
        aria-label={ariaLabel ?? label}
      />
    );
  }
  const ta = (
    <textarea id={id} className={className} value={value} placeholder={placeholder} rows={rows} aria-label={ariaLabel} onChange={(e) => onChange(e.target.value)} />
  );
  if (!label) return ta;
  return (
    <div className="f">
      <label htmlFor={id}>{label}</label>
      {ta}
    </div>
  );
}
