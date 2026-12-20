'use client';

import { type RefObject,useEffect, useRef } from 'react';

/**
 * Listens to a DOM event on a ref'd element. Used for Material Web events (`change`, `input`, `close`) that React's
 * synthetic onX props do not cover reliably on custom elements.
 */
export function useDomEvent<E extends Event = Event>(
  ref: RefObject<HTMLElement | null>,
  name: string,
  handler: ((e: E) => void) | undefined,
) {
  const saved = useRef(handler);
  const bound = useRef<{ el: HTMLElement | null; name: string; fn: ((e: Event) => void) | null }>({ el: null, name, fn: null });
  useEffect(() => {
    saved.current = handler;
  });
  // Re-check after every render: the element can mount later (an M3 part shows once the skin flips after hydration)
  // or be replaced, and a ref does not re-run an effect keyed on it.
  useEffect(() => {
    const el = ref.current;
    const b = bound.current;
    if (b.el === el && b.name === name) return;
    if (b.el && b.fn) b.el.removeEventListener(b.name, b.fn);
    const fn = el ? (e: Event) => saved.current?.(e as E) : null;
    if (el && fn) el.addEventListener(name, fn);
    bound.current = { el, name, fn };
  });
  useEffect(
    () => () => {
      const b = bound.current;
      if (b.el && b.fn) b.el.removeEventListener(b.name, b.fn);
      bound.current = { el: null, name: b.name, fn: null };
    },
    [],
  );
}

export const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(' ');
