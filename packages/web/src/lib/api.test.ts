import { ApiError, createIssue, fetchBoard, normalizeBoard } from './api';

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    ...init,
  });

describe('fetchBoard', () => {
  it('returns the board and its ETag, sending If-None-Match', async () => {
    const f = vi.fn(async () =>
      json(
        { now: 1, issues: [{ id: 'i', workspaces: [{ id: 'w' }] }] },
        { headers: { ETag: '"a1"' } },
      ),
    );
    const r = await fetchBoard({
      etag: '"a0"',
      firstLoad: false,
      fetchImpl: f as unknown as typeof fetch,
    });
    expect(f).toHaveBeenCalledWith(
      '/api/v2/board',
      expect.objectContaining({ headers: { 'If-None-Match': '"a0"' } }),
    );
    expect(r.kind).toBe('board');
    if (r.kind === 'board') {
      expect(r.etag).toBe('"a1"');
      expect(r.board.issues[0]!.docs).toEqual([]);
      expect(r.board.issues[0]!.workspaces[0]!.prs).toEqual([]);
      expect(r.board.projects).toEqual([]);
    }
  });

  it('304 means not modified', async () => {
    const f = vi.fn(async () => new Response(null, { status: 304 }));
    expect(
      (await fetchBoard({ etag: '"a"', firstLoad: false, fetchImpl: f as unknown as typeof fetch }))
        .kind,
    ).toBe('not-modified');
  });

  it('falls back to the bundled sample data when nothing answers on the first load', async () => {
    const down = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const r = await fetchBoard({ firstLoad: true, fetchImpl: down as unknown as typeof fetch });
    expect(r.kind).toBe('fixture');
    if (r.kind === 'fixture') expect(r.board.issues.length).toBeGreaterThan(5);
    const missing = vi.fn(async () => new Response('no', { status: 404 }));
    expect(
      (await fetchBoard({ firstLoad: true, fetchImpl: missing as unknown as typeof fetch })).kind,
    ).toBe('fixture');
  });

  it('later failures throw an ApiError with a Chinese sentence', async () => {
    const down = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(
      fetchBoard({ firstLoad: false, fetchImpl: down as unknown as typeof fetch }),
    ).rejects.toMatchObject({ status: 0, unreachable: true });
    const err = vi.fn(async () => json({ ok: false, error: 'The board cannot be read right now' }, { status: 500 }));
    const e = await fetchBoard({
      firstLoad: false,
      fetchImpl: err as unknown as typeof fetch,
    }).catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e.message).toBe('The board cannot be read right now');
    expect(e.status).toBe(500);
  });

  it('a non-JSON body is reported, not crashed on', async () => {
    const bad = vi.fn(async () => new Response('<html>', { status: 200 }));
    await expect(
      fetchBoard({ firstLoad: false, fetchImpl: bad as unknown as typeof fetch }),
    ).rejects.toThrow('The board data has the wrong format');
  });
});

describe('writes', () => {
  it('send JSON with X-Agent-Hub: 1', async () => {
    const f = vi.fn(async () => json({ ok: true, issue_id: 'i_new' }));
    const r = await createIssue({ title: 't', then: 'todo' }, f as unknown as typeof fetch);
    expect(r.issue_id).toBe('i_new');
    const [, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['X-Agent-Hub']).toBe('1');
    expect(JSON.parse(String(init.body))).toEqual({ title: 't', then: 'todo' });
  });

  it('surface the server error sentence', async () => {
    const f = vi.fn(async () => json({ ok: false, error: 'The title cannot be empty' }, { status: 400 }));
    await expect(
      createIssue({ title: '', then: 'todo' }, f as unknown as typeof fetch),
    ).rejects.toMatchObject({ message: 'The title cannot be empty', status: 400 });
  });
});

describe('normalizeBoard', () => {
  it('tolerates a missing or odd payload', () => {
    const b = normalizeBoard(null);
    expect(b.issues).toEqual([]);
    expect(b.now).toBeGreaterThan(0);
  });
});

describe('board 304', () => {
  it('keeps the last board and moves its clock on by the time since it was fetched', async () => {
    const { agedBoard } = await import('./queries');
    const last = { board: { ...fixtureBoardForAge(), now: 1000 }, fixture: false };
    const got = agedBoard(last, 50_000, 62_500);
    expect(got.board.now).toBe(1012.5);
    expect(got.board.issues).toBe(last.board.issues); // same data, only the clock moves
    expect(agedBoard(last, 50_000, 40_000).board.now).toBe(1000);
  });
});

function fixtureBoardForAge() {
  return {
    issues: [],
    projects: [],
    prs: [],
    events: [],
    agents: [],
    health: [],
    inbox_suggestions: [],
    version: '',
    now: 0,
  } as unknown as import('@shared/types').Board;
}
