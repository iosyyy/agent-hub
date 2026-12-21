import { decideApproval, decisionToken, del, getJson, safeUrl } from './http';

describe('workspace http helpers', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.head.innerHTML = '';
  });

  it('reads the decision token the server stamps into the page', () => {
    expect(decisionToken()).toBe('');
    document.head.innerHTML = '<meta name="agent-hub-token" content="tok123">';
    expect(decisionToken()).toBe('tok123');
  });

  it('approval decisions carry X-Agent-Hub and the token; without a token nothing is sent', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, approval: {} })));
    vi.stubGlobal('fetch', fetchMock);
    await expect(decideApproval('ap_1', 'allow')).rejects.toMatchObject({ status: 403 });
    expect(fetchMock).not.toHaveBeenCalled();
    document.head.innerHTML = '<meta name="agent-hub-token" content="tok123">';
    await decideApproval('ap_1', 'allow', true);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v2/approvals/ap_1');
    expect(init.headers).toMatchObject({ 'X-Agent-Hub': '1', 'X-Agent-Hub-Token': 'tok123' });
    expect(JSON.parse(String(init.body))).toEqual({ decision: 'allow', remember: true });
  });

  it('DELETE sends a JSON body with the write header; errors carry the server sentence', async () => {
    const fetchMock = vi.fn(async (_u: string, init?: RequestInit) =>
      init?.method === 'DELETE'
        ? new Response('{"ok":true}')
        : new Response('{"ok":false,"error":"This branch has no PR yet"}', { status: 404 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await del('/api/v2/workspaces/w_1?confirm=1', { confirm: 1 });
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: 'DELETE', body: '{"confirm":1}' });
    await expect(getJson('/api/v2/workspaces/w_1/git/pr/comments')).rejects.toMatchObject({
      message: 'This branch has no PR yet',
      status: 404,
    });
  });

  it('safeUrl keeps http(s) and same-origin paths only', () => {
    expect(safeUrl('https://github.com/x/pull/1')).toBe('https://github.com/x/pull/1');
    expect(safeUrl('/worktrees/view?wid=w')).toBe('/worktrees/view?wid=w');
    expect(safeUrl('javascript:alert(1)')).toBe('');
    expect(safeUrl('//evil.example')).toBe('');
  });
});
