import type { TimelineEvent, TimelinePage } from '@shared/types';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';

import { ShellContext } from '@/components/shell-context';
import { renderUi, stubApi } from '@/features/workspace-tabs/test-utils';
import { fixtureBoard } from '@/lib/api';
import { taskId } from '@/lib/board';
import { useUrlState } from '@/lib/url-state';

import { BoardTimeline } from './Timeline';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

const shell = {
  openNew: vi.fn(),
  openProject: vi.fn(),
  openPalette: vi.fn(),
  openHelp: vi.fn(),
  openDispatch: vi.fn(),
  openHandover: vi.fn(),
  openDoc: vi.fn(),
  pick: vi.fn(),
  fixture: false,
};
const board = fixtureBoard();
const [one, two] = [board.issues[0]!, board.issues[1]!];
const ev = (id: number, kind: string, issue_id = one.id): TimelineEvent => ({
  id,
  ts: board.now - id * 120,
  kind,
  issue_id,
  text: `${kind} · x`,
});
const url = (kinds: string, before = '') =>
  `GET /api/v2/events?${kinds ? `kinds=${encodeURIComponent(kinds)}&` : ''}${before ? `before=${encodeURIComponent(before)}&` : ''}limit=100`;
const IMPORTANT = 'merged,ci_red,needs_attention,review,done';
const page = (events: TimelineEvent[], next: string | null = null): TimelinePage => ({ events, next });

function view(skin: 'board-v2' | 'material3' = 'material3', fixture = false, list = board.issues) {
  return renderUi(
    <ShellContext.Provider value={shell}>
      <BoardTimeline board={board} list={list} fixture={fixture} />
    </ShellContext.Provider>,
    skin,
  );
}
const kinds = (el: ParentNode) => [...el.querySelectorAll('.tmrow')].map((r) => r.getAttribute('data-kind'));

describe('BoardTimeline', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState(null, '', '/timeline');
    useUrlState.getState().syncFromUrl();
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each(['material3', 'board-v2'] as const)('asks for the important events, All for every one; the choice is in the URL · %s', async (skin) => {
    stubApi({
      [url(IMPORTANT)]: page([ev(1, 'merged'), ev(2, 'needs_attention', two.id)]),
      [url('')]: page([ev(1, 'merged'), ev(2, 'turn_done'), ev(3, 'turn_done')]),
    });
    const { container } = view(skin);
    expect(await screen.findByRole('link', { name: new RegExp(taskId(one)) })).toBeInTheDocument();
    expect(kinds(container)).toEqual(['merged', 'needs_attention']);
    expect(screen.getByRole('button', { name: 'Important' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    await waitFor(() => expect(kinds(container)).toEqual(['merged', 'turn_done']));
    expect(container.querySelector('[data-kind="turn_done"] .tmn')).toHaveTextContent('× 2');
    expect(window.location.search).toBe('?events=all');
    expect(container.querySelector('[data-kind="merged"]')).toHaveClass('big');
    expect(container.querySelector('[data-kind="turn_done"]')).not.toHaveClass('big');
  });

  it('By task puts a task’s events under one heading, five rows then "N more"', async () => {
    useUrlState.getState().setEvents('task');
    const many = Array.from({ length: 8 }, (_, n) => ({ ...ev(n + 2, 'progress'), progress: String(90 - n) }));
    stubApi({ [url('')]: page([ev(1, 'done', two.id), ...many]) });
    view();
    const group = await screen.findByRole('region', { name: new RegExp(`^${taskId(one)}`) });
    expect(kinds(group)).toHaveLength(5);
    expect(within(group).getAllByText(new RegExp(taskId(one)))).toHaveLength(1); // the heading only
    fireEvent.click(within(group).getByRole('button', { name: '3 more' }));
    expect(kinds(group)).toHaveLength(8);
  });

  it('fills a page a filter left nearly empty, then waits for Show earlier', async () => {
    const p = (n: number) => page([ev(n, 'done'), ev(100 + n, 'done', 'i_not_shown')], `${n}:1`);
    const api = stubApi({
      [url(IMPORTANT)]: p(1),
      ...Object.fromEntries([1, 2, 3, 4, 5].map((n) => [url(IMPORTANT, `${n}:1`), n === 5 ? page([ev(6, 'merged')]) : p(n + 1)])),
    });
    const { container } = view();
    const older = await screen.findByRole('button', { name: 'Show earlier' });
    await waitFor(() => expect(older).toBeEnabled());
    const asked = () => new Set(api.calls.filter((c) => c.url.includes('/events')).map((c) => c.url)).size;
    await waitFor(() => expect(asked()).toBe(5));
    fireEvent.click(older);
    await waitFor(() => expect(container.querySelector('[data-kind="merged"]')).not.toBeNull());
    expect(screen.queryByRole('button', { name: 'Show earlier' })).toBeNull();
  });

  it('a click opens the task in the panel', async () => {
    stubApi({ [url(IMPORTANT)]: page([ev(1, 'done')]) });
    view();
    fireEvent.click(await screen.findByRole('link', { name: new RegExp(taskId(one)) }));
    expect(useUrlState.getState().issue).toBe(one.id);
  });

  it('without the events route it shows the board’s own newest events', async () => {
    const own = board.events;
    board.events = [
      { id: 9, ts: board.now - 60, kind: 'ci_red', ref: `issue:${one.id}`, text: 'CI failed · shop#12', major: false, seen: false },
      { id: 8, ts: board.now - 90, kind: 'turn_done', ref: `issue:${one.id}`, text: 'Turn finished · x', major: false, seen: false },
    ];
    stubApi({});
    const { container } = view();
    expect(await screen.findByText(/shop #12/)).toBeInTheDocument();
    expect(kinds(container)).toEqual(['ci_red']);
    board.events = own;
  });

  it('says so when there is nothing', async () => {
    stubApi({ [url(IMPORTANT)]: page([]) });
    view();
    expect(await screen.findByText('No events yet')).toBeInTheDocument();
  });
});
