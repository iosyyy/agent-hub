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
  it('render Untitled (muted) until named', () => {
    const { container } = render(<IssueTitle title="" />);
    expect(container.querySelector('.untitled')).toHaveTextContent('Untitled');
    expect(render(<IssueTitle title="Has a title" />).container.querySelector('.untitled')).toBeNull();
    expect(titleText('  ')).toBe('Untitled');
    expect(titleText('x')).toBe('x');
  });

  it('New task creates a task with an empty title and an empty budget', async () => {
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
    expect(screen.getByPlaceholderText(/leave empty and the agent that takes it names it/)).toHaveValue('');
    fireEvent.click(screen.getByRole('radio', { name: /Dispatch to a free profile/ }));
    expect(screen.getAllByText('Budget cap (dollars; empty = no cap)').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByText('Create and dispatch'));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/v2/issues')).toBe(true));
    const body = calls.find((c) => c.url === '/api/v2/issues')!.body as Record<string, unknown>;
    expect(body.title).toBe('');
    expect(body.then).toBe('dispatch');
    expect(body).not.toHaveProperty('budget_usd');
    vi.unstubAllGlobals();
    document.head.innerHTML = '';
  });
});
