'use client';

import type { Board, Column } from '@shared/types';
import { type PointerEvent, useCallback, useEffect, useReducer, useRef } from 'react';

import { useShell } from '@/components/shell-context';
import { patchIssue } from '@/lib/api';
import { withColumn } from '@/lib/board';
import { useAction } from '@/lib/mutations';
import { markUserMove } from '@/lib/user-moves';

import { DRAG_IDLE, dragReducer, dropTarget, type Hit, pointerDrag } from './dnd';

/** The board cell (lanes) or column (no lanes) an element sits in, with its lane. Column heads are not targets. A
 *  point in a lane row below a short cell counts for the cell above it (`x` picks the column), as in Jira, where the
 *  whole height of a lane is the drop zone. */
export function cellOf(el: Element | null, x?: number): Hit {
  let cell = el?.closest<HTMLElement>('.cell[data-col], .col[data-col]');
  const row = cell ? null : el?.closest<HTMLElement>('.lrow');
  if (row && x != null)
    cell = [...row.querySelectorAll<HTMLElement>(':scope > .cell[data-col]')].find((c) => {
      const r = c.getBoundingClientRect();
      return x >= r.left && x < r.right;
    });
  const col = cell?.dataset.col as Column | undefined;
  if (!cell || !col) return null;
  return { col, lane: cell.closest<HTMLElement>('[data-lane]')?.dataset.lane ?? null };
}

/** Elements inside a card that keep their own press (buttons, links, fields): no drag starts there. */
const OWN_PRESS =
  'button, a, input, textarea, select, label, [contenteditable="true"], md-assist-chip';
const EDGE = 56; // px from a scroller's edge where auto-scroll starts
const MAX_SPEED = 20; // px per frame at the very edge

/** Scroll speed along one axis: negative near the start edge, positive near the end edge, else 0. */
export function edgeSpeed(pos: number, start: number, end: number): number {
  const near = Math.max(0, pos - start);
  const far = Math.max(0, end - pos);
  if (near < EDGE && near <= far) return -Math.ceil(MAX_SPEED * (1 - near / EDGE));
  if (far < EDGE) return Math.ceil(MAX_SPEED * (1 - far / EDGE));
  return 0;
}

/** Auto-scroll that starts only once the pointer is brought to an edge: an edge zone the pointer is in on the first
 *  frame of the drag stays quiet until the pointer has left it (a card grabbed near the bottom does not send the
 *  board running). `key` names a scroller axis. */
export function edgeScroller() {
  const quiet = new Set<string>();
  let primed = false;
  return {
    speed(key: string, pos: number, start: number, end: number): number {
      const v = edgeSpeed(pos, start, end);
      const zone = `${key}:${Math.sign(v)}`;
      if (!primed && v) quiet.add(zone);
      if (!v) {
        quiet.delete(`${key}:-1`);
        quiet.delete(`${key}:1`);
      }
      return v && !quiet.has(zone) ? v : 0;
    },
    /** After the first frame: from now on only zones the pointer moves into scroll. */
    prime() {
      primed = true;
    },
  };
}

/** The card's scrollable ancestors (the board, then the page), for auto-scroll near their edges. */
function scrollersOf(el: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (let p = el.parentElement; p; p = p.parentElement) {
    const cs = getComputedStyle(p);
    if (
      /(auto|scroll)/.test(cs.overflowX + cs.overflowY) &&
      (p.scrollWidth > p.clientWidth || p.scrollHeight > p.clientHeight)
    )
      out.push(p);
  }
  const root = document.scrollingElement as HTMLElement | null;
  if (root && !out.includes(root)) out.push(root);
  return out;
}

/** A copy of the card that follows the pointer (fixed, opaque, a light shadow; tilted unless reduced motion). */
function makeClone(card: HTMLElement, rect: DOMRect): HTMLElement {
  const c = card.cloneNode(true) as HTMLElement;
  c.classList.remove('sel', 'focus', 'dragging', 'grab');
  c.classList.add('drag-clone');
  for (const a of ['tabindex', 'role', 'aria-pressed', 'aria-label', 'data-issue'])
    c.removeAttribute(a);
  c.querySelectorAll('[id]').forEach((x) => x.removeAttribute('id'));
  c.setAttribute('aria-hidden', 'true');
  Object.assign(c.style, {
    position: 'fixed',
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    margin: '0',
    boxSizing: 'border-box',
    zIndex: '1000',
    pointerEvents: 'none',
    willChange: 'transform',
  });
  return c;
}

/**
 * Pointer drag between board columns (mouse and pen; touch keeps the Move to… picker). A press that travels 4 px lifts
 * the card: a fixed clone moves with the pointer on every pointermove, the card dims in place, the cell under the
 * pointer (own lane only) is highlighted, and the release places the card there by hand (PATCH column, optimistic).
 * Escape or pointercancel put it back; a press without movement stays a click (opens the card). The board scrolls
 * when the pointer nears its edges. `lane` (board design B) keeps a card inside its own lane; null without lanes.
 */
export function useBoardDnd(board: Board | undefined) {
  const { fixture } = useShell();
  const act = useAction(fixture);
  const [s, dispatch] = useReducer(dragReducer, DRAG_IDLE);
  const latest = useRef({ board, act });
  useEffect(() => {
    latest.current = { board, act };
  }, [board, act]);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  const begin = useCallback(
    (e: PointerEvent<HTMLDivElement>, id: string, from: Column, lane: string | null) => {
      if (e.button !== 0 || !e.isPrimary || e.pointerType === 'touch') return;
      const own = (e.target as Element).closest(OWN_PRESS);
      if (own && own !== e.currentTarget && e.currentTarget.contains(own)) return;
      stop.current?.();
      const card = e.currentTarget;
      const pid = e.pointerId;
      const tilt = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      const tf = (dx: number, dy: number) =>
        `translate3d(${dx}px, ${dy}px, 0)${tilt ? ' rotate(2deg)' : ''}`;
      let clone: HTMLElement | null = null;
      let scrollers: HTMLElement[] = [];
      let raf = 0;
      let prev: Hit = null;
      const edges = edgeScroller();

      const drag = pointerDrag(
        { x: e.clientX, y: e.clientY, lane },
        {
          hitAt: (x, y) => cellOf(document.elementFromPoint(x, y), x),
          onLift: () => {
            const rect = card.getBoundingClientRect();
            clone = makeClone(card, rect);
            clone.style.transform = tf(0, 0);
            document.body.appendChild(clone);
            document.documentElement.classList.add('card-dragging');
            window.getSelection()?.removeAllRanges();
            try {
              card.setPointerCapture(pid);
            } catch {
              /* the pointer is already gone: pointerup / cancel ends the drag */
            }
            scrollers = scrollersOf(card);
            dispatch({ type: 'start', id, from, lane });
            raf = requestAnimationFrame(tick);
          },
          onMove: (dx, dy) => {
            if (clone) clone.style.transform = tf(dx, dy);
          },
          onHover: (hit) => {
            if (prev) dispatch({ type: 'leave', col: prev.col, lane: prev.lane });
            if (hit) dispatch({ type: 'over', col: hit.col, lane: hit.lane });
            prev = hit;
          },
          onEnd: (hit) => {
            cancelAnimationFrame(raf);
            clone?.remove();
            clone = null;
            document.documentElement.classList.remove('card-dragging');
            dispatch({ type: 'end' });
            if (!hit) return;
            const { board: b, act: run } = latest.current;
            const to = dropTarget(
              { ...DRAG_IDLE, id, from, lane },
              hit.col,
              b?.issues ?? [],
              hit.lane,
            );
            if (to)
              void run(() => patchIssue(id, { column: to }), {
                optimistic: (x) => (markUserMove(id), withColumn(x, id, to)),
              });
          },
        },
      );

      function tick() {
        const { x, y } = drag.pointer;
        let moved = false;
        for (const [n, el] of scrollers.entries()) {
          const root = el === document.scrollingElement;
          const r = root
            ? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }
            : el.getBoundingClientRect();
          const vx = el.scrollWidth > el.clientWidth ? edges.speed(`${n}x`, x, r.left, r.right) : 0;
          const vy =
            el.scrollHeight > el.clientHeight ? edges.speed(`${n}y`, y, r.top, r.bottom) : 0;
          if (!vx && !vy) continue;
          const bx = el.scrollLeft;
          const by = el.scrollTop;
          el.scrollLeft = bx + vx;
          el.scrollTop = by + vy;
          if (el.scrollLeft !== bx || el.scrollTop !== by) moved = true;
        }
        edges.prime();
        if (moved) drag.refresh();
        raf = requestAnimationFrame(tick);
      }

      const swallowClick = (ev: MouseEvent) => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      const onMove = (ev: globalThis.PointerEvent) => {
        if (ev.pointerId === pid) drag.move(ev.clientX, ev.clientY);
      };
      const onUp = (ev: globalThis.PointerEvent) => {
        if (ev.pointerId !== pid) return;
        drag.move(ev.clientX, ev.clientY);
        const swallow = drag.up();
        detach();
        if (swallow) {
          // the click that follows this release belongs to the drag, not to the card
          window.addEventListener('click', swallowClick, true);
          setTimeout(() => window.removeEventListener('click', swallowClick, true), 0);
        }
      };
      const onCancel = (ev: globalThis.PointerEvent) => {
        if (ev.pointerId !== pid) return;
        drag.abort();
        detach();
      };
      const onKey = (ev: KeyboardEvent) => {
        if (ev.key !== 'Escape' || drag.phase !== 'lifted') return;
        ev.preventDefault();
        ev.stopPropagation();
        drag.abort();
      };
      function detach() {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        window.removeEventListener('keydown', onKey, true);
        if (stop.current === halt) stop.current = null;
      }
      function halt() {
        drag.abort();
        detach();
      }
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      window.addEventListener('keydown', onKey, true);
      stop.current = halt;
    },
    [],
  );

  const card = useCallback(
    (id: string, from: Column, lane: string | null = null) => ({
      dragging: s.id === id,
      onPointerDown: (e: PointerEvent<HTMLDivElement>) => begin(e, id, from, lane),
    }),
    [s.id, begin],
  );

  const column = useCallback(
    (col: Column, lane: string | null = null) => ({
      over: !!s.id && s.over === col && s.overLane === lane && s.from !== col,
    }),
    [s],
  );

  return { state: s, card, column };
}
