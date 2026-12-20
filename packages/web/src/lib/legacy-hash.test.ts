import { legacyHashTarget } from './legacy-hash';

describe('old hash links', () => {
  it.each([
    ['#/i/i_hub12', '/?issue=i_hub12'],
    ['#/i/i_hub12/changes/w_1', '/?issue=i_hub12'],
    ['#/p/p_ACME-1949', '/project?id=p_ACME-1949'],
    ['#/p/p_ACME-1949/docs', '/project?id=p_ACME-1949&tab=docs'],
    ['#/d/d_3', '/docs?doc=d_3'],
    ['#/inbox', '/inbox'],
    ['#/prs', '/prs'],
    ['#/list', '/list'],
    ['#/settings', '/settings'],
    ['#/', '/'],
  ])('%s -> %s', (hash, target) => {
    expect(legacyHashTarget(hash)).toBe(target);
  });

  it('keeps the query (filters, fixture)', () => {
    expect(legacyHashTarget('#/i/x', '?fixture=1&repo=h5')).toBe('/?fixture=1&repo=h5&issue=x');
  });

  it('ignores ordinary anchors and unknown routes', () => {
    expect(legacyHashTarget('')).toBeNull();
    expect(legacyHashTarget('#top')).toBeNull();
    expect(legacyHashTarget('#/nope/1')).toBeNull();
  });

  it('decodes ids', () => {
    expect(legacyHashTarget('#/i/a%20b')).toBe('/?issue=a+b');
  });
});
