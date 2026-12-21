// Cards the user moved themselves (a drop, the keyboard, the "Move to" menu, any edit from the board): the board's
// move animation (features/board/flip.ts) skips them for a few seconds, the optimistic move and the refresh after it.
const USER_MOVE_MS = 6000;
const userMoves = new Map<string, number>();

/** The user moved this card themselves (drop, keyboard, menu): its next re-placements are not animated. */
export function markUserMove(id: string, now = Date.now()): void {
  userMoves.set(id, now + USER_MOVE_MS);
}

export function isUserMove(id: string, now = Date.now()): boolean {
  const until = userMoves.get(id);
  if (until === undefined) return false;
  if (until < now) {
    userMoves.delete(id);
    return false;
  }
  return true;
}

