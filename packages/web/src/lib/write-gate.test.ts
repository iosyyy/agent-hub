import { WriteGate } from './write-gate';

describe('WriteGate', () => {
  it('a poll that started before a write is stale; one after the writes is fresh', () => {
    const g = new WriteGate();
    const before = g.stamp();
    g.begin();
    expect(g.busy).toBe(true);
    expect(g.fresh(before)).toBe(false); // in flight
    expect(g.end()).toBe(true);
    expect(g.fresh(before)).toBe(false); // started before the write
    expect(g.fresh(g.stamp())).toBe(true);
  });

  it('two overlapping writes: only the last end asks for the refetch', () => {
    const g = new WriteGate();
    g.begin();
    g.begin();
    const mid = g.stamp();
    expect(g.end()).toBe(false);
    expect(g.fresh(mid)).toBe(false);
    expect(g.end()).toBe(true);
    expect(g.end()).toBe(true); // never negative
  });
});
