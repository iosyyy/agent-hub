// Drag-and-drop between board columns as a small reducer (unit tested): which card is in the air, which column it
// hovers, and what a drop means (a manual column for the issue, or nothing when it lands where it started).
// With lanes (board design B) a card moves between the columns of its own lane only: `lane` is the lane it was
// picked up in, and a cell of another lane is not a drop target. Without lanes every `lane` is null.
import type { Column, Issue } from '@shared/types';

export type DragState = {
  id: string | null;
  from: Column | null;
  over: Column | null;
  lane: string | null;
  overLane: string | null;
};
export const DRAG_IDLE: DragState = {
  id: null,
  from: null,
  over: null,
  lane: null,
  overLane: null,
};

export type DragAction =
  | { type: 'start'; id: string; from: Column; lane?: string | null }
  | { type: 'over'; col: Column; lane?: string | null }
  | { type: 'leave'; col: Column; lane?: string | null }
  | { type: 'end' };

/** A cell of `lane` (null = no lanes) accepts the card in the air. */
export const sameLane = (s: DragState, lane: string | null | undefined) =>
  !!s.id && s.lane === (lane ?? null);

export function dragReducer(s: DragState, a: DragAction): DragState {
  switch (a.type) {
    case 'start':
      return { id: a.id, from: a.from, over: null, lane: a.lane ?? null, overLane: null };
    case 'over': {
      const lane = a.lane ?? null;
      if (!sameLane(s, lane) || (s.over === a.col && s.overLane === lane)) return s;
      return { ...s, over: a.col, overLane: lane };
    }
    case 'leave':
      return s.over === a.col && s.overLane === (a.lane ?? null)
        ? { ...s, over: null, overLane: null }
        : s;
    case 'end':
      return DRAG_IDLE;
  }
}

/** The column a drop on `col` (of `lane`) moves the dragged issue to, or null when nothing changes. */
export function dropTarget(
  s: DragState,
  col: Column,
  issues: Pick<Issue, 'id' | 'column'>[],
  lane: string | null = null,
): Column | null {
  if (!s.id || s.lane !== lane) return null;
  const i = issues.find((x) => x.id === s.id);
  if (!i || i.column === col) return null;
  return col;
}

/** A cell under the pointer: its column and its lane (null on a board without lanes). */
export type Hit = { col: Column; lane: string | null } | null;

/** Pixels the pointer must travel before a press becomes a drag (below it, the press is a click). */
export const DRAG_THRESHOLD = 4;

export type PointerDragHooks = {
  /** The cell under a viewport point (the board's DOM hit test; injected so this stays unit-testable). */
  hitAt: (x: number, y: number) => Hit;
  /** The press became a drag: show the clone, dim the card. */
  onLift: () => void;
  /** The pointer moved by (dx, dy) since the press, now at (x, y): move the clone. */
  onMove: (dx: number, dy: number, x: number, y: number) => void;
  /** The drop target changed: a cell of the card's own lane, or null (outside, or another lane). */
  onHover: (hit: Hit) => void;
  /** Released over `hit` (a cell of its own lane), or aborted (`hit` null): clean up and, for a hit, move the card. */
  onEnd: (hit: Hit) => void;
};

/**
 * One press on a card, as a small state machine (unit tested; useBoardDnd wires it to pointer events):
 * idle until the pointer travels DRAG_THRESHOLD px, then lifted; each move hit-tests the cell under the pointer and
 * keeps only cells of the card's own lane; up drops there; Escape / pointercancel abort. `up()` returns whether the
 * click that follows must be swallowed (true after a drag or an abort, false for a plain click, which opens the card).
 */
export function pointerDrag(
  start: { x: number; y: number; lane: string | null },
  h: PointerDragHooks,
) {
  let phase: 'pressed' | 'lifted' | 'aborted' | 'done' = 'pressed';
  let hit: Hit = null;
  let last = { x: start.x, y: start.y };
  const same = (a: Hit, b: Hit) => a === b || (!!a && !!b && a.col === b.col && a.lane === b.lane);
  const retarget = () => {
    const raw = h.hitAt(last.x, last.y);
    const next = raw && raw.lane === start.lane ? raw : null;
    if (!same(next, hit)) {
      hit = next;
      h.onHover(hit);
    }
  };
  return {
    get phase() {
      return phase;
    },
    get hit() {
      return hit;
    },
    move(x: number, y: number) {
      if (phase === 'aborted' || phase === 'done') return;
      last = { x, y };
      const dx = x - start.x;
      const dy = y - start.y;
      if (phase === 'pressed') {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
        phase = 'lifted';
        h.onLift();
      }
      h.onMove(dx, dy, x, y);
      retarget();
    },
    /** Re-hit-test where the pointer is (after the board scrolled under it). */
    refresh() {
      if (phase === 'lifted') retarget();
    },
    up(): boolean {
      if (phase === 'pressed') {
        phase = 'done';
        return false;
      }
      if (phase === 'lifted') h.onEnd(hit);
      const swallow = phase === 'lifted' || phase === 'aborted';
      phase = 'done';
      return swallow;
    },
    /** Escape / pointercancel: a lifted card goes back where it was (the release that follows opens nothing). */
    abort() {
      if (phase !== 'lifted') return;
      h.onEnd(null);
      phase = 'aborted';
    },
    get pointer() {
      return last;
    },
  };
}
export type PointerDrag = ReturnType<typeof pointerDrag>;
