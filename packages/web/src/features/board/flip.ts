// Cards that change place by themselves (a refresh moves In progress → Done, a lane change, a new task, an archived one)
// animate instead of jumping: FLIP for moves (measure the old place, render in the new one, animate the transform
// back to none), a fade / scale in for new cards and a fade out for removed ones. A move the user made — a drop, the
// keyboard or the "Move to" menu — is marked and not animated, neither the optimistic move nor the refresh after it.
// Off under prefers-reduced-motion.
import { type RefObject, useLayoutEffect, useRef } from 'react';

import { isUserMove } from '@/lib/user-moves';

export { isUserMove, markUserMove } from '@/lib/user-moves';

export type Rect = { x: number; y: number; w: number; h: number };
export type FlipPlan = { moves: Array<{ id: string; dx: number; dy: number }>; enters: string[]; leaves: string[] };

/** What to animate between two layouts. The first layout (prev null) animates nothing. */
export function planFlip(
  prev: Map<string, Rect> | null,
  next: Map<string, Rect>,
  userMoved: (id: string) => boolean = isUserMove,
): FlipPlan {
  const plan: FlipPlan = { moves: [], enters: [], leaves: [] };
  if (!prev) return plan;
  for (const [id, r] of next) {
    if (userMoved(id)) continue;
    const o = prev.get(id);
    if (!o) {
      plan.enters.push(id);
      continue;
    }
    const dx = o.x - r.x;
    const dy = o.y - r.y;
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) plan.moves.push({ id, dx, dy });
  }
  for (const id of prev.keys()) if (!next.has(id) && !userMoved(id)) plan.leaves.push(id);
  return plan;
}

type Seen = { rect: Rect; view: DOMRect; el: HTMLElement; box: Partial<CSSStyleDeclaration> };
const BOX = ['backgroundColor', 'border', 'borderRadius', 'boxShadow', 'color', 'padding', 'font'] as const;

/** Card positions inside the board, independent of page, board and column scrolling. */
function measure(root: HTMLElement): Map<string, Seen> {
  const base = root.getBoundingClientRect();
  const out = new Map<string, Seen>();
  for (const el of root.querySelectorAll<HTMLElement>('[data-issue]')) {
    const id = el.dataset.issue!;
    const v = el.getBoundingClientRect();
    const col = el.closest<HTMLElement>('.cards, .cell');
    out.set(id, {
      rect: {
        x: v.left - base.left + root.scrollLeft,
        y: v.top - base.top + root.scrollTop + (col?.scrollTop ?? 0),
        w: v.width,
        h: v.height,
      },
      view: v,
      el,
      box: boxOf(el),
    });
  }
  return out;
}

function boxOf(el: HTMLElement): Partial<CSSStyleDeclaration> {
  if (typeof getComputedStyle !== 'function') return {};
  const cs = getComputedStyle(el);
  return Object.fromEntries(BOX.map((k) => [k, cs[k]])) as Partial<CSSStyleDeclaration>;
}

const reduced = () =>
  typeof window === 'undefined' || !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';

function run(el: HTMLElement, cls: string, frames: Keyframe[], ms: number, done?: () => void) {
  if (typeof el.animate !== 'function') return done?.();
  el.classList.add(cls);
  const a = el.animate(frames, { duration: ms, easing: EASE });
  a.onfinish = a.oncancel = () => {
    el.classList.remove(cls);
    done?.();
  };
}

/** What is placed where: the shown cards' ids with their column and lane (a change is what gets animated). */
export function layoutKey(issues: ReadonlyArray<{ id: string; column: string; project_id?: string | null; parent_id?: string | null; archived?: boolean }>, lanes: string): string {
  return issues
    .map((i) => `${i.id}:${i.column}:${lanes === 'parent' ? (i.parent_id ?? '') : lanes ? (i.project_id ?? '') : ''}:${i.archived ? 1 : 0}`)
    .join('|');
}

/**
 * Animates the cards under `ref` when the data moves them (`dataKey`: every task's column / lane / archive state).
 * A change of what is shown (`viewKey`: filters, grouping) only re-measures: filtering is the user's own doing.
 */
export function useCardFlip(ref: RefObject<HTMLElement | null>, dataKey: string, viewKey: string) {
  const last = useRef<Map<string, Seen> | null>(null);
  const lastView = useRef(viewKey);
  useLayoutEffect(() => {
    // a resize re-lays the board out without anything moving: start the next comparison from there
    const root = ref.current;
    const on = () => {
      if (root && last.current) last.current = measure(root);
    };
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, [ref]);
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const now = measure(root);
    const before = last.current;
    last.current = now;
    const sameView = lastView.current === viewKey;
    lastView.current = viewKey;
    if (!before || !sameView || reduced()) return;
    const toRects = (m: Map<string, Seen>) => new Map([...m].map(([k, v]) => [k, v.rect]));
    const plan = planFlip(toRects(before), toRects(now));
    for (const m of plan.moves)
      run(now.get(m.id)!.el, 'flip-move', [{ transform: `translate(${m.dx}px, ${m.dy}px)` }, { transform: 'none' }], 300);
    for (const id of plan.enters)
      run(now.get(id)!.el, 'flip-enter', [{ opacity: 0, transform: 'scale(0.96)' }, { opacity: 1, transform: 'none' }], 260);
    for (const id of plan.leaves) {
      const old = before.get(id)!;
      if (old.el.isConnected) continue;
      // the removed card fades out where it was, as a detached copy over the page
      // a copy over the page (class flip-ghost, not card, so it never counts as a card) with the card's box styles
      const ghost = old.el.cloneNode(true) as HTMLElement;
      ghost.className = 'flip-ghost';
      Object.assign(ghost.style, old.box);
      Object.assign(ghost.style, {
        position: 'fixed',
        left: `${old.view.left}px`,
        top: `${old.view.top}px`,
        width: `${old.view.width}px`,
        height: `${old.view.height}px`,
        margin: '0',
        pointerEvents: 'none',
        zIndex: '30',
      });
      ghost.setAttribute('aria-hidden', 'true');
      ghost.removeAttribute('data-issue');
      document.body.appendChild(ghost);
      run(ghost, 'flip-leave', [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.96)' }], 240, () =>
        ghost.remove(),
      );
      if (typeof ghost.animate !== 'function') ghost.remove();
    }
  }, [ref, dataKey, viewKey]);
}
