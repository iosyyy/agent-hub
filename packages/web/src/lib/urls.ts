// Every URL that comes from data (board, search, docs) passes through here before it becomes a link, a navigation
// or an iframe. Data never becomes a javascript: link, a protocol-relative jump, or a same-origin frame.

/** An app path: one leading `/`, not `//host` and not `/\host` (browsers read both as another host). */
const isAppPath = (s: string) => s.startsWith('/') && !/^\/[/\\]/.test(s);

/** http(s), claude:// and app paths only; anything else becomes ''. */
export function safeUrl(u: string | null | undefined): string {
  const s = String(u ?? '').trim();
  if (!s) return '';
  if (s.startsWith('/')) return isAppPath(s) ? s : '';
  try {
    const p = new URL(s);
    return ['http:', 'https:', 'claude:'].includes(p.protocol) ? p.href : '';
  } catch {
    return '';
  }
}

/**
 * A doc page may be framed only from the read-only content port: http://127.0.0.1:<port>/d/… or
 * http://localhost:<port>/d/…, and never from the app's own origin. Anything else (or no content port) gives ''.
 */
export function docFrameUrl(
  url: string | null | undefined,
  contentPort: number | null | undefined,
  appOrigin?: string,
): string {
  if (!contentPort) return '';
  const s = String(url ?? '').trim();
  if (!/^http:\/\//i.test(s)) return '';
  let p: URL;
  try {
    p = new URL(s);
  } catch {
    return '';
  }
  if (p.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(p.hostname)) return '';
  if (
    p.port !== String(contentPort) ||
    !(p.pathname.startsWith('/d/') || p.pathname.startsWith('/p/'))
  )
    return '';
  if (p.username || p.password) return '';
  const origin = appOrigin ?? (typeof window === 'undefined' ? '' : window.location.origin);
  if (origin && p.origin === origin) return '';
  return p.href;
}

export type NavTarget =
  | { kind: 'internal'; path: string }
  | { kind: 'external'; url: string }
  | { kind: 'claude'; url: string };

/** Where a ⌘K result goes: inside the app, a new tab (http/s), the Claude app (claude://), or nowhere. */
export function navTarget(href: string | null | undefined): NavTarget | null {
  const s = safeUrl(href);
  if (!s) return null;
  if (isAppPath(s)) return { kind: 'internal', path: s };
  if (s.startsWith('claude:')) return { kind: 'claude', url: s };
  return { kind: 'external', url: s };
}
