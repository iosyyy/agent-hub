import { act, fireEvent, render } from '@testing-library/react';

import { LANES_KEY } from '@/features/board/lane-fold';
import { cellOf } from '@/features/board/useBoardDnd';
import { fixtureBoard } from '@/lib/api';
import { EMPTY_FILTERS, filterIssues } from '@/lib/board';
import { buildLanes } from '@/lib/lanes';
import { Wrap } from '@/test-utils';

import { Columns, THIN_COL, thinColumns } from './BoardParts';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/',
}));

const b = fixtureBoard();
const live = filterIssues(b, b.issues, EMPTY_FILTERS);

function board(skin: 'board-v2' | 'material3', issues = live, filters = EMPTY_FILTERS) {
  return render(
    <Wrap skin={skin}>
      <Columns
        board={b}
        issues={issues}
        filters={filters}
        selectedId=""
        onOpen={() => {}}
        loading={false}
        lanes
      />
    </Wrap>,
  );
}

describe('board lanes (design B)', () => {
  beforeEach(() => localStorage.removeItem(LANES_KEY));

  it('board-v2: one shared column-head row, then lanes in order with their headers', () => {
    const { container } = board('board-v2');
    const heads = [...container.querySelectorAll('.lheads .lh')].map((h) =>
      h.textContent?.replace('+', '').trim(),
    );
    expect(heads).toEqual(['To do 2', 'Needs you 2', 'In progress 2', 'In review 3', 'Done 2']);
    expect(container.querySelectorAll('.col')).toHaveLength(0);
    const lanes = [...container.querySelectorAll<HTMLElement>('.lane')];
    // fixed order by requirement ID, Unsorted last (2026-12-20)
    expect(lanes.map((l) => l.dataset.lane)).toEqual(
      buildLanes(b, filterIssues(b, b.issues, EMPTY_FILTERS)).map((l) => l.key),
    );
    expect(lanes.at(-1)!.dataset.lane).toBe('inbox');
    const acme = lanes.find((l) => l.dataset.lane === 'p_ACME-1949')!;
    const mineOf = (pid: string) => live.filter((i) => i.project_id === pid);
    // the header (board R1): chevron, one mark, title, theme chip, done/total and a bar; "N waiting for you" only
    // on a lane that has some
    const first = acme.querySelector('.lhd')!;
    const waits = buildLanes(b, filterIssues(b, b.issues, EMPTY_FILTERS)).find((x) => x.key === 'p_ACME-1949')!.waiting;
    expect([...first.children].map((c) => c.classList[0])).toEqual(
      waits ? ['car', 'sq', 'ln', 'n', 'lprog', 'w'] : ['car', 'sq', 'ln', 'n', 'lprog'],
    );
    expect(waits).toBeGreaterThan(0);
    expect(first.querySelector('.w')).toHaveTextContent(`${waits} waiting for you`);
    expect(first.querySelectorAll('.llogo')).toHaveLength(1);
    expect(first.querySelector('.ln')).toHaveTextContent('ACME-1949 V3 release');
    const mine = mineOf('p_ACME-1949');
    const done = mine.filter((i) => i.column === 'done').length;
    expect(first.querySelector('.n')).toHaveTextContent(`${done}/${mine.length}`);
    expect(first.querySelector<HTMLElement>('.lprog i')!.style.width).toBe(
      `${Math.round((done / mine.length) * 100)}%`,
    );
    for (const l of lanes)
      expect(Boolean(l.querySelector('.lhd .w'))).toBe(
        buildLanes(b, filterIssues(b, b.issues, EMPTY_FILTERS)).find((x) => x.key === l.dataset.lane)!.waiting > 0,
      );
    // five cells per lane, cards in their column; a cell without a card is marked bare (no grey placeholder)
    expect(acme.querySelectorAll('.lrow .cell')).toHaveLength(5);
    expect(
      acme.querySelector('.cell[data-col="attention"] .card[data-issue="i_local_0f0f0f0f"]'),
    ).not.toBeNull();
    for (const cell of acme.querySelectorAll('.lrow .cell'))
      expect(cell.classList.contains('bare')).toBe(!cell.querySelector('.card, .more-done'));
    // the lane names the requirement: its cards drop the requirement picker
    expect(container.querySelector('.lane .card .proj')).toBeNull();
  });

  it('a lane folds and stays folded in this browser', () => {
    const { container, unmount } = board('board-v2');
    const lane = () => container.querySelector('.lane[data-lane="inbox"]')!;
    fireEvent.click(lane().querySelector('.lhd')!);
    expect(lane().querySelector('.lhd')).toHaveAttribute('aria-expanded', 'false');
    expect(lane().querySelector('.lrow')).toBeNull();
    expect(JSON.parse(localStorage.getItem(LANES_KEY)!)).toEqual(['inbox']);
    unmount();
    const again = board('board-v2');
    expect(again.container.querySelector('.lane[data-lane="inbox"] .lrow')).toBeNull();
    expect(again.container.querySelector('.lane[data-lane="p_agent-hub"] .lrow')).not.toBeNull();
    act(() => {
      fireEvent.click(again.container.querySelector('.lane[data-lane="inbox"] .lhd')!);
    });
    expect(again.container.querySelector('.lane[data-lane="inbox"] .lrow')).not.toBeNull();
    expect(localStorage.getItem(LANES_KEY)).toBe('[]');
  });

  it('Show N done earlier opens one lane only', () => {
    const withArchived = { ...EMPTY_FILTERS, archived: true };
    const { container, getByText } = board(
      'board-v2',
      filterIssues(b, b.issues, withArchived),
      withArchived,
    );
    const acme = container.querySelector('.lane[data-lane="p_ACME-1949"]')!;
    expect(acme.querySelector('.cell[data-col="done"] .card[data-issue="i_landing"]')).toBeNull();
    fireEvent.click(getByText('Show 1 older'));
    expect(
      acme.querySelector('.cell[data-col="done"] .card[data-issue="i_landing"]'),
    ).not.toBeNull();
    expect(acme.querySelector('.more-done')).toHaveTextContent('Done in last 24 h');
    expect(container.querySelectorAll('.more-done')).toHaveLength(1);
  });

  it('material3: the same lanes and the same card content, drawn with Material parts', () => {
    const { container } = board('material3');
    expect(container.querySelectorAll('.lheads .lh')).toHaveLength(5);
    expect(container.querySelectorAll('.lane')).toHaveLength(5);
    expect(container.querySelector('.lane .lhd .car .sym')).toHaveTextContent('expand_more');
    expect(container.querySelector('.lane .card md-ripple')).not.toBeNull();
    // the lane names the requirement, so its cards have no requirement chip; the meta row has the category icon + ID
    expect(container.querySelector('.lane .card md-assist-chip.reqchip')).toBeNull();
    expect(container.querySelector('.lane .lhd .lprog i')).not.toBeNull();
    expect(container.querySelector('.lane .card .meta svg.catic')).not.toBeNull();
    expect(container.querySelector('.lane .card .cring')).toBeNull(); // lanes on: no context ring
  });

  it('ungrouped (No grouping): five columns of design A cards', () => {
    const { container } = render(
      <Wrap skin="board-v2">
        <Columns
          board={b}
          issues={live}
          filters={EMPTY_FILTERS}
          selectedId=""
          onOpen={() => {}}
          loading={false}
        />
      </Wrap>,
    );
    expect(container.querySelectorAll('.col')).toHaveLength(5);
    expect(container.querySelectorAll('.lane')).toHaveLength(0);
    expect(container.querySelector('.col .card .proj')).not.toBeNull();
  });

  it('Group: Subtask (Jira "Group: Subtask"): a lane per parent with "N subtasks", the rest in No subtasks', () => {
    const all = filterIssues(b, b.issues, { ...EMPTY_FILTERS, archived: true });
    const { container } = render(
      <Wrap skin="board-v2">
        <Columns
          board={b}
          issues={all}
          filters={{ ...EMPTY_FILTERS, archived: true }}
          selectedId=""
          onOpen={() => {}}
          loading={false}
          lanes
          laneBy="parent"
        />
      </Wrap>,
    );
    const lanes = [...container.querySelectorAll<HTMLElement>('.lane')];
    expect(lanes.map((l) => l.dataset.lane)).toEqual(['parent:i_hub12', 'parent:none']);
    expect(lanes[0]!.querySelector('.lhd .ln')).toHaveTextContent(/^HUB-12 /);
    const kids = b.issues.filter((i) => i.parent_id === 'i_hub12');
    expect(lanes[0]!.querySelector('.lhd .n')).toHaveTextContent(
      `${kids.filter((i) => i.column === 'done').length}/${kids.length}`,
    );
    // a lane whose tasks are all done starts folded (2026-12-20): header only
    const hubDone = b.issues
      .filter((i) => i.parent_id === 'i_hub12')
      .every((i) => i.column === 'done');
    expect(lanes[0]!.querySelectorAll('.card')).toHaveLength(hubDone ? 0 : 2);
    expect(lanes[1]!.querySelector('.lhd .ln')).toHaveTextContent('No subtasks');
    expect(container.querySelector('.card[data-issue="i_hub12"]')).toBeNull(); // the parent is the lane header
    // lanes per parent task do not name the requirement: the cards keep their requirement picker
    expect(lanes[1]!.querySelector('.card .proj')).not.toBeNull();
  });
});

describe('empty columns shrink to a strip (board R1)', () => {
  beforeEach(() => localStorage.removeItem(LANES_KEY));
  const busy = live.filter((i) => i.column !== 'todo' && i.column !== 'attention');

  it('thinColumns: the columns without a card, unless the whole board is empty', () => {
    expect([...thinColumns([['todo', 0], ['attention', 0], ['running', 3], ['review', 1], ['done', 2]])]).toEqual([
      'todo',
      'attention',
    ]);
    expect(thinColumns([['todo', 1], ['attention', 2], ['running', 3], ['review', 1], ['done', 2]]).size).toBe(0);
    expect(thinColumns([['todo', 0], ['attention', 0], ['running', 0], ['review', 0], ['done', 0]]).size).toBe(0);
  });

  for (const skin of ['board-v2', 'material3'] as const) {
    it(`${skin} lanes: a 44 px track, the name written down the strip, cells that still take a drop`, () => {
      const { container } = board(skin, busy);
      const root = container.querySelector<HTMLElement>('.board.lanes')!;
      expect(root.style.getPropertyValue('--bcols')).toBe(
        `${THIN_COL}px ${THIN_COL}px var(--bcol) var(--bcol) var(--bcol)`,
      );
      const heads = [...container.querySelectorAll('.lheads .lh')];
      expect(heads).toHaveLength(5);
      expect(heads.map((h) => h.classList.contains('thin'))).toEqual([true, true, false, false, false]);
      expect(heads[0]).toHaveTextContent('To do · 0');
      expect(heads[1]).toHaveTextContent('Needs you · 0');
      expect(heads[0]!.querySelector('.vt')).not.toBeNull();
      expect(heads[0]!.querySelector('.add')).toBeNull();
      // every open lane keeps a cell for the column, so a card can be dropped there
      for (const row of container.querySelectorAll('.lrow')) {
        expect(row.querySelectorAll('.cell')).toHaveLength(5);
        expect(row.querySelector('.cell.thin[data-col="todo"]')).not.toBeNull();
        expect(cellOf(row.querySelector('.cell.thin[data-col="attention"]'))?.col).toBe('attention');
      }
    });
  }

  it('a card in the column brings it back to full width', () => {
    const one = busy.concat(live.filter((i) => i.column === 'todo').slice(0, 1));
    const { container } = board('board-v2', one);
    expect(container.querySelector<HTMLElement>('.board')!.style.getPropertyValue('--bcols')).toBe(
      `var(--bcol) ${THIN_COL}px var(--bcol) var(--bcol) var(--bcol)`,
    );
    expect(container.querySelector('.lheads .lh[data-col="todo"]')).not.toHaveClass('thin');
    expect(container.querySelector('.lheads .lh[data-col="todo"] .add')).not.toBeNull();
  });

  it('Done with only older cards behind "Show older" keeps its width', () => {
    const old = live
      .filter((i) => i.column !== 'done')
      .concat(live.filter((i) => i.column === 'done').map((i) => ({ ...i, last_at: b.now - 3 * 86400 })));
    const { container } = board('board-v2', old);
    expect(container.querySelector('.lheads .lh[data-col="done"]')).not.toHaveClass('thin');
    expect(container.querySelector('.lheads .lh[data-col="done"]')).toHaveTextContent('Done 0');
    expect(container.querySelector('.more-done')).not.toBeNull();
  });

  it('no matching task: the five columns stay as they are', () => {
    const { container } = board('board-v2', []);
    expect(container.querySelectorAll('.lheads .lh.thin')).toHaveLength(0);
    expect(container.querySelector('.lnone')).toHaveTextContent('No matching tasks');
  });

  it('ungrouped: an empty column is a strip too', () => {
    const { container } = render(
      <Wrap skin="board-v2">
        <Columns
          board={b}
          issues={busy}
          filters={EMPTY_FILTERS}
          selectedId=""
          onOpen={() => {}}
          loading={false}
        />
      </Wrap>,
    );
    const cols = [...container.querySelectorAll('.col')];
    expect(cols.map((c) => c.classList.contains('thin'))).toEqual([true, true, false, false, false]);
    expect(cols[0]!.querySelector('.colh.thin')).toHaveTextContent('To do · 0');
    expect(cellOf(cols[0]!)?.col).toBe('todo');
  });
});
