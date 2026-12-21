import { fireEvent, render, screen } from '@testing-library/react';

import { fixtureBoard } from '@/lib/api';

import { Bell } from './Bell';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

describe('Bell', () => {
  it('folds back-to-back turns of one task into one row and marks them all read', () => {
    const board = fixtureBoard();
    const iid = board.issues[0]!.id;
    const ev = (id: number, kind: string, text: string) => ({
      id,
      ts: board.now - id * 60,
      kind,
      ref: `issue:${iid}`,
      text,
      major: false,
      seen: false,
    });
    board.events = [
      ev(1, 'needs_attention', '等你处理 · A'),
      ev(2, 'run_done', '跑完了 · A'),
      ev(3, 'needs_attention', '等你处理 · A'),
      ev(4, 'major', '突破 · A'),
    ];
    const onRead = vi.fn();
    render(
      <Bell board={board} open isUnread={() => true} onRead={onRead} onClose={() => undefined} />,
    );
    const rows = screen.getAllByRole('button').filter((b) => b.classList.contains('ev'));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('之前还有 2 条');
    fireEvent.click(rows[0]!);
    expect(onRead).toHaveBeenCalledWith([1, 2, 3]);
  });
});
