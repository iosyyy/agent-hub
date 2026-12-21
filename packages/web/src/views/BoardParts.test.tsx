import { act, fireEvent, render } from '@testing-library/react';

import { LANES_KEY } from '@/features/board/lane-fold';
import { fixtureBoard } from '@/lib/api';
import { EMPTY_FILTERS, filterIssues } from '@/lib/board';
import { buildLanes } from '@/lib/lanes';
import { Wrap } from '@/test-utils';

import { Columns } from './BoardParts';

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
    const first = acme.querySelector('.lhd')!;
    expect(first.querySelector('.ln')).toHaveTextContent('ACME-1949 V3 release');
    expect(first.querySelector('.n')).toHaveTextContent('5 tasks');
    expect(first.querySelector('.w')).toHaveTextContent('· 2 waiting for you');
    expect(
      lanes.find((l) => l.dataset.lane === 'p_agent-hub')!.querySelector('.lhd .w'),
    ).toBeNull();
    // five cells per lane, cards in their column; cards keep the Jira-epic requirement chip (2026-12-20)
    expect(acme.querySelectorAll('.lrow .cell')).toHaveLength(5);
    expect(
      acme.querySelector('.cell[data-col="attention"] .card[data-issue="i_local_0f0f0f0f"]'),
    ).not.toBeNull();
    expect(acme.querySelector('.card .proj')).toHaveTextContent('ACME-1949');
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
    fireEvent.click(getByText('Show 1 done earlier'));
    expect(
      acme.querySelector('.cell[data-col="done"] .card[data-issue="i_landing"]'),
    ).not.toBeNull();
    expect(acme.querySelector('.more-done')).toHaveTextContent('Only those done in the last 24 hours');
    expect(container.querySelectorAll('.more-done')).toHaveLength(1);
  });

  it('material3: the same lanes and the same card content, drawn with Material parts', () => {
    const { container } = board('material3');
    expect(container.querySelectorAll('.lheads .lh')).toHaveLength(5);
    expect(container.querySelectorAll('.lane')).toHaveLength(5);
    expect(container.querySelector('.lane .lhd .car .sym')).toHaveTextContent('expand_more');
    expect(container.querySelector('.lane .card md-ripple')).not.toBeNull();
    // design B's card content (2026-12-20): the requirement is an M3 assist chip, the meta row has the category icon + ID
    expect(
      container.querySelector('.lane[data-lane="p_ACME-1949"] .card md-assist-chip.reqchip'),
    ).toHaveTextContent('ACME-1949');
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
    expect(lanes[0]!.querySelector('.lhd .n')).toHaveTextContent('2 subtasks');
    // a lane whose tasks are all done starts folded (2026-12-20): header only
    const hubDone = b.issues
      .filter((i) => i.parent_id === 'i_hub12')
      .every((i) => i.column === 'done');
    expect(lanes[0]!.querySelectorAll('.card')).toHaveLength(hubDone ? 0 : 2);
    expect(lanes[1]!.querySelector('.lhd .ln')).toHaveTextContent('No subtasks');
    expect(container.querySelector('.card[data-issue="i_hub12"]')).toBeNull(); // the parent is the lane header
  });
});
