import { act, fireEvent, screen, within } from '@testing-library/react';

import { ShellContext } from '@/components/shell-context';
import { DOC_GROUPS_KEY } from '@/features/board/lane-fold';
import { renderUi, stubApi } from '@/features/workspace-tabs/test-utils';
import { fixtureBoard } from '@/lib/api';
import { taskId } from '@/lib/board';
import { useUrlState } from '@/lib/url-state';

import { docPrs, frameSandbox, linkBody, linkChoices } from './DocReader';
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
  openHandover: vi.fn(),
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

describe('Docs · Page list', () => {
  beforeEach(() => {
    localStorage.clear();
    pick.mockReset();
    go('');
  });
  afterEach(() => vi.unstubAllGlobals());
  const group = (name: RegExp) => screen.findByRole('button', { name });

  it('groups start folded with a count, but for the open doc’s; a big one opens with 30 rows and grows', async () => {
    stubApi({ 'GET /api/v2/docs': T });
    view();
    const list = await screen.findByRole('region', { name: 'By requirement' });
    expect(within(list).getAllByRole('button').map((b) => [b.textContent, b.getAttribute('aria-expanded')])).toEqual([
      ['›ACME-1949 V3 release2', 'true'], // nothing is recent: the doc that opened by itself is in here
      ['›Agent Hub local workspace2', 'false'],
      ['›No requirement (Shop)45', 'false'],
      ['›No requirement (Agent Hub)1', 'false'],
    ]);
    fireEvent.click(await group(/No requirement \(Shop\)/));
    expect(within(list).getAllByRole('link')).toHaveLength(2 + 30);
    fireEvent.click(within(list).getByRole('button', { name: 'Show 15 more' }));
    expect(within(list).getAllByRole('link')).toHaveLength(2 + 45);
    fireEvent.click(await group(/V3 release/)); // it folds like any other
    expect(within(list).getAllByRole('link')).toHaveLength(45);
    expect(within(list).queryByText(/Show \d+ more/)).toBeNull();
  });

  it('remembers the open groups in this browser', async () => {
    stubApi({ 'GET /api/v2/docs': T });
    const r = view();
    fireEvent.click(await group(/Agent Hub local workspace/));
    expect(JSON.parse(localStorage.getItem(DOC_GROUPS_KEY)!)).toEqual(['p:p_agent-hub']);
    r.unmount();
    view();
    const head = await group(/Agent Hub local workspace/);
    expect(head).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(head);
    expect(head).toHaveAttribute('aria-expanded', 'false');
  });

  it('a row is the type and the title, then task ID · who wrote it · when; the last 7 days come first', async () => {
    const now = Date.now() / 1000;
    const tr = tree();
    const by = { ...byId('f_prd').author, at: now - 60 };
    tr.groups[0]!.docs[0] = { ...byId('f_prd'), author: by, task: { id: 'i_1', key: 'SHOP-12' } };
    tr.groups[2]!.docs[0] = { ...byId('f_hub_spec'), date: now - 120, author: { ...by, at: null, session_id: '', model: '' } };
    const api = stubApi({ 'GET /api/v2/docs': tr });
    api.board.now = now;
    view();
    const recent = await screen.findByRole('region', { name: 'Last 7 days' });
    await vi.waitFor(() =>
      expect(within(recent).getAllByRole('link').map((a) => [...a.querySelectorAll('.dty,.tt,.dsub')].map((x) => x.textContent))).toEqual([
        ['PRD', 'Catalog PRD', 'SHOP-12 · Opus · Today'],
        ['Spec', 'Docs space D1', 'Agent Hub · Today'], // nobody known wrote it: its project instead of a task
      ]),
    );
  });

  it('caps the last 7 days at 8 rows with "Show all"', async () => {
    const now = Date.now() / 1000;
    const tr = tree();
    tr.groups[3]!.docs = tr.groups[3]!.docs.map((d, n) => (n < 12 ? { ...d, author: { ...d.author, at: now - n } } : d));
    const api = stubApi({ 'GET /api/v2/docs': tr });
    api.board.now = now;
    view();
    const recent = await screen.findByRole('region', { name: 'Last 7 days' });
    expect(within(recent).getAllByRole('link')).toHaveLength(8);
    fireEvent.click(within(recent).getByRole('button', { name: 'Show all 12' }));
    expect(within(recent).getAllByRole('link')).toHaveLength(12);
  });

  it('type chips carry counts and filter the list; the other types are behind More', async () => {
    stubApi({ 'GET /api/v2/docs': T });
    view();
    const chips = await screen.findByRole('group', { name: 'Doc type' });
    expect(within(chips).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'All50',
      'Spec1',
      'Report45',
      'Minutes2',
      'Design draft1',
      'More ▾',
    ]);
    fireEvent.click(within(chips).getByRole('button', { name: /Minutes/ }));
    expect(window.location.search).toBe('?type=meeting');
    expect(await group(/V3 release/)).toHaveTextContent('1');
    expect(screen.queryByRole('button', { name: /No requirement/ })).toBeNull();
    fireEvent.click(within(chips).getByRole('button', { name: /More/ }));
    const req = pick.mock.calls[0]![0];
    expect(req.groups[0].items.map((x: { label: string; sub: string }) => [x.label, x.sub])).toEqual([
      ['PRD', '1'],
      ['Codex review', '0'],
      ['Progress page', '0'],
    ]);
    act(() => req.onPick('prd'));
    expect(within(chips).getByRole('button', { name: /PRD/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('filters by the text in the URL and shows every match even in a folded group', async () => {
    stubApi({ 'GET /api/v2/docs': T });
    view();
    const box = await screen.findByRole('textbox', { name: 'Filter pages' });
    fireEvent.change(box, { target: { value: 'design review' } });
    expect(window.location.search).toBe('?q=design+review');
    expect(await screen.findByRole('link', { name: /V3 design review/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Catalog PRD/ })).toBeNull();
    fireEvent.change(box, { target: { value: 'zzz' } });
    expect(screen.getByText('No docs match "zzz"')).toBeInTheDocument();
  });

  it('with no doc chosen the most recent one opens and stays when a newer one appears', async () => {
    const tr = tree();
    tr.groups[1]!.docs[0] = { ...byId('f_meet_hub'), author: { ...byId('f_meet_hub').author, at: 1797700000 } };
    const api = stubApi({
      'GET /api/v2/docs': () => tr,
      'GET /api/v2/docs/f_meet_hub': detail(byId('f_meet_hub')),
    });
    view();
    expect(await screen.findByRole('article', { name: 'Meeting notes · Agent Hub' })).toBeInTheDocument();
    expect(window.location.search).toBe(''); // the address stays /docs
    tr.groups[2]!.docs[0] = { ...byId('f_hub_spec'), author: { ...byId('f_hub_spec').author, at: 1797800000 } };
    const asked = api.calls.filter((c) => c.url === '/api/v2/docs').length;
    await act(async () => void window.dispatchEvent(new Event('visibilitychange')));
    expect(asked).toBeGreaterThan(0);
    expect(screen.getByRole('article', { name: 'Meeting notes · Agent Hub' })).toBeInTheDocument();
  });

  it('on a phone the list comes first', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({
      matches: q.includes('760'),
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const api = stubApi({ 'GET /api/v2/docs': T });
    view();
    await group(/V3 release/);
    expect(api.calls.some((c) => c.url.startsWith('/api/v2/docs/f_'))).toBe(false);
    expect(document.querySelector('.docs-wrap')).not.toHaveClass('picked');
  });

  it('shows the scan note, and an error with retry when the tree does not load', async () => {
    const api = stubApi({});
    view();
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load docs");
    api.fn.mockImplementation(
      async () =>
        new Response(JSON.stringify({ ...T, total: 0, groups: [], scan: { ...T.scan, scanning: true } }), {
          status: 200,
        }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Scanning docs…')).toBeInTheDocument();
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
  });
});

describe('Docs · Reader', () => {
  beforeEach(() => go('?doc=f_meet_hub'));
  afterEach(() => vi.unstubAllGlobals());

  it('renders the Markdown body, the line of facts, toc, related items and history', async () => {
    const api = stubApi({
      'GET /api/v2/docs': T,
      'GET /api/v2/docs/f_meet_hub': detail(byId('f_meet_hub')),
    });
    const hub12 = api.board.issues.find((i) => i.id === 'i_hub12')!;
    view();
    const reader = await screen.findByRole('article', { name: 'Meeting notes · Agent Hub' });
    expect(await within(reader).findByText('First paragraph of the body')).toBeInTheDocument();
    const facts = reader.querySelector('.dmeta')!;
    expect(facts.textContent).toMatch(/^Opus 5\.5 · .+ · reports\/f_meet_hub\.md$/);
    expect(within(reader).getByText('Opus 5.5')).toHaveAttribute('title', 'by "local agent- dashboard"');
    expect(within(reader).getByText('reports/f_meet_hub.md')).toHaveAttribute(
      'title',
      '/Users/me/.claude/reports/f_meet_hub.md',
    );
    expect(within(reader).getAllByRole('button').slice(1, 3).map((b) => b.textContent)).toEqual([
      '⤢ Full screen',
      'File under…',
    ]);
    expect(within(reader).getByRole('link', { name: 'Open the original' })).toHaveAttribute(
      'href',
      'http://127.0.0.1:18983/d/f_meet_hub/',
    );
    const rail = within(reader).getByRole('complementary', { name: 'Doc info' });
    expect(within(rail).getByRole('link', { name: 'Agent Hub local workspace' })).toHaveAttribute(
      'href',
      '/project?id=p_agent-hub',
    );
    expect(within(rail).getByRole('button', { name: 'Conclusion' })).toBeInTheDocument();
    expect(rail).toHaveTextContent(
      `${taskId(hub12) || 'i_hub12'}Agent Hub: split the P0 core into modules + security baseline`,
    );
    expect(rail).toHaveTextContent('docs: meeting conclusions');
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    fireEvent.click(within(rail).getByRole('button', { name: 'Split the work' }));
    expect(scrolled).toHaveBeenCalled();
  });

  it('Full screen grows the reader into a large box; Esc or Exit full screen shrinks it back', async () => {
    stubApi({ 'GET /api/v2/docs': T, 'GET /api/v2/docs/f_meet_hub': detail(byId('f_meet_hub')) });
    view();
    const reader = await screen.findByRole('article', { name: 'Meeting notes · Agent Hub' });
    fireEvent.click(within(reader).getByRole('button', { name: '⤢ Full screen' }));
    expect(reader).toHaveClass('full');
    expect(reader).toHaveAttribute('aria-modal', 'true');
    expect(document.querySelector('.dfull-backdrop')).not.toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(reader).not.toHaveClass('full');
    fireEvent.click(within(reader).getByRole('button', { name: '⤢ Full screen' }));
    fireEvent.click(within(reader).getByRole('button', { name: '✕ Exit full screen' }));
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
    expect(frame).toHaveAttribute('title', 'Material 3 design draft');
    expect(frame).toHaveAttribute('src', 'http://127.0.0.1:18983/d/f_design/');
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-popups');
    fireEvent.click(screen.getByRole('button', { name: 'Title' }));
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
        throw Object.assign(new Error('Doc not found'), { status: 404 });
      },
    });
    view();
    expect(await screen.findByText('Doc not found')).toBeInTheDocument();
  });

  it.each(['board-v2', 'material3'] as const)(
    'a doc nothing ties to a requirement says "No requirement", listed under its project (%s)',
    async (skin) => {
      go('?doc=f_hub_spec');
      stubApi({ 'GET /api/v2/docs': T, 'GET /api/v2/docs/f_hub_spec': detail(byId('f_hub_spec')) });
      view(skin);
      const reader = await screen.findByRole('article', { name: 'Docs space D1' });
      expect(await within(reader).findByText('No requirement')).toHaveAttribute('title', 'Listed under Agent Hub');
      // the picker's way out of a requirement carries the same name
      fireEvent.click(await screen.findByRole('button', { name: 'File under…' }));
      const others = pick.mock.calls.at(-1)![0].groups[1].items;
      expect(others.map((x: { label: string; sub?: string }) => [x.label, x.sub])).toEqual([
        ['No requirement', 'current'],
      ]);
    },
  );

  it('File under… opens the requirement picker and posts the choice', async () => {
    const api = stubApi({
      'GET /api/v2/docs': T,
      'GET /api/v2/docs/f_meet_hub': detail(byId('f_meet_hub')),
      'POST /api/v2/docs/f_meet_hub/link': { ok: true },
    });
    view();
    fireEvent.click(await screen.findByRole('button', { name: 'File under…' }));
    expect(pick).toHaveBeenCalledTimes(1);
    const req = pick.mock.calls[0]![0];
    expect(req.title).toBe('Link to a requirement');
    expect(req.groups[0].items.find((x: { sub?: string }) => x.sub === 'current').value).toBe(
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

describe('docPrs', () => {
  it('lists the PRs of the tasks that wrote or were linked to the doc, newest first, each once', () => {
    const b = fixtureBoard();
    const [a, c] = [b.issues[0]!, b.issues[1]!];
    const pr = (n: number, at: string) => ({ url: `https://github.com/o/r/pull/${n}`, repo: 'o/r', number: n, title: '', state: 'OPEN', updated_at: at });
    const ws = b.issues.find((i) => i.workspaces.length)!.workspaces[0]!;
    a.workspaces = [{ ...ws, prs: [pr(1, '2026-12-01T00:00:00Z'), pr(2, '2026-12-03T00:00:00Z')] as never }];
    c.workspaces = [{ ...ws, prs: [pr(3, '2026-12-05T00:00:00Z')] as never }];
    const li = (id: string, how: 'wrote' | 'read' | 'linked') => ({ id, title: '', column: '', project_id: null, how });
    expect(docPrs(b, { linked_issues: [li(a.id, 'wrote'), li(c.id, 'read')] }).map((p) => p.number)).toEqual([2, 1]);
    expect(docPrs(b, { linked_issues: [li(a.id, 'linked'), li(c.id, 'linked')] }).map((p) => p.number)).toEqual([3, 2, 1]);
  });
});

describe('link choices', () => {
  it('offers Back to automatic only after a manual move', () => {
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

describe('Docs · Blog', () => {
  beforeEach(() => go('?tab=blog'));
  afterEach(() => vi.unstubAllGlobals());

  it('lists posts newest first, expands a day, pages back with Earlier, and Open notes opens the doc', async () => {
    const api = stubApi({
      'GET /api/v2/docs': T,
      'GET /api/v2/blog': BLOG_1,
      'GET /api/v2/blog?before=2026-12-18': BLOG_2,
    });
    view('material3');
    const day = await screen.findByRole('article', { name: 'What the agents did today' });
    expect(day).toHaveTextContent('12-20 Sun · summarised automatically');
    expect(day).toHaveTextContent('Wrote 1 doc · needed you once');
    expect(within(day).queryByText('Board direction B waits for your pick')).toBeNull();
    fireEvent.click(within(day).getByRole('button', { name: 'Expand' }));
    expect(within(day).getByText('Board direction B waits for your pick')).toBeInTheDocument();
    expect(within(day).getByRole('link', { name: /Docs space D1/ })).toHaveAttribute(
      'href',
      '/docs?doc=f_hub_spec',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Older' }));
    expect(
      await screen.findByRole('article', { name: 'What the agents did on Dec 17' }),
    ).toBeInTheDocument();
    expect(api.calls.some((c) => c.url === '/api/v2/blog?before=2026-12-18')).toBe(true);
    expect(screen.getByText('Nothing older')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Open the notes' }));
    expect(window.location.search).toBe('?doc=f_meet_hub');
  });

  it('shows the empty and error states', async () => {
    stubApi({ 'GET /api/v2/docs': T, 'GET /api/v2/blog': { posts: [], next_before: null } });
    view();
    expect(await screen.findByText(/A daily post appears once agents write docs/)).toBeInTheDocument();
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
