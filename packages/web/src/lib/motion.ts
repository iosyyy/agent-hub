'use client';

import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react';

/** True when the system asks for less motion (or there is nothing to ask, as in tests). */
export const stillMotion = (): boolean =>
  typeof window === 'undefined' ||
  typeof window.matchMedia !== 'function' ||
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const ease = (p: number): number => 1 - (1 - p) ** 3;

/** Lets a figure run from its last value to the new one. `format` is the one React renders it with, so the text it ends
 *  on is React's own. */
export function useRolling(
  ref: RefObject<HTMLElement | null>,
  value: number | null,
  format: (v: number) => string,
  ms = 450,
): void {
  const last = useRef(value);
  const text = useRef(format);
  useLayoutEffect(() => {
    text.current = format;
  });
  useLayoutEffect(() => {
    const from = last.current;
    last.current = value;
    const node = ref.current?.firstChild;
    if (from === null || value === null || from === value || !node || stillMotion()) return;
    const start = performance.now();
    let id = 0;
    const step = (now: number) => {
      const p = Math.min(1, (now - start) / ms);
      node.nodeValue = text.current(p < 1 ? from + (value - from) * ease(p) : value);
      if (p < 1) id = requestAnimationFrame(step);
    };
    step(start);
    return () => cancelAnimationFrame(id);
  }, [ref, value, ms]);
}

/** Rows that change places slide there. `order` is the rows' ids, top to bottom; each row carries it as data-row. */
export function useSlidingRows(ref: RefObject<HTMLElement | null>, order: string): void {
  const tops = useRef(new Map<string, number>());
  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    const base = box.getBoundingClientRect().top;
    const next = new Map<string, number>();
    const still = stillMotion();
    for (const row of box.querySelectorAll<HTMLElement>('[data-row]')) {
      const id = row.dataset.row!;
      const top = row.getBoundingClientRect().top - base;
      next.set(id, top);
      const old = tops.current.get(id);
      if (!still && old !== undefined && Math.abs(old - top) > 1 && row.animate)
        row.animate([{ transform: `translateY(${old - top}px)` }, { transform: 'none' }], {
          duration: 380,
          easing: 'cubic-bezier(0.2, 0, 0, 1)',
        });
    }
    tops.current = next;
  }, [ref, order]);
}
