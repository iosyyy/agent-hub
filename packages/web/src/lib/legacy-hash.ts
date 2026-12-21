// Phase-1 links were hash routes (#/i/<id>, #/p/<id>/<tab>, #/d/<id>, #/inbox, #/prs). Map them to the new pages.
export function legacyHashTarget(hash: string, search = ''): string | null {
  const h = hash.replace(/^#/, '');
  if (!h.startsWith('/')) return null;
  const seg = h
    .split('/')
    .filter(Boolean)
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });
  const keep = new URLSearchParams(search);
  const withParams = (path: string, extra: Record<string, string>) => {
    for (const [k, v] of Object.entries(extra)) keep.set(k, v);
    const qs = keep.toString();
    return path + (qs ? `?${qs}` : '');
  };
  const [a, b, c] = seg;
  if (!a) return withParams('/', {});
  if (a === 'i' && b) return withParams('/', { issue: b });
  if (a === 'p' && b) return withParams('/project', c ? { id: b, tab: c } : { id: b });
  if (a === 'd' && b) return withParams('/docs', { doc: b }); // the docs space (design D1) reads copied and found docs
  if (a === 'inbox') return withParams('/inbox', {});
  if (a === 'prs') return withParams('/prs', {});
  if (a === 'list') return withParams('/list', {});
  if (a === 'settings') return withParams('/settings', {});
  if (a === 'worktrees') return withParams('/worktrees', {});
  return null;
}
