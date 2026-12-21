import { describe, expect, it } from 'vitest';

import { inAppHref } from './client-links';

const O = 'http://127.0.0.1:18800';
const ev = (x = {}) => ({
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  defaultPrevented: false,
  ...x,
});
const a = (href: string, attrs: Record<string, string> = {}) => {
  const el = document.createElement('a');
  el.setAttribute('href', href);
  Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
  return el;
};

describe('inAppHref', () => {
  it('keeps same-origin links in the app, with query', () => {
    expect(inAppHref(ev(), [document.createElement('span'), a('/docs?space=SHOP')], O)).toBe(
      '/docs?space=SHOP',
    );
  });
  it('leaves new-tab clicks, other sites, targets and downloads to the browser', () => {
    expect(inAppHref(ev({ metaKey: true }), [a('/docs')], O)).toBeNull();
    expect(inAppHref(ev({ button: 1 }), [a('/docs')], O)).toBeNull();
    expect(inAppHref(ev(), [a('https://github.com/x')], O)).toBeNull();
    expect(inAppHref(ev(), [a('/docs', { target: '_blank' })], O)).toBeNull();
    expect(inAppHref(ev(), [a('/f.md', { download: '' })], O)).toBeNull();
  });
  it('reads md-* elements with href (md-icon-button) and ignores clicks on nothing', () => {
    const b = document.createElement('md-icon-button');
    b.setAttribute('href', '/settings');
    expect(inAppHref(ev(), [b], O)).toBe('/settings');
    expect(inAppHref(ev(), [document.createElement('div')], O)).toBeNull();
  });
});
