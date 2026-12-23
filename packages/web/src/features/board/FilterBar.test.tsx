import { act, fireEvent, render, screen } from '@testing-library/react';

import { type Shell, ShellContext } from '@/components/shell-context';
import { fixtureBoard } from '@/lib/api';
import { useUrlState } from '@/lib/url-state';
import { Wrap } from '@/test-utils';

import { ActiveFilters, FILTER_FOCUS, FilterBar } from './FilterBar';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

const b = {
  ...fixtureBoard(),
  agents: [...fixtureBoard().agents, { profile: 'gemini', label: 'Gemini', running: 1, cap: 0 }],
};
const tag = (b.tags ?? [])[0]!;
const pick = vi.fn();
const shell: Shell = {
  openNew: vi.fn(),
  openProject: vi.fn(),
  openPalette: vi.fn(),
  openHelp: vi.fn(),
  openDispatch: vi.fn(),
  openHandover: vi.fn(),
  openDoc: vi.fn(),
  pick,
  fixture: false,
};

function bar(skin: 'board-v2' | 'material3' = 'board-v2') {
  return render(
    <Wrap skin={skin}>
      <ShellContext.Provider value={shell}>
        <FilterBar issues={b.issues} board={b} grouping />
        <ActiveFilters board={b} />
      </ShellContext.Provider>
    </Wrap>,
  );
}
const open = (search: string) => {
  window.history.replaceState(null, '', `/${search}`);
  act(() => useUrlState.getState().syncFromUrl());
};
const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);

describe('filter row (board R1)', () => {
  beforeEach(() => {
    pick.mockClear();
    open('');
  });

  for (const skin of ['board-v2', 'material3'] as const) {
    it(`${skin}: the Filter menu holds the text filter first, then Repo, Priority and Tag`, () => {
      bar(skin);
      const btn = q('#filterbtn')!;
      expect(btn).toHaveTextContent(/^Filter$/);
      expect(btn).toHaveAttribute('aria-expanded', 'false');
      expect(q('.fpop')).toBeNull();
      fireEvent.click(btn);
      expect(btn).toHaveAttribute('aria-expanded', 'true');
      const pop = screen.getByRole('dialog', { name: 'Filter' });
      expect(pop.querySelector('.frows > :first-child [data-keep="filter"]')).not.toBeNull();
      expect([...pop.querySelectorAll('.frow')].map((r) => r.id)).toEqual([
        'facet-repo',
        'facet-prio',
        'facet-tag',
      ]);
      expect([...pop.querySelectorAll('.frow .fl')].map((r) => r.textContent)).toEqual([
        'Repo',
        'Priority',
        'Tag',
      ]);
      // a row opens its picker next to itself; the pick shows in the row and in the count
      fireEvent.click(q('#facet-prio')!);
      expect(pick.mock.lastCall![0].title).toBe('Filter by priority');
      expect(pick.mock.lastCall![0].anchor).toBe(q('#facet-prio'));
      act(() => pick.mock.lastCall![0].onPick('high'));
      expect(useUrlState.getState().prio).toBe('high');
      expect(q('#facet-prio .fv')).toHaveTextContent('High');
      expect(q('#filterbtn .fcount')).toHaveTextContent('1');
      expect(q('.fpop')).not.toBeNull(); // the menu stays for the next choice
      // a row with a value clears it on the next click, as the old chips did
      fireEvent.click(q('#facet-prio')!);
      expect(useUrlState.getState().prio).toBe('');
      expect(q('#filterbtn .fcount')).toBeNull();
    });
  }

  it('the count on Filter is the filters set (agent, repo, priority, tag, text), not the View choices', () => {
    open(`?agent=gemini&prio=high&tag=${tag.id}&q=cart&active=1&archived=1`);
    bar();
    expect(q('#filterbtn .fcount')).toHaveTextContent('4');
    expect(q('#viewbtn .fcount')).toBeNull();
  });

  it('a press outside or Esc closes the menu; a press in a picker it opened does not', () => {
    bar();
    fireEvent.click(q('#filterbtn')!);
    const picker = document.createElement('div');
    picker.className = 'pal pop';
    document.body.appendChild(picker);
    fireEvent.pointerDown(picker);
    expect(q('.fpop')).not.toBeNull();
    // Esc belongs to the picker while it is open
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(q('.fpop')).not.toBeNull();
    picker.remove();
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    act(() => void document.dispatchEvent(esc));
    expect(q('.fpop')).toBeNull();
    expect(esc.defaultPrevented).toBe(true); // the shell's Esc (close the task panel) does not run as well
    fireEvent.click(q('#filterbtn')!);
    fireEvent.pointerDown(document.body);
    expect(q('.fpop')).toBeNull();
  });

  it('the View menu holds Only in progress and Show archived; Needs me is not in the row', () => {
    bar();
    expect(screen.queryByRole('button', { name: 'Only in progress' })).toBeNull();
    fireEvent.click(q('#viewbtn')!);
    const pop = screen.getByRole('dialog', { name: 'View' });
    expect([...pop.querySelectorAll('.frow')].map((r) => r.textContent)).toEqual([
      '✓Only in progress',
      '✓Show archived',
    ]);
    const active = screen.getByRole('button', { name: 'Only in progress' });
    expect(active).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(active);
    expect(useUrlState.getState().active).toBe(true);
    expect(active).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Show archived' }));
    expect(useUrlState.getState().archived).toBe(true);
    expect(document.body.textContent).not.toMatch(/Needs me/);
    // opening Filter closes View: one menu at a time
    fireEvent.click(q('#filterbtn')!);
    expect(screen.queryByRole('dialog', { name: 'View' })).toBeNull();
  });

  it('"/" opens the Filter menu and puts the cursor in the text filter', async () => {
    bar();
    act(() => void window.dispatchEvent(new Event(FILTER_FOCUS)));
    const field = q('.fpop [data-keep="filter"]')!;
    expect(field).not.toBeNull();
    await act(() => new Promise((r) => requestAnimationFrame(() => r(null))));
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: 'cart' } });
    expect(useUrlState.getState().q).toBe('cart');
  });
});

describe('active filters row (board R1)', () => {
  beforeEach(() => open(''));

  it('is not drawn until a filter is set', () => {
    bar();
    expect(q('.fchips')).toBeNull();
  });

  it('one removable chip per filter, then Clear', () => {
    open(`?agent=gemini&repo=h5&prio=high&tag=${tag.id}&q=cart&active=1&archived=1&mine=1&space=HUB&lanes=none`);
    bar();
    const row = screen.getByRole('group', { name: 'Active filters' });
    expect([...row.querySelectorAll('.fchip .fcl')].map((c) => c.textContent)).toEqual([
      'Gemini',
      'Repo: h5',
      'Priority: High',
      `Tag: ${tag.name}`,
      'Contains: cart',
      'Only in progress',
      'Show archived',
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Priority: High' }));
    expect(useUrlState.getState().prio).toBe('');
    expect(useUrlState.getState().agent).toBe('gemini');
    expect(row.querySelectorAll('.fchip')).toHaveLength(6);
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    const s = useUrlState.getState();
    expect([s.agent, s.repo, s.prio, s.tag, s.q, s.active, s.archived]).toEqual([
      '',
      '',
      '',
      '',
      '',
      false,
      false,
    ]);
    // the Needs me page, the project and the grouping are not filters of this row
    expect([s.mine, s.space, s.lanes]).toEqual([true, 'HUB', 'none']);
    expect(q('.fchips')).toBeNull();
  });
});

describe('filter row on a phone (board R1)', () => {
  const real = window.matchMedia;
  beforeEach(() => {
    open('');
    window.matchMedia = ((query: string) => ({
      matches: query.includes('max-width: 760px'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
  });
  afterEach(() => {
    window.matchMedia = real;
  });

  for (const skin of ['board-v2', 'material3'] as const) {
    it(`${skin}: one Filter button; the same controls open in a sheet`, () => {
      open('?agent=gemini&active=1');
      bar(skin);
      expect(q('.fctl')).toBeNull();
      const btn = q('#filtersheet')!;
      expect(btn).toHaveTextContent('Filter2'); // every choice counts here: the row has no other place for them
      expect(q('.fsheet')).toBeNull();
      fireEvent.click(btn);
      const sheet = screen.getByRole('dialog', { name: 'Filter' });
      expect(sheet).toHaveAttribute('aria-modal', 'true');
      expect(sheet.querySelector('[data-keep="filter"]')).not.toBeNull();
      expect(sheet.querySelectorAll('#facet-repo, #facet-prio, #facet-tag')).toHaveLength(3);
      expect(sheet.querySelectorAll('.agents .agav')).toHaveLength(4);
      expect(sheet.querySelector('.agav.on')).toHaveAttribute('data-agent', 'gemini');
      expect(sheet.querySelector('#facet-group')).toHaveTextContent('Group: Requirement');
      expect(screen.getByRole('button', { name: 'Only in progress' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      fireEvent.click(screen.getByRole('button', { name: 'Show archived' }));
      expect(useUrlState.getState().archived).toBe(true);
      expect(btn).toHaveTextContent('Filter3');
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(q('.fsheet')).toBeNull();
    });
  }
});
