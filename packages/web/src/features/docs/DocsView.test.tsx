import { act, fireEvent, screen, within } from '@testing-library/react';

import { ShellContext } from '@/components/shell-context';
import { DOC_GROUPS_KEY } from '@/features/board/lane-fold';
import { renderUi, stubApi } from '@/features/workspace-tabs/test-utils';
import { taskId } from '@/lib/board';
import { useUrlState } from '@/lib/url-state';

import { frameSandbox } from './DocReader';
import { linkBody, linkChoices } from './DocReader';
import { DocsView } from './DocsView';
import { BLOG_1, BLOG_2, detail, tree } from './test-fixture';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/docs',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

const pick = vi.fn();
const shell = {
  openNew: vi.fn(),
  openProject: vi.fn(),
  openPalette: vi.fn(),
  openHelp: vi.fn(),
  openDispatch: vi.fn(),
  openDoc: vi.fn(),
  pick,
  fixture: false,
};

function go(search: string) {
  window.history.replaceState(null, '', `/docs${search}`);
  useUrlState.getState().syncFromUrl();
}

function view(skin: 'board-v2' | 'material3' = 'board-v2') {
  return renderUi(
    <ShellContext.Provider value={shell}>
      <DocsView />
    </ShellContext.Provider>,
    skin,
  );
}

const T = tree();
const byId = (id: string) => T.groups.flatMap((g) => g.docs).find((d) => d.id === id)!;

describe('文档 · 页面树', () => {
  beforeEach(() => {
    localStorage.clear();
    pick.mockReset();
    go('');
  });
  afterEach(() => vi.unstubAllGlobals());

  it('groups by space and requirement, 未归类 last, caps a large group with 再显示 N 个', async () => {
    stubApi({ 'GET /api/v2/docs': T });
    view();
    const shop = await screen.findByRole('region', { name: 'Shop' });
    const heads = within(shop)
      .getAllByRole('button', { expanded: true })
      .map((b) => b.textContent);
    expect(heads).toEqual(['▾ACME-1949 V3 上线', '▾未归类']);
    expect(within(shop).getAllByRole('link')).toHaveLength(2 + 30);
    fireEvent.click(within(shop).getByRole('button', { name: '再显示 15 个' }));
    expect(within(shop).getAllByRole('link')).toHaveLength(2 + 45);
    expect(within(shop).queryByText(/再显示/)).toBeNull();
    expect(screen.getByRole('region', { name: 'Agent Hub' })).toHaveTextContent('Docs space D1');
    expect(screen.getByText('从左边选一篇文档')).toBeInTheDocument();
  });

  it('folds a requirement and remembers it in this browser', async () => {
    stubApi({ 'GET /api/v2/docs': T });
    const r = view();
    const head = await screen.findByRole('button', { name: /V3 上线/ });
    fireEvent.click(head);
    expect(head).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Catalog PRD')).toBeNull();
    expect(JSON.parse(localStorage.getItem(DOC_GROUPS_KEY)!)).toEqual(['p:p_ACME-1949']);
    r.unmount();
    view();
    expect(await screen.findByRole('button', { name: /V3 上线/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('filters by the text in the URL and shows every match even in a folded group', async () => {
    localStorage.setItem(DOC_GROUPS_KEY, '["p:p_ACME-1949"]');
    stubApi({ 'GET /api/v2/docs': T });
    view();
    const box = await screen.findByRole('textbox', { name: '筛选页面' });
    fireEvent.change(box, { target: { value: 'design review' } });
    expect(window.location.search).toBe('?q=design+review');
    expect(await screen.findByText('V3 design review')).toBeInTheDocument();
    expect(screen.queryByText('Catalog PRD')).toBeNull();
    fireEvent.change(box, { target: { value: 'zzz' } });
    expect(screen.getByText('没有标题或路径含「zzz」的文档')).toBeInTheDocument();
  });

  it('shows the scan note, and an error with retry when the tree does not load', async () => {
    const api = stubApi({});
    view();
    expect(await screen.findByRole('alert')).toHaveTextContent('读不到文档');
    api.fn.mockImplementation(
      async () =>
        new Response(JSON.stringify({ ...T, scan: { ...T.scan, scanning: true } }), {
          status: 200,
        }),
    );
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText(/正在收录文档…/)).toBeInTheDocument();
  });

  it('selecting a doc puts ?doc= in the URL', async () => {
    stubApi({ 'GET /api/v2/docs': T, 'GET /api/v2/docs/f_prd': detail(byId('f_prd')) });
    view();
    fireEvent.click(await screen.findByRole('link', { name: /Catalog PRD/ }));
    expect(window.location.search).toBe('?doc=f_prd');
    expect(
      await screen.findByRole('heading', { name: 'Catalog PRD', level: 2 }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Catalog PRD/ })).toHaveClass('on');
    expect(screen.getByText('文档 / ACME-1949 V3 上线 / PRD')).toBeInTheDocument();
  });
});

describe('文档 · 阅读区', () => {
  beforeEach(() => go('?doc=f_meet_hub'));
  afterEach(() => vi.unstubAllGlobals());

  it('renders the Markdown body, byline, path, toc, linked tasks and history', async () => {
    const api = stubApi({
      'GET /api/v2/docs': T,
      'GET /api/v2/docs/f_meet_hub': detail(byId('f_meet_hub')),
    });
    const hub12 = api.board.issues.find((i) => i.id === 'i_hub12')!;
    view();
    const reader = await screen.findByRole('article', { name: '会议纪要 · Agent Hub' });
    expect(await within(reader).findByText('正文第一段')).toBeInTheDocument();
    expect(reader).toHaveTextContent('~/.claude/reports/f_meet_hub.md');
    expect(reader).toHaveTextContent('Opus 5.5 · 对话「本地agent- dashboard」写的');
    expect(reader).toHaveTextContent('需求 Agent Hub 本地工作台 · 被 2 个任务引用');
    expect(within(reader).getByRole('link', { name: '打开原文件' })).toHaveAttribute(
      'href',
      'http://127.0.0.1:18983/d/f_meet_hub/',
    );
    expect(
      within(reader).getByLabelText('Opus 5.5').querySelector('svg.agent-logo'),
    ).toHaveAttribute('data-vendor', 'claude');
    const rail = screen.getByRole('complementary', { name: '文档信息' });
    expect(within(rail).getByRole('button', { name: '结论' })).toBeInTheDocument();
    expect(rail).toHaveTextContent(
      `${taskId(hub12) || 'i_hub12'}Agent Hub：P0 底座拆模块 + 安全底线`,
    );
    expect(rail).toHaveTextContent('docs: 会议结论');
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    fireEvent.click(within(rail).getByRole('button', { name: '分工' }));
    expect(scrolled).toHaveBeenCalled();
    expect(screen.getByText('文档 / Agent Hub 本地工作台 / 会议纪要')).toBeInTheDocument();
  });

  it('全屏 grows the reader into a large box; Esc or 退出全屏 shrinks it back', async () => {
    stubApi({ 'GET /api/v2/docs': T, 'GET /api/v2/docs/f_meet_hub': detail(byId('f_meet_hub')) });
    view();
    const reader = await screen.findByRole('article', { name: '会议纪要 · Agent Hub' });
    fireEvent.click(within(reader).getByRole('button', { name: '⤢ 全屏' }));
    expect(reader).toHaveClass('full');
    expect(reader).toHaveAttribute('aria-modal', 'true');
    expect(document.querySelector('.dfull-backdrop')).not.toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(reader).not.toHaveClass('full');
    fireEvent.click(within(reader).getByRole('button', { name: '⤢ 全屏' }));
    fireEvent.click(within(reader).getByRole('button', { name: '✕ 退出全屏' }));
    expect(reader).not.toHaveClass('full');
    expect(document.querySelector('.dfull-backdrop')).toBeNull();
  });

  it('frames an HTML doc from the content port', async () => {
    go('?doc=f_design');
    const api = stubApi({
      'GET /api/v2/docs': T,
      'GET /api/v2/docs/f_design': detail(byId('f_design')),
    });
    api.board.capabilities = { ...api.board.capabilities!, content_port: 18983 };
    view();
    const frame = await vi.waitFor(() => {
      const f = document.querySelector('iframe');
      if (!f) throw new Error('no frame yet');
      return f;
    });
    expect(frame).toHaveAttribute('title', 'Material 3 设计稿');
    expect(frame).toHaveAttribute('src', 'http://127.0.0.1:18983/d/f_design/');
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-popups');
    fireEvent.click(screen.getByRole('button', { name: '标题' }));
    expect(document.querySelector('iframe')).toHaveAttribute(
      'src',
      'http://127.0.0.1:18983/d/f_design/#top',
    );
  });

  it('says so when the doc is gone (404) or the body fails', async () => {
    go('?doc=f_gone');
    stubApi({
      'GET /api/v2/docs': T,
      'GET /api/v2/docs/f_gone': () => {
        throw Object.assign(new Error('找不到这篇文档'), { status: 404 });
      },
    });
    view();
    expect(await screen.findByText('找不到这篇文档')).toBeInTheDocument();
  });

  it('挂到需求… opens the requirement picker and posts the choice', async () => {
    const api = stubApi({
      'GET /api/v2/docs': T,
      'GET /api/v2/docs/f_meet_hub': detail(byId('f_meet_hub')),
      'POST /api/v2/docs/f_meet_hub/link': { ok: true },
    });
    view();
    fireEvent.click(await screen.findByRole('button', { name: '挂到需求…' }));
    expect(pick).toHaveBeenCalledTimes(1);
    const req = pick.mock.calls[0]![0];
    expect(req.title).toBe('挂到需求');
    expect(req.groups[0].items.find((x: { sub?: string }) => x.sub === '当前').value).toBe(
      'p:p_agent-hub',
    );
    await act(async () => req.onPick('p:p_ACME-1949'));
    await vi.waitFor(() =>
      expect(api.calls.find((c) => c.method === 'POST')?.body).toEqual({
        project_id: 'p_ACME-1949',
      }),
    );
    expect(api.calls.find((c) => c.method === 'POST')?.headers['X-Agent-Hub']).toBe('1');
  });
});

describe('link choices', () => {
  it('offers 放回自动归类 only after a manual move', () => {
    const d = tree().groups[0]!.docs[0]!;
    expect(linkChoices(undefined, d)[1]!.items.map((x) => x.value)).toEqual(['inbox']);
    expect(
      linkChoices(undefined, { ...d, requirement: { how: 'manual', evidence: '' } })[1]!.items.map(
        (x) => x.value,
      ),
    ).toEqual(['inbox', 'auto']);
    expect(linkBody('auto')).toEqual({ unlink: true });
    expect(linkBody('inbox')).toEqual({ project_id: 'inbox' });
    expect(linkBody('p:p_x')).toEqual({ project_id: 'p_x' });
  });
});

describe('文档 · 博客', () => {
  beforeEach(() => go('?tab=blog'));
  afterEach(() => vi.unstubAllGlobals());

  it('lists posts newest first, expands a day, pages back with 更早, and 打开纪要 opens the doc', async () => {
    const api = stubApi({
      'GET /api/v2/docs': T,
      'GET /api/v2/blog': BLOG_1,
      'GET /api/v2/blog?before=2026-12-18': BLOG_2,
    });
    view('material3');
    const day = await screen.findByRole('article', { name: '今天 agent 做了什么' });
    expect(day).toHaveTextContent('12-20 周日 · 自动汇总');
    expect(day).toHaveTextContent('写了 1 份文档 · 1 次等你处理');
    expect(within(day).queryByText('看板方向 B 等你选')).toBeNull();
    fireEvent.click(within(day).getByRole('button', { name: '展开' }));
    expect(within(day).getByText('看板方向 B 等你选')).toBeInTheDocument();
    expect(within(day).getByRole('link', { name: /Docs space D1/ })).toHaveAttribute(
      'href',
      '/docs?doc=f_hub_spec',
    );
    fireEvent.click(screen.getByRole('button', { name: '更早' }));
    expect(
      await screen.findByRole('article', { name: '12 月 17 日 agent 做了什么' }),
    ).toBeInTheDocument();
    expect(api.calls.some((c) => c.url === '/api/v2/blog?before=2026-12-18')).toBe(true);
    expect(screen.getByText('没有更早的了')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: '打开纪要' }));
    expect(window.location.search).toBe('?doc=f_meet_hub');
    expect(screen.getByText('文档 / Agent Hub 本地工作台 / 会议纪要')).toBeInTheDocument();
  });

  it('shows the empty and error states', async () => {
    stubApi({ 'GET /api/v2/docs': T, 'GET /api/v2/blog': { posts: [], next_before: null } });
    view();
    expect(await screen.findByText(/还没有可汇总的活动/)).toBeInTheDocument();
  });
});

describe('frameSandbox', () => {
  it('gives only progress pages their content-port origin', () => {
    expect(frameSandbox('http://127.0.0.1:18801/p/shop-033/')).toBe(
      'allow-scripts allow-popups allow-same-origin',
    );
    expect(frameSandbox('http://127.0.0.1:18801/d/f_1/')).toBe('allow-scripts allow-popups');
  });
});
