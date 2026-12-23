import type { Board } from '@shared/types';
import { fireEvent, render, screen } from '@testing-library/react';

import fixture from '@/fixtures/board-v2.json';
import { setLang } from '@/i18n';
import { zh } from '@/i18n/zh';
import { Wrap } from '@/test-utils';

import { RunFields, tierNote, useRunFields } from './run-fields';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

const board = ((fixture as { board?: Board }).board ?? fixture) as Board;

function Harness({ todo, b = board }: { todo: boolean; b?: Board }) {
  const run = useRunFields(b.capabilities, { todo });
  return (
    <>
      <RunFields run={run} board={b} />
      <output data-testid="free">{run.free?.name}</output>
    </>
  );
}

describe('RunFields', () => {
  it.each([true, false])(
    'offers every configured agent tier (todo=%s), none hidden to fit the grid',
    (todo) => {
      render(
        <Wrap>
          <Harness todo={todo} />
        </Wrap>,
      );
      expect(board.capabilities?.profiles.length).toBe(3);
      for (const p of board.capabilities?.profiles ?? [])
        expect(screen.getByText(p.label)).toBeInTheDocument();
    },
  );

  it('a tier blocked by an account failure is not "free" and says why', () => {
    const caps = board.capabilities!;
    const at = Date.now() / 1000 - 600;
    const b = {
      ...board,
      capabilities: {
        ...caps,
        profiles: caps.profiles.map((p) =>
          p.name === 'opus'
            ? { ...p, running: 0, blocked: { reason: 'You hit your spend cap', at } }
            : p,
        ),
      },
    } as Board;
    render(
      <Wrap>
        <Harness todo={false} b={b} />
      </Wrap>,
    );
    expect(screen.getByTestId('free').textContent).not.toBe('opus');
    expect(screen.getByText(/Unavailable: Workspace spend cap reached \(10 min ago\)/)).toBeInTheDocument();
  });
});

describe('budget field', () => {
  it('empty = no limit, a positive number = a cap, anything else is refused', async () => {
    const { parseBudget, budgetPlaceholder, BUDGET_LABEL } = await import('./run-fields');
    expect(parseBudget('')).toBeNull();
    expect(parseBudget('  ')).toBeNull();
    expect(parseBudget('2.5')).toBe(2.5);
    expect(parseBudget('0')).toBe('bad');
    expect(parseBudget('-1')).toBe('bad');
    expect(parseBudget('lots')).toBe('bad');
    expect(budgetPlaceholder(null)).toBe('No cap');
    expect(budgetPlaceholder(4)).toBe('Default $4');
    expect(BUDGET_LABEL()).toBe('Budget cap ($)');
  });

  it('dispatches without budget_usd when the field is empty', () => {
    function Probe() {
      const run = useRunFields(
        { ...board.capabilities!, default_budget_usd: null },
        { todo: false },
      );
      return (
        <>
          <RunFields run={run} board={board} />
          <output data-testid="body">{JSON.stringify(run.value())}</output>
        </>
      );
    }
    render(
      <Wrap>
        <Probe />
      </Wrap>,
    );
    const got = JSON.parse(screen.getByTestId('body').textContent ?? '{}') as { body: object };
    expect(got.body).not.toHaveProperty('budget_usd');
    expect(screen.getAllByText('Budget cap ($)').length).toBeGreaterThan(0);
  });
});

describe('auto rework', () => {
  it('is off, and goes along only once it is switched on', () => {
    function Probe() {
      const run = useRunFields(board.capabilities, { todo: false });
      return (
        <>
          <RunFields run={run} board={board} />
          <output data-testid="body">{JSON.stringify(run.value())}</output>
        </>
      );
    }
    render(
      <Wrap>
        <Probe />
      </Wrap>,
    );
    const body = () => (JSON.parse(screen.getByTestId('body').textContent ?? '{}') as { body: object }).body;
    const sw = screen.getByRole('switch', { name: 'Auto rework' });
    expect(sw).toHaveAttribute('aria-checked', 'false');
    expect(body()).not.toHaveProperty('rework');
    fireEvent.click(sw);
    expect(body()).toMatchObject({ rework: true });
  });
});

describe('tierNote', () => {
  afterEach(() => setLang('en', false));

  it('translates the shipped notes and leaves the rest as written', () => {
    expect(tierNote('small fixes, reviews')).toBe('small fixes, reviews');
    expect(tierNote('  My own note ')).toBe('My own note');
    expect(tierNote(null)).toBe('');
    setLang('zh', false);
    expect(tierNote('small fixes, reviews')).toBe(zh['small fixes, reviews']);
    expect(tierNote('parallel slices, second checks')).toBe(zh['parallel slices, second checks']);
    expect(tierNote('My own note')).toBe('My own note');
  });
});
