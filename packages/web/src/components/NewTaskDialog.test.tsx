import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { fixtureBoard } from '@/lib/api';
import { Wrap } from '@/test-utils';
import { IssueTitle, titleText } from '@/views/bits';

import { NewTaskDialog } from './NewTaskDialog';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

describe('untitled tasks', () => {
  it('render 未命名 (muted) until named', () => {
    const { container } = render(<IssueTitle title="" />);
    expect(container.querySelector('.untitled')).toHaveTextContent('未命名');
    expect(render(<IssueTitle title="有标题" />).container.querySelector('.untitled')).toBeNull();
    expect(titleText('  ')).toBe('未命名');
    expect(titleText('x')).toBe('x');
  });

  it('新建任务 creates a task with an empty title and an empty budget', async () => {
    document.head.innerHTML = '<meta name="agent-hub-token" content="tok">';
    const calls: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
        return new Response(
          JSON.stringify({ ok: true, issue_id: 'i_new', run: { state: 'running' } }),
          { status: 200 },
        );
      }),
    );
    const board = fixtureBoard();
    board.capabilities = { ...board.capabilities!, dispatch: true, default_budget_usd: null };
    render(
      <Wrap>
        <NewTaskDialog open onClose={() => undefined} board={board} fixture={false} prefill={{}} />
      </Wrap>,
    );
    expect(screen.getByPlaceholderText(/不填就由接手的 agent 起名/)).toHaveValue('');
    fireEvent.click(screen.getByRole('radio', { name: /派给有空的档位/ }));
    expect(screen.getAllByText('预算上限（美元，留空 = 不限）').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByText('创建并派发'));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/v2/issues')).toBe(true));
    const body = calls.find((c) => c.url === '/api/v2/issues')!.body as Record<string, unknown>;
    expect(body.title).toBe('');
    expect(body.then).toBe('dispatch');
    expect(body).not.toHaveProperty('budget_usd');
    vi.unstubAllGlobals();
    document.head.innerHTML = '';
  });
});
