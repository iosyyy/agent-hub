import {
  ApiError,
  decideApproval,
  decisionToken,
  deleteRelation,
  NO_TOKEN,
  patchIssueMeta,
  read,
  rejectRunRequest,
  write,
} from './api';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
type Call = [string, RequestInit];

function pageWithToken(token: string | null): Document {
  const doc = document.implementation.createHTMLDocument('x');
  if (token !== null) {
    const m = doc.createElement('meta');
    m.name = 'agent-hub-token';
    m.content = token;
    doc.head.appendChild(m);
  }
  return doc;
}

describe('write', () => {
  it('sends method, JSON and X-Agent-Hub on every write, DELETE included', async () => {
    const f = vi.fn(async () => json({ ok: true }));
    await deleteRelation('rl_1', f as unknown as typeof fetch);
    const [url, init] = f.mock.calls[0] as unknown as Call;
    expect(url).toBe('/api/v2/relations/rl_1');
    expect(init.method).toBe('DELETE');
    expect(init.headers).toMatchObject({ 'X-Agent-Hub': '1', 'Content-Type': 'application/json' });
    expect((init.headers as Record<string, string>)['X-Agent-Hub-Token']).toBeUndefined();
  });

  it('encodes ids and sends the meta body as is', async () => {
    const f = vi.fn(async () => json({ ok: true, changed: ['priority'] }));
    await patchIssueMeta(
      'i/x y',
      { priority: 'high', tags: ['t_fe'] },
      f as unknown as typeof fetch,
    );
    const [url, init] = f.mock.calls[0] as unknown as Call;
    expect(url).toBe('/api/v2/issues/i%2Fx%20y/meta');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(String(init.body))).toEqual({ priority: 'high', tags: ['t_fe'] });
  });

  it('decision routes add X-Agent-Hub-Token from the page meta tag', async () => {
    const f = vi.fn(async () => json({ ok: true, approval: { id: 'ap_1', state: 'allowed' } }));
    await decideApproval(
      'ap_1',
      { decision: 'allow', remember: true },
      f as unknown as typeof fetch,
      pageWithToken('tok-123'),
    );
    const [url, init] = f.mock.calls[0] as unknown as Call;
    expect(url).toBe('/api/v2/approvals/ap_1');
    expect(init.headers).toMatchObject({ 'X-Agent-Hub': '1', 'X-Agent-Hub-Token': 'tok-123' });
    expect(JSON.parse(String(init.body))).toEqual({ decision: 'allow', remember: true });
  });

  it('refuses a decision without a token (no request, a Chinese reason)', async () => {
    const f = vi.fn(async () => json({ ok: true }));
    const e = await rejectRunRequest(
      'rq_1',
      {},
      f as unknown as typeof fetch,
      pageWithToken(null),
    ).catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e.message).toBe(NO_TOKEN());
    expect(e.status).toBe(403);
    expect(f).not.toHaveBeenCalled();
  });

  it('reads the token from the document', () => {
    expect(decisionToken(pageWithToken(' abc '))).toBe('abc');
    expect(decisionToken(pageWithToken(null))).toBe('');
  });

  it('maps server errors, network failures and non-JSON replies to Chinese sentences', async () => {
    const bad = vi.fn(async () => json({ ok: false, error: 'No such tag: t_x' }, 404));
    await expect(
      write('POST', '/api/v2/x', {}, bad as unknown as typeof fetch),
    ).rejects.toMatchObject({ message: 'No such tag: t_x', status: 404 });
    const down = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(
      write('POST', '/api/v2/x', {}, down as unknown as typeof fetch),
    ).rejects.toMatchObject({ message: 'Cannot reach the Agent Hub service; not saved', status: 0 });
    const html = vi.fn(async () => new Response('<html>', { status: 200 }));
    await expect(write('POST', '/api/v2/x', {}, html as unknown as typeof fetch)).rejects.toThrow(
      'The service did not answer with JSON',
    );
    const plain = vi.fn(async () => new Response('forbidden', { status: 403 }));
    await expect(
      write('POST', '/api/v2/x', {}, plain as unknown as typeof fetch),
    ).rejects.toMatchObject({ message: 'forbidden', status: 403 });
  });
});

describe('read', () => {
  it('GETs JSON without the write header and reports errors', async () => {
    const f = vi.fn(async () => json({ results: [] }));
    expect(await read('/api/v2/search?q=a', f as unknown as typeof fetch)).toEqual({ results: [] });
    const [, init] = f.mock.calls[0] as unknown as Call;
    expect(init.method).toBeUndefined();
    const nf = vi.fn(async () => json({ ok: false, error: 'Run not found' }, 404));
    await expect(read('/api/v2/runs/r', nf as unknown as typeof fetch)).rejects.toMatchObject({
      message: 'Run not found',
      status: 404,
    });
  });
});
