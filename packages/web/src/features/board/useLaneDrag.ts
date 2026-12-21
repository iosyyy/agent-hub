'use client';

import { useCallback, useRef } from 'react';

import { saveLaneOrder } from './lane-fold';

const lanesEls = () => [...document.querySelectorAll<HTMLElement>('.board.lanes > .lane')];
const clear = () => {
  for (const l of lanesEls()) l.classList.remove('ldrop-before', 'ldrop-after', 'ldragging');
  for (const l of lanesEls()) l.style.transform = '';
  document.documentElement.classList.remove('lane-dragging');
};

/** Drag a whole lane by its header row: a press that moves more than 5 px starts a
 *  drag (the lane follows the pointer, the landing place is marked, Esc cancels) and the click that ends it does not
 *  fold the lane; a press that does not move stays a click. The order is saved in this browser. */
export function useLaneDrag(keys: string[]) {
  const st = useRef<{
    key: string;
    el: HTMLElement;
    y0: number;
    target: number;
    on: boolean;
  } | null>(null);
  const swallow = useRef(false);
  const onMove = useCallback((e: PointerEvent) => {
    const s = st.current;
    if (!s) return;
    if (!s.on) {
      if (Math.abs(e.clientY - s.y0) < 5) return;
      s.on = true;
      s.el.classList.add('ldragging');
      document.documentElement.classList.add('lane-dragging');
    }
    s.el.style.transform = `translateY(${e.clientY - s.y0}px)`;
    const others = lanesEls().filter((l) => l !== s.el);
    let target = others.length;
    for (let n = 0; n < others.length; n++) {
      const r = others[n]!.getBoundingClientRect();
      if (e.clientY < r.top + Math.min(r.height, 60) / 2) {
        target = n;
        break;
      }
    }
    others.forEach((l, n) => {
      l.classList.toggle('ldrop-before', n === target);
      l.classList.toggle('ldrop-after', target === others.length && n === others.length - 1);
    });
    s.target = target;
  }, []);
  const end = useCallback(
    (commit: boolean) => {
      const s = st.current;
      st.current = null;
      window.removeEventListener('pointermove', onMove);
      clear();
      if (!s || !s.on) return;
      swallow.current = true; // the click after a drag is not a fold
      setTimeout(() => (swallow.current = false), 0);
      if (!commit) return;
      const rest = keys.filter((k) => k !== s.key);
      rest.splice(s.target, 0, s.key);
      if (rest.join('\n') !== keys.join('\n')) saveLaneOrder(rest);
    },
    [keys, onMove],
  );
  const onHead = useCallback(
    (key: string) => (e: React.PointerEvent<HTMLElement>) => {
      if (e.button !== 0 || e.pointerType === 'touch') return;
      const el = (e.currentTarget as HTMLElement).closest<HTMLElement>('.lane');
      if (!el) return;
      st.current = { key, el, y0: e.clientY, target: keys.indexOf(key), on: false };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', () => end(true), { once: true });
      window.addEventListener('keydown', (k) => k.key === 'Escape' && end(false), { once: true });
    },
    [keys, onMove, end],
  );
  /** Use as the header's click guard: true right after a drag (skip the fold). */
  const dragged = () => swallow.current;
  /** Keyboard: Alt+↑ / Alt+↓ on the header moves the lane one place. */
  const onKey = useCallback(
    (key: string) => (e: React.KeyboardEvent<HTMLElement>) => {
      if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      e.preventDefault();
      const n = keys.indexOf(key);
      const to = e.key === 'ArrowUp' ? n - 1 : n + 1;
      if (n < 0 || to < 0 || to >= keys.length) return;
      const next = [...keys];
      next.splice(n, 1);
      next.splice(to, 0, key);
      saveLaneOrder(next);
    },
    [keys],
  );
  return { onHead, onKey, dragged };
}
