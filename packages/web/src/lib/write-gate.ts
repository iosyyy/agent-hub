// Writes vs the 5 s board poll. While any write is in flight the poll keeps what is on screen (the optimistic
// state), and a poll that started before a write began is thrown away when it lands. When the last write ends the
// board is refetched once. Without this, two quick drags snap back: the poll between them returns the old board.

export class WriteGate {
  private inflight = 0;
  private gen = 0;

  /** A write starts. */
  begin() {
    this.inflight += 1;
    this.gen += 1;
  }

  /** A write ends; true when it was the last one (time to refetch). */
  end(): boolean {
    this.inflight = Math.max(0, this.inflight - 1);
    return this.inflight === 0;
  }

  get busy() {
    return this.inflight > 0;
  }

  /** Stamp a poll when it starts… */
  stamp(): number {
    return this.gen;
  }

  /** …and ask when it lands whether its result may replace the screen. */
  fresh(stamp: number): boolean {
    return this.inflight === 0 && stamp === this.gen;
  }
}

export const writeGate = new WriteGate();
