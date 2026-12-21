import { fireEvent, screen, within } from '@testing-library/react';

import { renderUi, stubApi } from '../features/workspace-tabs/test-utils';
import { InboxView } from './PagesViews';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/inbox',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

describe('Unsorted · AI', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('shows the AI pass, its new / archive suggestions, and confirms the ones that need no dialog in one click', async () => {
    const api = stubApi({
      'POST /api/v2/inbox/classify': { ok: true, started: true, message: 'AI started sorting 2 tasks' },
      'POST /api/v2/inbox/accept': { ok: true },
    });
    const b = api.board;
    for (const i of b.issues.filter((x) => !x.archived).slice(0, 3)) i.project_id = null;
    const inbox = b.issues.filter((i) => !i.project_id && !i.archived);
    expect(inbox.length).toBeGreaterThanOrEqual(3);
    const [a, c, d] = inbox;
    const pid = b.projects[0]!.id;
    b.inbox_suggestions = [
      {
        issue_id: a!.id,
        project_id: pid,
        evidence: 'AI: same branch',
        source: 'ai',
        action: 'project',
      },
      {
        issue_id: c!.id,
        project_id: '',
        evidence: 'AI: One-off test',
        source: 'ai',
        action: 'archive',
      },
      {
        issue_id: d!.id,
        project_id: '',
        evidence: 'AI: a separate new thing',
        source: 'ai',
        action: 'new',
        new_title: 'Desktop cleanup',
      },
    ];
    b.inbox_ai = {
      state: 'done',
      at: b.now - 120,
      finished_at: b.now - 60,
      cost: 0.16,
      count: 9,
      suggested: 3,
    };
    renderUi(<InboxView />);
    expect(
      await screen.findByText(/Last AI sorting .* · looked at 9 · 3 suggestions · cost \$0\.16/),
    ).toBeInTheDocument();
    expect(screen.getByText('One-off test', { exact: false })).toBeInTheDocument();
    const row = screen.getByText('Desktop cleanup').closest('.sug') as HTMLElement;
    expect(within(row).getByText(/Suggested new requirement/)).toBeInTheDocument();
    expect(row).not.toHaveTextContent('Put them in together'); // only one task suggests this name
    fireEvent.click(screen.getByRole('button', { name: 'Accept all AI suggestions (2)' }));
    await vi.waitFor(() => {
      const writes = api.calls
        .filter((x) => x.method !== 'GET')
        .map((x) => `${x.method} ${x.url.split('?')[0]}`);
      expect(writes).toEqual(
        expect.arrayContaining([
          'POST /api/v2/inbox/accept',
          `PATCH /api/v2/issues/${encodeURIComponent(c!.id)}`,
        ]),
      );
    });
    fireEvent.click(screen.getByRole('button', { name: 'Let the AI sort' }));
    await vi.waitFor(() =>
      expect(api.calls.some((x) => x.method === 'POST' && x.url.includes('/inbox/classify'))).toBe(
        true,
      ),
    );
  });
});
