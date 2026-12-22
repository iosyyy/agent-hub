import type { BoardEvent } from '@shared/types';
import { fireEvent, render, screen, within } from '@testing-library/react';

import { fixtureBoard } from '@/lib/api';
import { taskId } from '@/lib/board';

import { Bell } from './Bell';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

function sample() {
  const board = fixtureBoard();
  const live = board.issues.filter((i) => !i.archived);
  const waits = live.find((i) => i.column === 'attention' && !i.ci_red)!;
  const calm = live.find((i) => i.column === 'done' && !i.ci_red)!;
  Object.assign(calm, { space: 'HUB', seq: 9 }); // its ID on the board: HUB-9
  const ev = (id: number, kind: string, iid: string, text: string): BoardEvent => ({
    id,
    ts: board.now - id * 60,
    kind,
    ref: `issue:${iid}`,
    text,
    major: false,
    seen: false,
  });
  board.events = [
    ev(1, 'needs_attention', waits.id, 'Waiting for your approval · Bash git push'),
    ev(2, 'needs_attention', waits.id, 'Waiting for your approval · Bash git push'),
    ev(3, 'run_failed', waits.id, `Failed · ${waits.title}: tests`),
    ev(4, 'turn_done', calm.id, `Finished · ${calm.title}`),
    ev(5, 'run_done', calm.id, `Finished · ${calm.title}`),
    ev(6, 'needs_attention', calm.id, `Needs you · ${calm.title}`),
    ev(7, 'pr_ready', waits.id, 'Ready to merge · h5#3140'),
  ];
  return { board, waits, calm };
}

describe('Bell', () => {
  beforeEach(() => push.mockClear());

  it('groups by task as "KEY · title", keeps conversation titles out of the rows, and lists the rest under Other', () => {
    const { board, waits, calm } = sample();
    render(
      <Bell
        board={board}
        open
        isUnread={(e) => !e.seen}
        onRead={vi.fn()}
        onClose={() => undefined}
      />,
    );
    const groups = screen.getAllByRole('region');
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual([
      `${taskId(waits)} · ${waits.title}`,
      `${taskId(calm)} · ${calm.title}`,
      'Other',
    ]);
    const first = within(groups[0]!);
    const rows = groups[0]!.querySelectorAll('.ev');
    expect(
      [...rows].map((r) => [
        r.className,
        r.firstElementChild!.nextElementSibling!.firstChild!.textContent,
      ]),
    ).toEqual([
      ['ev unread', 'Waiting for your approval · Bash git push'],
      ['ev unread', 'Failed · tests'],
    ]);
    expect(rows[0]).toHaveTextContent('1 earlier'); // said twice: one row
    expect(first.getByLabelText('2 unread')).toHaveTextContent('2');
    // the second task: its finished run counts; the "needs you" it already got an answer to does not
    const second = groups[1]!.querySelectorAll('.ev');
    expect([...second].map((r) => r.className)).toEqual(['ev unread', 'ev']);
    expect(second[1]).toHaveTextContent(/^Needs you/);
    expect(second[1]).not.toHaveTextContent(calm.title);
    // Other: a turn ending and a PR, named by their task, never unread
    const other = groups[2]!.querySelectorAll('.ev');
    expect(other).toHaveLength(2);
    expect(other[0]).toHaveTextContent(`Finished${taskId(calm)} · ${calm.title}`);
    expect(groups[2]!.querySelector('.unread')).toBeNull();
    expect(screen.getByText('Notifications and sound:', { exact: false })).toBeInTheDocument();
  });

  it('opening a row marks it (and what it folded) read; opening a task marks all of its rows; Mark all marks everything', () => {
    const { board, waits } = sample();
    const onRead = vi.fn();
    const onClose = vi.fn();
    render(<Bell board={board} open isUnread={(e) => !e.seen} onRead={onRead} onClose={onClose} />);
    const group = screen.getAllByRole('region')[0]!;
    fireEvent.click(group.querySelectorAll('.ev')[0]!);
    expect(onRead).toHaveBeenLastCalledWith([1, 2]);
    expect(push).toHaveBeenLastCalledWith(`/?issue=${encodeURIComponent(waits.id)}`);
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(within(group).getByTitle('Open task and mark as read'));
    expect(onRead).toHaveBeenLastCalledWith([1, 2, 3]);
    fireEvent.click(screen.getByRole('button', { name: 'Mark all as read' }));
    expect(onRead).toHaveBeenLastCalledWith([1, 2, 3, 4, 5, 6, 7]);
  });

  it('with everything read nothing is tinted and Mark all is off', () => {
    const { board } = sample();
    const { container } = render(
      <Bell board={board} open isUnread={() => false} onRead={vi.fn()} onClose={() => undefined} />,
    );
    expect(container.querySelector('.unread')).toBeNull();
    expect(container.querySelector('.evn')).toBeNull();
    expect(screen.getByRole('button', { name: 'Mark all as read' })).toBeDisabled();
  });

  it('says so when there is nothing', () => {
    const board = fixtureBoard();
    board.events = [];
    render(
      <Bell board={board} open isUnread={() => true} onRead={vi.fn()} onClose={() => undefined} />,
    );
    expect(screen.getByText('No notifications')).toBeInTheDocument();
  });
});
