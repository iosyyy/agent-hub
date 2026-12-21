import { fireEvent, screen, within } from '@testing-library/react';

import { renderUi, stubApi } from '../features/workspace-tabs/test-utils';
import { InboxView } from './PagesViews';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/inbox',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

describe('未归类 · AI', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('shows the AI pass, its new / archive suggestions, and confirms the ones that need no dialog in one click', async () => {
    const api = stubApi({
      'POST /api/v2/inbox/classify': { ok: true, started: true, message: 'AI 开始分类 2 个任务' },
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
        evidence: 'AI：同一分支',
        source: 'ai',
        action: 'project',
      },
      {
        issue_id: c!.id,
        project_id: '',
        evidence: 'AI：一次性测试',
        source: 'ai',
        action: 'archive',
      },
      {
        issue_id: d!.id,
        project_id: '',
        evidence: 'AI：独立的新事',
        source: 'ai',
        action: 'new',
        new_title: '桌面整理',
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
      await screen.findByText(/上次 AI 分类 .* · 看了 9 个 · 给出 3 条建议 · 花费 \$0\.16/),
    ).toBeInTheDocument();
    expect(screen.getByText('一次性测试', { exact: false })).toBeInTheDocument();
    const row = screen.getByText('桌面整理').closest('.sug') as HTMLElement;
    expect(within(row).getByText(/建议新建需求/)).toBeInTheDocument();
    expect(row).not.toHaveTextContent('一起放进去'); // only one task suggests this name
    fireEvent.click(screen.getByRole('button', { name: '确认全部 AI 建议（2）' }));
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
    fireEvent.click(screen.getByRole('button', { name: '让 AI 分类' }));
    await vi.waitFor(() =>
      expect(api.calls.some((x) => x.method === 'POST' && x.url.includes('/inbox/classify'))).toBe(
        true,
      ),
    );
  });
});
