import { fireEvent, screen, within } from '@testing-library/react';

import { type Shell, ShellContext } from '@/components/shell-context';
import { renderUi, stubApi } from '@/features/workspace-tabs/test-utils';
import { useUrlState } from '@/lib/url-state';

import { IssuePageView } from './IssuePage';
import { IssuePanel } from './IssuePanel';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn() }),
  usePathname: () => '/issue',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

/** The fixture's HUB-12 as the draft's sample: in space HUB, reported by a hook, with a merged PR and a progress claim. */
function sample() {
  const api = stubApi({});
  const b = api.board;
  b.spaces = [
    { key: 'HUB', name: 'Agent Hub', color: '#6cc3e0', issue_count: 3, waiting: 0, running: 1 },
  ];
  const i = b.issues.find((x) => x.id === 'i_hub12')!;
  Object.assign(i, {
    space: 'HUB',
    seq: 1,
    body: '把本机所有对话按需求归到一个 Jira 式看板。',
    state_source: 'hook',
    category: 'frontend',
    category_source: 'agent',
    priority: 'high',
    priority_source: 'user',
    estimate: 3,
    created_at: b.now - 3 * 86400,
    claims: [
      {
        session: 's',
        agent: 'claude',
        issue_id: i.id,
        issue_key: 'HUB-1',
        requirement_id: null,
        requirement: '',
        theme: null,
        text: '',
        state: 'running',
        claimed_at: b.now - 60,
        updated_at: b.now - 30,
        forced: false,
        progress: '90',
      },
    ],
  });
  // the hub run handles it (one live workspace), with a merged PR
  for (const w of i.workspaces) w.live = w.id === 'w_r_hub12a';
  const run = i.workspaces.find((w) => w.id === 'w_r_hub12a')!;
  run.prs = [
    {
      ...b.issues.flatMap((x) => x.workspaces).flatMap((w) => w.prs)[0]!,
      number: 12,
      state: 'MERGED',
      url: 'https://example.com/pull/12',
    },
  ];
  return { api, b, i };
}

function shell(over: Partial<Shell> = {}): Shell {
  return {
    openNew: vi.fn(),
    openProject: vi.fn(),
    openPalette: vi.fn(),
    openHelp: vi.fn(),
    openDispatch: vi.fn(),
    openDoc: vi.fn(),
    pick: vi.fn(),
    fixture: false,
    ...over,
  };
}

describe('task page (design/issue-page.html)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    useUrlState.setState({ id: '', issue: '', skin: '', fixture: false });
    push.mockReset();
  });

  it.each(['board-v2', 'material3'] as const)(
    "renders the draft's parts with the panel's fields (%s)",
    async (skin) => {
      sample();
      useUrlState.setState({ id: 'HUB-1' }); // a task ID works as well as the issue id
      renderUi(<IssuePageView />, skin);
      expect(screen.getByText('加载中…')).toBeInTheDocument();
      const page = await screen.findByTestId('issuepage');
      // crumb: 项目 / 需求 / 编号, then 回到看板面板 (the board with this task's panel) · ⋯
      const crumb = within(page).getByRole('navigation', { name: '位置' });
      expect(crumb).toHaveTextContent('Agent Hub / Agent Hub 本地工作台 / HUB-1');
      expect(within(crumb).getByRole('link', { name: 'HUB-1' })).toHaveAttribute(
        'href',
        '/issue?id=i_hub12',
      );
      expect(within(crumb).getByRole('link', { name: 'Agent Hub 本地工作台' })).toHaveAttribute(
        'href',
        '/project?id=p_agent-hub',
      );
      expect(within(page).getByRole('link', { name: '⤡ 回到看板面板' })).toHaveAttribute(
        'href',
        '/?issue=i_hub12',
      );
      expect(page.querySelector('.iptitle h1')).toHaveTextContent(
        'Agent Hub：P0 底座拆模块 + 安全底线',
      );
      expect([...page.querySelectorAll('.ipacts button')].map((x) => x.textContent)).toEqual([
        '＋ 子任务',
        '🔗 关联任务',
        '▶ 派一个 agent',
      ]);
      expect(within(page).getByRole('region', { name: '描述' })).toHaveTextContent(
        '把本机所有对话按需求归到一个 Jira 式看板。',
      );
      // 子任务: count, bar, one row per child with type, ID (to its own page), title, status, agent
      const subs = within(page).getByRole('region', { name: '子任务' });
      const rows = [...subs.querySelectorAll('.iprow')];
      expect(rows.length).toBe(2);
      expect(subs.querySelector('.ipcount')).toHaveTextContent(/^\d\/2 完成$/);
      expect(rows.map((r) => r.querySelector('.ipkey')!.getAttribute('href'))).toEqual(
        rows.map((r) => `/issue?id=${r.getAttribute('data-issue-row')}`),
      );
      expect(rows.every((r) => r.querySelector('.catchip') && r.querySelector('.stchip'))).toBe(
        true,
      );
      // tabs: 对话 first selected (the handling run has a conversation); 进程 applies to a hub run
      const tabs = within(page).getByRole('tablist', { name: '任务' });
      expect(
        within(tabs)
          .getAllByRole('tab')
          .map((t) => t.textContent),
      ).toEqual(['活动', '对话', '改动', 'Git', '进程']);
      expect(within(tabs).getByRole('tab', { name: '对话' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      expect(within(tabs).getByRole('tab', { name: '进程' })).toBeEnabled();
      fireEvent.click(within(tabs).getByRole('tab', { name: '活动' }));
      expect(
        within(page).getByRole('tabpanel', { name: '活动' }).querySelector('.h1it'),
      ).not.toBeNull();
      // right column: status chip + where the state came from, the 详情 rows, the footer
      const side = within(page).getByRole('complementary', { name: '任务详情' });
      expect(side.querySelector('.ipstat')).toHaveTextContent('进行中 ▾');
      expect(side.querySelector('.ipsrc')).toHaveTextContent('hook 上报');
      const row = (label: string) =>
        [...side.querySelectorAll('.ipf')].find((r) => r.firstElementChild?.textContent === label)!;
      expect(row('负责 agent')).toHaveTextContent('Opus 5.5 · Agent Hub 派发');
      expect(row('负责 agent').querySelector('.agent-logo')).toHaveAttribute(
        'data-vendor',
        'claude',
      );
      expect(row('类型').querySelector('.catchip')).toHaveTextContent('前端');
      expect(row('类型')).toHaveTextContent('由 agent 选');
      expect(row('优先级').querySelector('.prio')).toHaveTextContent('高');
      expect(row('优先级')).not.toHaveTextContent('由 agent 选');
      expect(row('进度')).toHaveTextContent('90%');
      expect(row('进度').querySelector('[role="progressbar"]')).toHaveAttribute(
        'aria-valuenow',
        '90',
      );
      expect(row('估算')).toHaveTextContent('3 点');
      expect(row('需求')).toHaveTextContent('Agent Hub 本地工作台');
      expect(row('父任务')).toHaveTextContent('无');
      expect(row('PR')).toHaveTextContent('#12 已合并');
      expect(side.querySelector('.ipfoot')).toHaveTextContent(
        /^创建于 \d\d-\d\d · 更新于 .+ · 由 hook 自动建$/,
      );
    },
  );

  it("the panel's editors work here: status, type, ⋯ and 负责 agent open their pickers", async () => {
    sample();
    const sh = shell();
    useUrlState.setState({ id: 'i_hub12' });
    renderUi(
      <ShellContext.Provider value={sh}>
        <IssuePageView />
      </ShellContext.Provider>,
    );
    const page = await screen.findByTestId('issuepage');
    const pick = sh.pick as ReturnType<typeof vi.fn>;
    fireEvent.click(page.querySelector('.ipstat')!);
    expect(pick.mock.lastCall![0].title).toBe('放到哪一列');
    fireEvent.click(within(page).getByRole('button', { name: '更多操作' }));
    expect(pick.mock.lastCall![0].groups[0].items.map((x: { label: string }) => x.label)).toEqual([
      '在 Claude 里打开',
      '停止 2 个执行',
      '关联文档或设计稿…',
      '归档',
    ]);
    pick.mock.lastCall![0].onPick('doc');
    expect(sh.openDoc).toHaveBeenCalledWith({ issue_id: 'i_hub12' });
    // three agents work on it: 负责 agent picks which one the tabs follow
    fireEvent.click(page.querySelector('.ipagent')!);
    const req = pick.mock.lastCall![0];
    expect(req.title).toBe('看哪个 agent 的对话和改动');
    expect(req.groups[0].items).toHaveLength(3);
    req.onPick('w_hub12');
    expect(await within(page).findByText('Opus 5.5 · Desktop 对话')).toBeInTheDocument();
    expect(within(page).getByRole('tab', { name: '进程' })).toBeDisabled(); // a Desktop session has no processes
    fireEvent.click(within(page).getByRole('button', { name: '＋ 子任务' }));
    expect(sh.openNew).toHaveBeenCalledWith({ parent_id: 'i_hub12', project_id: 'p_agent-hub' });
  });

  it('a task that is not on the board says so', async () => {
    stubApi({});
    useUrlState.setState({ id: 'NOPE-9' });
    renderUi(<IssuePageView />);
    expect(await screen.findByText('找不到这个任务')).toBeInTheDocument();
    expect(screen.getByText(/「NOPE-9」可能已经被合并、归档或改了编号/)).toBeInTheDocument();
  });

  it.each(['board-v2', 'material3'] as const)(
    'the side panel opens the page from 在新页面打开 next to ✕ (%s)',
    (skin) => {
      const { b, i } = sample();
      useUrlState.setState({ skin: 'board-v2' });
      const r = renderUi(<IssuePanel board={b} issue={i} onClose={() => {}} />, skin);
      const btn =
        skin === 'material3'
          ? r.container.querySelector('[aria-label="在新页面打开"]')!
          : screen.getByRole('button', { name: '在新页面打开' });
      fireEvent.click(btn);
      expect(push).toHaveBeenCalledWith('/issue?id=i_hub12&skin=board-v2');
      // the crumb's task ID links to the page too (⌘ / Ctrl-click); a plain click keeps the panel
      const id = within(r.container.querySelector('.pcrumb') as HTMLElement).getByRole('link', {
        name: 'HUB-1',
      });
      expect(id).toHaveAttribute('href', '/issue?id=i_hub12&skin=board-v2');
      expect(fireEvent.click(id)).toBe(false); // default prevented
    },
  );
});
