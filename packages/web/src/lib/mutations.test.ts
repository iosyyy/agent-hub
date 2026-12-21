import { QueryClient } from '@tanstack/react-query';

import { ApiError, fixtureBoard } from './api';
import { withColumn } from './board';
import { FIXTURE_REFUSED, runAction } from './mutations';
import type { BoardData } from './queries';
import { WriteGate } from './write-gate';

function setup() {
  const qc = new QueryClient();
  const board = fixtureBoard();
  qc.setQueryData<BoardData>(['board', false], { board, fixture: false });
  const toast = { show: vi.fn() };
  const invalidate = vi.spyOn(qc, 'invalidateQueries');
  return { qc, board, toast, invalidate };
}

describe('runAction', () => {
  it('applies the optimistic patch, toasts success and refetches the board', async () => {
    const { qc, toast, invalidate } = setup();
    const fn = vi.fn(async () => ({ ok: true as const }));
    const r = await runAction(qc, toast, false, fn, {
      optimistic: (b) => withColumn(b, 'i_hub14', 'review'),
      ok: 'Moved to In review',
    });
    expect(r).toEqual({ ok: true });
    expect(
      qc.getQueryData<BoardData>(['board', false])!.board.issues.find((i) => i.id === 'i_hub14'),
    ).toMatchObject({ column: 'review', column_source: 'manual' });
    expect(toast.show).toHaveBeenCalledWith('Moved to In review', 'ok');
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['board'] });
  });

  it('shows the server sentence on failure and still refetches (which undoes the optimistic patch)', async () => {
    const { qc, toast, invalidate } = setup();
    const r = await runAction(qc, toast, false, async () => {
      throw new ApiError('This run has already stopped', 409);
    });
    expect(r).toBeUndefined();
    expect(toast.show).toHaveBeenCalledWith('This run has already stopped', 'error');
    expect(invalidate).toHaveBeenCalled();
  });

  it('refuses on sample data without calling the API', async () => {
    const { qc, toast } = setup();
    const fn = vi.fn();
    expect(await runAction(qc, toast, true, fn)).toBeUndefined();
    expect(fn).not.toHaveBeenCalled();
    expect(toast.show).toHaveBeenCalledWith(FIXTURE_REFUSED(), 'error');
  });
});

describe('runAction · overlapping writes', () => {
  it('two quick drags keep both optimistic moves and refetch once, after the last one', async () => {
    const { qc, toast, invalidate } = setup();
    const gate = new WriteGate();
    let finishA!: () => void;
    let finishB!: () => void;
    const a = runAction(
      qc,
      toast,
      false,
      () => new Promise<{ ok: true }>((r) => (finishA = () => r({ ok: true }))),
      { optimistic: (b) => withColumn(b, 'i_hub14', 'review') },
      gate,
    );
    const b = runAction(
      qc,
      toast,
      false,
      () => new Promise<{ ok: true }>((r) => (finishB = () => r({ ok: true }))),
      { optimistic: (b) => withColumn(b, 'i_acme1532', 'done') },
      gate,
    );
    await new Promise((r) => setTimeout(r, 0));
    finishA();
    await a;
    expect(invalidate).not.toHaveBeenCalled(); // B still in flight: no refetch that could snap A or B back
    const cols = () =>
      Object.fromEntries(
        qc.getQueryData<BoardData>(['board', false])!.board.issues.map((i) => [i.id, i.column]),
      );
    expect(cols()).toMatchObject({ i_hub14: 'review', i_acme1532: 'done' });
    finishB();
    await b;
    expect(invalidate).toHaveBeenCalledTimes(1);
  });
});
