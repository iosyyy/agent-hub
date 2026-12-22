'use client';

import { type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { cx } from '../lib/events';
import { useSkin } from '../lib/skin';
import { useUiText } from '../lib/text';

export type PickerItem = {
  value: string;
  label: string;
  /** Leading piece (swatch, priority chip, type icon). */
  icon?: ReactNode;
  /** Muted text on the right ("current", a count, a key). */
  sub?: string;
  /** Shown with a check box (multi-select pickers). */
  checked?: boolean;
  disabled?: boolean;
  /** Extra words the filter matches besides the label. */
  keywords?: string;
  /** Tooltip of the row (a longer note that does not fit `sub`). */
  title?: string;
};
export type PickerGroup = { label?: string; items: PickerItem[] };

export type PickerProps = {
  open: boolean;
  /** The element the popover opens next to (below it, kept inside the window). */
  anchor: HTMLElement | null;
  title: string;
  /** Text on the right of the title (e.g. "multiple choice"). */
  note?: string;
  groups: PickerGroup[];
  onPick: (value: string, item: PickerItem) => void;
  onClose: () => void;
  /** Show the filter box (default true). */
  search?: boolean;
  placeholder?: string;
  /** Rows shown for a typed query that matches nothing exactly (e.g. "+ New tag \"x\""). */
  extra?: (query: string) => PickerItem[];
  /** Keep the popover open after a pick (multi-select). */
  stayOpen?: boolean;
  /** Content between the title and the list (e.g. a relation-type switch). */
  header?: ReactNode;
};

const WIDTH = 300;

/**
 * Mount one per opening (give it a `key`): the filter text and the highlighted row start empty.
 *
 * A pick-one / pick-many popover anchored to a button: the draft's `.pal.pop` (⌘K rows on a bell-like surface) in
 * board-v2, an M3 menu surface in material3. Same markup in both skins; keyboard: ↑ ↓ Enter, Esc closes.
 */
export function Picker({ open, anchor, title, note, groups, onPick, onClose, search = true, placeholder, extra, stayOpen, header }: PickerProps) {
  const m3 = useSkin() === 'material3';
  const text = useUiText();
  const ph = placeholder ?? text.filter;
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const shown = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const gs = groups
      .map((g) => ({ ...g, items: g.items.filter((it) => !ql || `${it.label} ${it.keywords ?? ''} ${it.sub ?? ''}`.toLowerCase().includes(ql)) }))
      .filter((g) => g.items.length);
    const more = extra ? extra(q.trim()) : [];
    return more.length ? [...gs, { items: more }] : gs;
  }, [groups, q, extra]);
  const flat = useMemo(() => shown.flatMap((g) => g.items), [shown]);
  const starts = useMemo(() => {
    const out: number[] = [];
    let at = 0;
    for (const g of shown) {
      out.push(at);
      at += g.items.length;
    }
    return out;
  }, [shown]);

  useLayoutEffect(() => {
    if (!open || !anchor) return;
    const place = () => {
      const r = anchor.getBoundingClientRect();
      const h = box.current?.offsetHeight ?? 320;
      const left = Math.max(8, Math.min(window.innerWidth - WIDTH - 8, r.left));
      const below = r.bottom + 6;
      const top = below + h > window.innerHeight - 8 ? Math.max(8, r.top - h - 6) : below;
      setPos({ top, left });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open, anchor, shown.length]);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => (search ? input.current?.focus() : box.current?.querySelector<HTMLElement>('.it')?.focus()), 0);
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (box.current?.contains(t) || anchor?.contains(t)) return;
      onClose();
    };
    document.addEventListener('mousedown', onDown);
    return () => {
      clearTimeout(t);
      document.removeEventListener('mousedown', onDown);
    };
  }, [open, anchor, onClose, search]);

  if (!open) return null;
  const pick = (it: PickerItem | undefined) => {
    if (!it || it.disabled) return;
    onPick(it.value, it);
    if (!stayOpen) onClose();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = flat.length;
      if (n) setSel((s) => (s + (e.key === 'ArrowDown' ? 1 : -1) + n) % n);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      pick(flat[sel]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      anchor?.focus();
    }
  };
  return (
    <div
      ref={box}
      className="pal pop"
      role="dialog"
      aria-label={title}
      style={pos ? { top: pos.top, left: pos.left } : { visibility: 'hidden', top: 0, left: 0 }}
      onKeyDown={onKey}
    >
      <div className="pop-h">
        {title}
        {note ? <span style={{ fontWeight: 400 }}>{note}</span> : null}
      </div>
      {header}
      {search ? (
        <input
          ref={input}
          className="pop-q"
          value={q}
          placeholder={ph}
          aria-label={ph}
          autoComplete="off"
          onChange={(e) => {
            setQ(e.target.value);
            setSel(0);
          }}
        />
      ) : null}
      <div className="pop-list" role="listbox" aria-multiselectable={stayOpen || undefined}>
        {flat.length ? (
          shown.map((g, gi) => (
            <div className="g" key={gi}>
              {g.label ? <div className="gh">{g.label}</div> : null}
              {g.items.map((it, j) => {
                const n = (starts[gi] ?? 0) + j;
                const on = n === sel;
                return (
                  <button
                    key={`${it.value}-${n}`}
                    type="button"
                    className={cx('it', on && 'on')}
                    role="option"
                    aria-selected={it.checked ?? on}
                    disabled={it.disabled}
                    title={it.title}
                    onMouseEnter={() => setSel(n)}
                    onClick={() => pick(it)}
                  >
                    {it.checked !== undefined ? <span className={cx('ck', it.checked && 'on')}>✓</span> : null}
                    {it.icon}
                    <span className="itt">{it.label}</span>
                    {it.sub ? <span className="s">{it.sub}</span> : null}
                    {m3 ? <md-ripple /> : null}
                  </button>
                );
              })}
            </div>
          ))
        ) : (
          <div className="gh">{text.noMatches}</div>
        )}
      </div>
    </div>
  );
}
