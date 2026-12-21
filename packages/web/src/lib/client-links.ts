/** Same-origin links inside a container navigate in the app (Next router) instead of reloading the page. */
import type { MouseEvent } from 'react';

/** The in-app path a click should go to, or null when the browser should handle it (new tab, other site, download). */
export function inAppHref(
  e: Pick<
    MouseEvent,
    'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'defaultPrevented'
  >,
  path: EventTarget[],
  origin: string,
): string | null {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
    return null;
  for (const n of path) {
    if (!(n instanceof Element)) continue;
    const href = n.getAttribute('href');
    if (!href || !(n.tagName === 'A' || n.tagName.startsWith('MD-'))) continue;
    if (n.getAttribute('target') || n.hasAttribute('download')) return null;
    const u = new URL(href, origin);
    if (u.origin !== origin) return null;
    return u.pathname + u.search + u.hash;
  }
  return null;
}
