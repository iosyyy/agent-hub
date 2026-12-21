import { docFrameUrl, navTarget, safeUrl } from './urls';

describe('safeUrl', () => {
  it('keeps http(s), claude:// and app paths', () => {
    expect(safeUrl('https://github.com/o/r/pull/1')).toBe('https://github.com/o/r/pull/1');
    expect(safeUrl('claude://claude.ai/epitaxy/x')).toBe('claude://claude.ai/epitaxy/x');
    expect(safeUrl('/?issue=i_1')).toBe('/?issue=i_1');
  });
  it('drops javascript:, data:, protocol-relative and backslash tricks', () => {
    for (const bad of [
      'javascript:alert(1)',
      ' JavaScript:alert(1)',
      'data:text/html,x',
      '//evil.com',
      '//evil.com/d/1',
      '/\\evil.com',
      '',
      null,
      undefined,
      'not a url',
    ])
      expect(safeUrl(bad as string)).toBe('');
  });
});

describe('docFrameUrl', () => {
  const app = 'http://127.0.0.1:18800';
  it('accepts only /d/ pages on the content port of 127.0.0.1 / localhost', () => {
    expect(docFrameUrl('http://127.0.0.1:18801/d/d_7/', 18801, app)).toBe(
      'http://127.0.0.1:18801/d/d_7/',
    );
    // progress pages open at their own /p/<id>/ on the content port
    expect(docFrameUrl('http://127.0.0.1:18801/p/shop-033/', 18801, app)).toBe(
      'http://127.0.0.1:18801/p/shop-033/',
    );
    expect(docFrameUrl('http://127.0.0.1:18801/x/shop-033/', 18801, app)).toBe('');
    expect(docFrameUrl('http://localhost:18801/d/d_7/index.html', 18801, app)).toBe(
      'http://localhost:18801/d/d_7/index.html',
    );
  });
  it('refuses everything else', () => {
    for (const bad of [
      '/',
      '/d/d_7/',
      '//evil.com',
      '//127.0.0.1:18801/d/x',
      'https://evil.com',
      'https://127.0.0.1:18801/d/x',
      'javascript:alert(1)',
      'http://127.0.0.1:18800/d/d_7/',
      'http://evil.com:18801/d/x',
      'http://127.0.0.1:18801/d/../api/v2/board',
    ])
      expect(docFrameUrl(bad, 18801, app)).toBe('');
    expect(docFrameUrl('http://127.0.0.1:18801/d/d_7/', undefined, app)).toBe('');
  });
  it('never the app origin, even if the content port were the app port', () => {
    expect(docFrameUrl('http://127.0.0.1:18800/d/d_7/', 18800, app)).toBe('');
  });
});

describe('navTarget (⌘K)', () => {
  it('app paths navigate inside, http(s) opens a tab, claude:// goes to the protocol handler', () => {
    expect(navTarget('/?issue=i_1')).toEqual({ kind: 'internal', path: '/?issue=i_1' });
    expect(navTarget('https://github.com/x')).toEqual({
      kind: 'external',
      url: 'https://github.com/x',
    });
    expect(navTarget('claude://claude.ai/epitaxy/x')).toEqual({
      kind: 'claude',
      url: 'claude://claude.ai/epitaxy/x',
    });
  });
  it('ignores javascript:, //host and junk', () => {
    for (const bad of [
      'javascript:alert(1)',
      '//evil.com',
      '/\\evil.com',
      'data:text/html,x',
      '',
      undefined,
    ])
      expect(navTarget(bad)).toBeNull();
  });
});
