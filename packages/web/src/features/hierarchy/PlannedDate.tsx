'use client';

import { useEffect, useRef, useState } from 'react';

import { t } from '@/i18n';
import { planDay } from '@/lib/hierarchy';

/** Four digits of a year being typed pass through 0002, 0020 and 0202: not dates anyone means. */
const complete = (v: string) => v === '' || v >= '2000';

/**
 * A planned date as text; a click opens the calendar. The native date field is there only while editing: a day picked
 * in the calendar saves at once, a typed date saves on Enter or when the field loses focus, Esc cancels.
 */
export function PlannedDate({
  value,
  label,
  title,
  over = false,
  now,
  onSave,
}: {
  /** YYYY-MM-DD, '' = none. */
  value: string;
  /** What the date is, for screen readers. */
  label: string;
  title?: string;
  over?: boolean;
  now?: number;
  onSave: (date: string | null) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const editing = draft !== null;
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const typed = useRef(false);
  const live = useRef(false); // the field is open: its own blur on the way out must not save again
  const refocus = useRef(false);
  useEffect(() => {
    if (editing) {
      typed.current = false;
      live.current = true;
      input.current?.focus();
      try {
        input.current?.showPicker?.();
      } catch {
        /* no calendar here (or not allowed): the field itself takes the date */
      }
    } else if (refocus.current) {
      refocus.current = false;
      button.current?.focus();
    }
  }, [editing]);
  const close = (v: string, back: boolean) => {
    if (!live.current) return;
    live.current = false;
    refocus.current = back;
    setDraft(null);
    if (v !== value && complete(v)) onSave(v || null);
  };
  if (draft === null)
    return (
      <button
        ref={button}
        type="button"
        className={over ? 'rqp-date over' : 'rqp-date'}
        aria-label={`${label}: ${value || t('Not set')}`}
        title={title ?? label}
        onClick={() => setDraft(value)}
      >
        {value ? planDay(value, now) : '—'}
      </button>
    );
  return (
    <input
      ref={input}
      type="date"
      className="rqp-datein"
      value={draft}
      aria-label={label}
      onChange={(e) => {
        const v = e.target.value;
        if (typed.current) setDraft(v);
        else close(v, true);
      }}
      onBlur={(e) => close(e.target.validity.badInput ? value : draft, false)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') close(e.currentTarget.validity.badInput ? value : draft, true);
        else if (e.key === 'Escape') {
          e.stopPropagation();
          close(value, true);
        } else if (e.key !== 'Tab') typed.current = true;
      }}
    />
  );
}
