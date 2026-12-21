"""Docs space discovery (design D1, docs/design-d1.md "Data"): pages agents wrote, found in place, never copied.

  roots         config docs.roots: absolute dirs, plus two tokens — "@progress" (the progress dirs the hub knows:
                registry.json dirs and <session cwd>/.live-progress) and "@repos" (docs/ and design/ of every git repo
                an agent session worked in; a linked worktree, .claude/worktrees/ copies included, counts as its main
                checkout). Walks skip dot dirs, node_modules and .claude/worktrees/.
  files         .md .html .htm .txt (.dc.html is a design). Deduped by real path and by content hash (the copy with
                the oldest mtime stays; a progress dir's index.html is never folded: it is the same template everywhere).
  type          by path in the root (root name included), first match wins: *meeting* meeting minutes, *codex* Codex review,
                *prd* PRD, specs/ plans/ spec, design/ or .dc.html design, a progress dir progress page, else report.
  author        Write / Edit / MultiEdit tool calls (Claude Desktop + CLI transcripts, subagents folded into their
                session) and Codex apply_patch paths; the earliest write is the author. Read calls count as
                references. Only the tool name, the file path, the time and the model are read from a transcript line.
  incremental   transcripts by byte offset (append-only jsonl), files by (size, mtime). Runs in a background thread
                (maybe_refresh), at most every REFRESH_S seconds, never inside a request.

Tables (store v4): doc_found, doc_touch, transcript_scan, pr_link, doc_fts. Requirement linking, the tree and the
blog are read-side (agent_hub.doc_api), because they depend on the board.
  text          stored nowhere (store v8): doc_fts is a contentless index keyed by doc_fts_key, and search reads the
                file for a snippet (found_text). doc_found.text stays in the schema but is always NULL.
"""
from __future__ import annotations

import glob
import hashlib
import json
import mmap
import os
import re
import threading
import time

from . import docs as D
from . import locale_zh_matchers as ZHM
from .discover import _util as U
from .i18n import N_, tr

DOC_EXTS = ('.md', '.html', '.htm', '.txt')
SKIP_DIRS = {'node_modules', '__pycache__', 'bower_components'}
DEFAULT_ROOTS = ['~/.claude/reports', '@progress', '@repos']
TOKENS = {'@progress': N_('Known progress page directories'), '@repos': N_('docs/ and design/ of the repos agents worked in')}
REFRESH_S = 60.0
TEXT_CAP = 30000                  # characters of text indexed per doc for search
READ_CAP = 2 * 1024 * 1024        # bytes read for the title and text
MAX_FILES = 20000                 # per pass, all roots together
MAX_DEPTH = 10
WRITE_TOOLS = ('Write', 'Edit', 'MultiEdit')
READ_TOOLS = ('Read',)
PATCH_RX = re.compile(r'^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+?)\s*$', re.M)

# id, label, chip bg, chip fg (docs/design-d1.md)
TYPES = [('prd', 'PRD', '#1c3329', '#7ee2b8'), ('meeting', N_('Meeting notes'), '#2a2440', '#b8acf6'),
         ('codex_review', N_('Codex reviews'), '#3d2a1a', '#fea362'), ('report', N_('Reports'), '#1c2b41', '#85b8ff'),
         ('design', N_('Designs'), '#3a1f2c', '#f797d2'), ('spec', N_('Specs'), '#2e2f32', '#cecfd2'),
         ('progress', N_('Progress pages'), '#13302f', '#6cc3e0')]
TYPE_LABEL = {t[0]: t[1] for t in TYPES}
PRD_RX = re.compile(r'(?<![a-z])prd(?![a-z])')
SPEC_RX = re.compile(r'(^|/)(specs|plans)/')
DESIGN_RX = re.compile(r'(^|/)design/')


# ---------------------------------------------------------------- classification

def classify(match_path, in_progress_dir=False):
    """match_path: the file's path inside its root, prefixed with the root's own name (e.g. 'docs/specs/a.md')."""
    low = (match_path or '').lower()
    if 'meeting' in low:
        return 'meeting'
    if 'codex' in low:
        return 'codex_review'
    if PRD_RX.search(low):
        return 'prd'
    if SPEC_RX.search(low):
        return 'spec'
    if DESIGN_RX.search(low) or low.endswith('.dc.html'):
        return 'design'
    if in_progress_dir:
        return 'progress'
    return 'report'


def doc_id(real_path):
    return 'f_' + hashlib.sha1(real_path.encode('utf-8', 'surrogateescape')).hexdigest()[:12]


def fmt_of(path):
    ext = os.path.splitext(path)[1].lower()
    return 'html' if ext in ('.html', '.htm') else ext[1:]


FRONT_RX = re.compile(r'\A---[ \t]*\n(.*?)\n(?:---|\.\.\.)[ \t]*(?:\n|\Z)', re.S)
COMMENT_RX = re.compile(r'<!--.*?-->', re.S)


def split_front_matter(text):
    """(fields, body): a leading YAML front matter block, read as flat `key: value` lines only."""
    m = FRONT_RX.match(text or '')
    if not m:
        return {}, text or ''
    fields = {}
    for line in m.group(1).split('\n'):
        k, sep, v = line.partition(':')
        if sep and k.strip() and not k.startswith((' ', '\t', '-')):
            fields[k.strip().lower()] = v.strip().strip('"\'')
    return fields, text[m.end():]


def md_body(text):
    """Markdown as the reader shows it: no front matter, no HTML comments."""
    return COMMENT_RX.sub('', split_front_matter(text)[1])


_MD_H1 = re.compile(r'^\s{0,3}#\s+(.+?)\s*#*\s*$', re.M)
_MD_H = re.compile(r'^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$', re.M)
_HTML_TITLE = re.compile(r'<title[^>]*>(.*?)</title>', re.I | re.S)
_HTML_H1 = re.compile(r'<h1[^>]*>(.*?)</h1>', re.I | re.S)
GENERIC_TITLES = {'', 'document', 'untitled', 'index', 'page', 'live progress', *ZHM.GENERIC_TITLES}   # both languages


def _clean_title(s, n=200):
    s = re.sub(r'\s+', ' ', D.strip_tags(s or '')).strip()
    s = re.sub(r'[*_`]+', '', s) if s else s
    return s[:n]


def title_and_text(path, raw, fmt):
    """(title, plain text) from the first READ_CAP bytes. Title falls back to the file name."""
    stem = os.path.basename(path)
    for ext in ('.dc.html', '.html', '.htm', '.md', '.txt'):
        if stem.lower().endswith(ext):
            stem = stem[:-len(ext)]
            break
    title = ''
    if fmt == 'md':
        fields, _ = split_front_matter(raw)
        body = md_body(raw)
        m = _MD_H1.search(body) or _MD_H.search(body)
        title = fields.get('title') or (m.group(1) if m else '')
        text = body
    elif fmt == 'html':
        m = _HTML_TITLE.search(raw[:200000])
        title = _clean_title(m.group(1)) if m else ''
        if title.lower() in GENERIC_TITLES:
            h = _HTML_H1.search(raw)
            title = _clean_title(h.group(1)) if h else ''
        text = D.strip_tags(raw)
    else:
        first = next((ln.strip() for ln in raw.split('\n') if ln.strip()), '')
        title = first if len(first) <= 80 else ''
        text = raw
    title = _clean_title(title) or stem
    return title, re.sub(r'[ \t]+', ' ', text)[:TEXT_CAP]


# ---------------------------------------------------------------- roots

def configured_roots(cfg):
    d = (cfg or {}).get('docs') or {}
    roots = d.get('roots') if isinstance(d, dict) and 'roots' in d else DEFAULT_ROOTS
    return [r for r in (roots or []) if isinstance(r, str) and r.strip()]


def git_repo(path, home=None):
    """The main checkout of the git repo holding path (a linked worktree resolves to its main checkout), or None.
    Never the home dir itself."""
    home = os.path.realpath(home or U.HOME)
    p = path or ''
    if '/.claude/worktrees/' in p + '/':
        p = (p + '/').split('/.claude/worktrees/')[0]
    p = os.path.abspath(p)
    while p and p != os.path.dirname(p):
        if os.path.realpath(p) == home:
            return None
        g = os.path.join(p, '.git')
        if os.path.isdir(g):
            return p
        if os.path.isfile(g):
            try:
                with open(g, encoding='utf-8') as fh:
                    line = fh.read(4096).strip()
            except OSError:
                return p
            gd = line[7:].strip() if line.startswith('gitdir:') else ''
            if '/.git/worktrees/' in gd:
                main = gd.split('/.git/worktrees/')[0]
                return main if os.path.isdir(main) else p
            return p
        p = os.path.dirname(p)
    return None


def desktop_sessions(cfg):
    """Every Claude Desktop session record (not only the board's window): {local id: {...}} plus the CLI-id alias
    map {cli session id: local id}. Only metadata fields (discover.desktop.KEYS)."""
    from .discover import desktop
    root = U.path(cfg, 'desktop_sessions', desktop.DEFAULT_ROOT)
    out, alias = {}, {}
    for f in glob.glob(os.path.join(root, '*', '*', 'local_*.json')):
        d = U.read_json_cached(f, desktop.KEYS)
        if not isinstance(d, dict) or not d.get('sessionId') or d.get('recordKind', 'ccd') != 'ccd':
            continue
        sid = d['sessionId']
        out[sid] = {'title': desktop.session_title(d), 'model': d.get('model') or '', 'cwd': d.get('cwd') or '',
                    'worktree': d.get('worktreePath') or '', 'prs': d.get('prs') or []}
        for c in [d.get('cliSessionId'), d.get('lastAssistantCliSessionId')] + list(d.get('priorCliSessionIds') or []):
            if isinstance(c, str) and c:
                alias[c] = sid
    return out, alias


def session_cwds(cfg, store, desk=None):
    cwds = set()
    for s in (desk if desk is not None else desktop_sessions(cfg)[0]).values():
        cwds.update(x for x in (s.get('cwd'), s.get('worktree')) if x)
    for (meta,) in store.db.execute('SELECT meta FROM transcript_scan'):
        try:
            c = (json.loads(meta or '{}') or {}).get('cwd')
        except ValueError:
            c = None
        if c:
            cwds.add(c)
    return cwds


def resolve_roots(cfg, store, desk=None):
    """[{'token', 'path' (real), 'kind': 'path'|'progress'|'repo'}] for the configured roots, existing dirs only,
    first token wins for a dir named twice."""
    from .discover.manual import registry
    out, seen = [], set()

    def add(token, p, kind):
        if not p:
            return
        r = os.path.realpath(os.path.expanduser(p))
        if r in seen or not os.path.isdir(r) or r == '/' or r == os.path.realpath(U.HOME):
            return
        seen.add(r)
        out.append({'token': token, 'path': r, 'kind': kind})

    cwds = None
    for tok in configured_roots(cfg):
        if tok == '@progress':
            for it in registry(cfg):
                d = it.get('dir')
                if d and os.path.isfile(os.path.join(d, 'progress.jsonl')):
                    add(tok, d, 'progress')
            cwds = cwds if cwds is not None else session_cwds(cfg, store, desk)
            for c in sorted(cwds):
                d = os.path.join(c, '.live-progress')
                if os.path.isfile(os.path.join(d, 'progress.jsonl')):
                    add(tok, d, 'progress')
        elif tok == '@repos':
            cwds = cwds if cwds is not None else session_cwds(cfg, store, desk)
            # where sessions ran, and where they wrote doc files (a session in one repo may write into another)
            places = {c for c in cwds if os.path.isdir(c)}
            for (p,) in store.db.execute("SELECT DISTINCT path FROM doc_touch WHERE op='write'"):
                d = os.path.dirname(p)
                if os.path.isdir(d):
                    places.add(d)
            repos = sorted({r for r in (git_repo(c) for c in places) if r})
            for r in repos:
                for sub in ('docs', 'design'):
                    add(tok, os.path.join(r, sub), 'repo')
        elif tok.startswith('@'):
            continue
        else:
            add(tok, tok, 'path')
    return out


def walk(root):
    """Doc files under root (real paths), skipping dot dirs, node_modules and .claude/worktrees/."""
    base_depth = root.rstrip('/').count('/')
    for dp, dns, fns in os.walk(root, followlinks=False):
        if dp.count('/') - base_depth >= MAX_DEPTH:
            dns[:] = []
        dns[:] = [d for d in dns if not d.startswith('.') and d not in SKIP_DIRS
                  and not os.path.islink(os.path.join(dp, d))]
        for fn in fns:
            if fn.startswith('.') or not fn.lower().endswith(DOC_EXTS):
                continue
            f = os.path.join(dp, fn)
            if os.path.islink(f):
                f = os.path.realpath(f)
                if not under(f, root):
                    continue
            yield f


def under(path, root):
    return path == root or path.startswith(root.rstrip('/') + '/')


# ---------------------------------------------------------------- transcripts

def _ts(s):
    if isinstance(s, (int, float)):
        return float(s) / (1000 if s > 1e12 else 1)
    if not isinstance(s, str) or len(s) < 19:
        return 0.0
    try:
        import calendar
        base = calendar.timegm(time.strptime(s[:19], '%Y-%m-%dT%H:%M:%S'))
        frac = re.match(r'\.(\d+)', s[19:])
        return base + (float('0.' + frac.group(1)) if frac else 0.0)
    except ValueError:
        return 0.0


def _norm(p, cwd, any_ext=False):
    if not isinstance(p, str) or not p.strip():
        return None
    p = p.strip()
    if p.startswith('~'):
        p = os.path.expanduser(p)
    if not os.path.isabs(p):
        if not cwd:
            return None
        p = os.path.join(cwd, p)
    if not any_ext and not p.lower().endswith(DOC_EXTS):
        return None
    return os.path.realpath(p)


def _lines_with(mm, start, needle):
    """(line start, line end) of every line from start on that contains needle, each once."""
    pos, size = start, len(mm)
    while True:
        i = mm.find(needle, pos)
        if i < 0:
            return
        a = mm.rfind(b'\n', 0, i) + 1
        b = mm.find(b'\n', i)
        b = size if b < 0 else b
        pos = b + 1
        yield a, b


def claude_session_of(f, root):
    parts = os.path.relpath(f, root).split(os.sep)
    if len(parts) == 2:
        return parts[1][:-6]
    return parts[1] if len(parts) > 2 else ''


def scan_claude(f, start, sid, meta, edits=None):
    """Touches and PR links from a Claude transcript, from byte `start` on. Returns (touches, prs, end offset).
    `edits` (a list) gets (path, ts) of every file a Write / Edit / MultiEdit call changed, whatever its type."""
    touches, prs = [], []
    with open(f, 'rb') as fh:
        try:
            mm = mmap.mmap(fh.fileno(), 0, access=mmap.ACCESS_READ)
        except ValueError:            # empty file
            return touches, prs, 0
        try:
            end = mm.rfind(b'\n') + 1
            if not meta.get('cwd'):
                for a, b in _lines_with(mm, 0, b'"cwd"'):
                    j = U.loads(mm[a:b])
                    if j and isinstance(j.get('cwd'), str):
                        meta['cwd'] = j['cwd']
                        break
            for a, b in _lines_with(mm, start, b'"file_path"'):
                if b > end:
                    break
                line = mm[a:b]
                if b'"tool_use"' not in line:
                    continue
                j = U.loads(line)
                if not j or j.get('type') != 'assistant' or not isinstance(j.get('message'), dict):
                    continue
                m = j['message']
                ts = _ts(j.get('timestamp'))
                model = m.get('model') if m.get('model') != '<synthetic>' else ''
                for c in m.get('content') or []:
                    if not isinstance(c, dict) or c.get('type') != 'tool_use' or not isinstance(c.get('input'), dict):
                        continue
                    name = c.get('name')
                    op = 'write' if name in WRITE_TOOLS else 'read' if name in READ_TOOLS else None
                    if not op:
                        continue
                    raw = c['input'].get('file_path')
                    cwd = j.get('cwd') or meta.get('cwd')
                    if op == 'write' and edits is not None:
                        e = _norm(raw, cwd, any_ext=True)
                        if e:
                            edits.append((e, ts))
                    p = _norm(raw, cwd)
                    if p:
                        touches.append((p, 'claude:' + sid, op, ts, model or ''))
            for a, b in _lines_with(mm, start, b'"pr-link"'):
                if b > end:
                    break
                j = U.loads(mm[a:b])
                if j and j.get('type') == 'pr-link' and isinstance(j.get('prUrl'), str):
                    prs.append((j['prUrl'], 'claude:' + sid, _ts(j.get('timestamp'))))
        finally:
            mm.close()
    return touches, prs, end


def _patch_text(p):
    s = p.get('input') if isinstance(p.get('input'), str) else p.get('arguments')
    if not isinstance(s, str):
        return ''
    if s.lstrip().startswith('{'):
        try:
            j = json.loads(s)
        except ValueError:
            return s
        vals = []
        for v in (j.values() if isinstance(j, dict) else []):
            if isinstance(v, str):
                vals.append(v)
            elif isinstance(v, list):
                vals += [x for x in v if isinstance(x, str)]
        return '\n'.join(vals)
    return s


def scan_codex(f, start, meta, edits=None):
    """apply_patch paths from a Codex rollout (custom_tool_call / function_call inputs only). `edits` (a list) gets
    (path, ts) of every patched file, whatever its type."""
    from .discover import codex as CX
    touches = []
    if not meta.get('session'):
        m = CX._meta(f) or {}
        meta.update(session=m.get('id') or '', parent=m.get('parent_thread_id') or '', cwd=m.get('cwd') or '',
                    model=m.get('model') or '')
    sid = meta.get('session')
    with open(f, 'rb') as fh:
        try:
            mm = mmap.mmap(fh.fileno(), 0, access=mmap.ACCESS_READ)
        except ValueError:
            return touches, 0
        try:
            end = mm.rfind(b'\n') + 1
            if not sid:
                return touches, end
            if not meta.get('model'):
                for a, b in _lines_with(mm, 0, b'"turn_context"'):
                    j = U.loads(mm[a:b]) or {}
                    p = j.get('payload') if isinstance(j.get('payload'), dict) else {}
                    if p.get('model'):
                        meta['model'] = p['model']
                        break
            for a, b in _lines_with(mm, start, b'*** Begin Patch'):
                if b > end:
                    break
                line = mm[a:b]
                if b'"response_item"' not in line[:200]:
                    continue
                j = U.loads(line)
                p = (j or {}).get('payload') if isinstance((j or {}).get('payload'), dict) else {}
                if p.get('type') not in ('custom_tool_call', 'function_call'):
                    continue
                cwd = meta.get('cwd') or ''
                k = mm.rfind(b'"turn_context"', 0, a)
                if k >= 0:
                    ta = mm.rfind(b'\n', 0, k) + 1
                    tb = mm.find(b'\n', k)
                    tj = U.loads(mm[ta:tb if tb >= 0 else len(mm)]) or {}
                    tp = tj.get('payload') if isinstance(tj.get('payload'), dict) else {}
                    cwd = tp.get('cwd') or cwd
                ts = _ts(j.get('timestamp'))
                for raw in PATCH_RX.findall(_patch_text(p)):
                    if edits is not None:
                        e = _norm(raw, cwd, any_ext=True)
                        if e:
                            edits.append((e, ts))
                    path = _norm(raw, cwd)
                    if path:
                        touches.append((path, 'codex:' + sid, 'write', ts, meta.get('model') or ''))
        finally:
            mm.close()
    return touches, end


def transcript_files(cfg):
    croot = U.path(cfg, 'claude_projects', '~/.claude/projects')
    out = [(f, 'claude', croot) for f in glob.glob(os.path.join(croot, '*', '*.jsonl'))]
    out += [(f, 'claude', croot) for f in glob.glob(os.path.join(croot, '*', '*', 'subagents', '**', '*.jsonl'),
                                                     recursive=True)]
    xroot = U.path(cfg, 'codex_sessions', '~/.codex/sessions')
    out += [(f, 'codex', xroot) for f in glob.glob(os.path.join(xroot, '*', '*', '*', 'rollout-*.jsonl'))]
    return out


TOUCH_UPSERT = ('INSERT INTO doc_touch(path, session, op, first_ts, last_ts, model) VALUES (?,?,?,?,?,?) '
                'ON CONFLICT(path, session, op) DO UPDATE SET '
                'model=CASE WHEN excluded.first_ts < doc_touch.first_ts THEN excluded.model ELSE doc_touch.model END, '
                'first_ts=MIN(doc_touch.first_ts, excluded.first_ts), last_ts=MAX(doc_touch.last_ts, excluded.last_ts)')


def scan_transcripts(cfg, store):
    """Incremental: a file whose (size, mtime) did not change is skipped; a grown one is read from its stored
    offset; a shrunk one from the start. Returns {'files', 'scanned', 'bytes', 'touches'}."""
    prev = {r['file']: r for r in store.db.execute('SELECT file, size, mtime, offset, meta FROM transcript_scan')}
    stats = {'files': 0, 'scanned': 0, 'bytes': 0, 'touches': 0, 'edits': 0}
    repo_cache, known = {}, _known_repos(cfg, store)
    for f, kind, root in transcript_files(cfg):
        stats['files'] += 1
        try:
            st = os.stat(f)
        except OSError:
            continue
        row = prev.get(f)
        if row and row['size'] == st.st_size and row['mtime'] == st.st_mtime:
            continue
        start = row['offset'] if row and (row['offset'] or 0) <= st.st_size else 0
        try:
            meta = json.loads(row['meta']) if row and start else {}
        except ValueError:
            meta, start = {}, 0
        try:
            edits = []
            if kind == 'claude':
                sid = claude_session_of(f, root)
                meta['session'] = sid
                touches, prs, end = scan_claude(f, start, sid, meta, edits)
                sess = 'claude:' + sid
            else:
                touches, end = scan_codex(f, start, meta, edits)
                prs = []
                sess = 'codex:' + (meta.get('session') or '')
        except (OSError, ValueError):
            continue
        stats['scanned'] += 1
        stats['bytes'] += max(0, st.st_size - start)
        stats['touches'] += len(touches)
        stats['edits'] += len(edits)
        per_repo = {}
        if sess.partition(':')[2]:
            from .spaces import repo_of_file
            for path, ts in edits:
                repo = repo_of_file(path, repo_cache, known)
                if repo:
                    known.setdefault(os.path.basename(repo), repo)
                    n, last = per_repo.get(repo, (0, 0.0))
                    per_repo[repo] = (n + 1, max(last, ts or 0.0))
        with store.tx() as db:
            if not start:
                db.execute('DELETE FROM edit_file WHERE file=?', (f,))
            for repo, (n, last) in per_repo.items():
                db.execute('INSERT INTO edit_file(file, session, repo, n, last_ts) VALUES (?,?,?,?,?) '
                           'ON CONFLICT(file, session, repo) DO UPDATE SET n=edit_file.n + excluded.n, '
                           'last_ts=MAX(edit_file.last_ts, excluded.last_ts)', (f, sess, repo, n, last))
            for t in touches:
                db.execute(TOUCH_UPSERT, (t[0], t[1], t[2], t[3], t[3], t[4]))
            for url, sess, ts in prs:
                db.execute('INSERT INTO pr_link(url, session, ts) VALUES (?,?,?) ON CONFLICT(url, session) DO UPDATE '
                           'SET ts=MIN(pr_link.ts, excluded.ts)', (url, sess, ts))
            db.execute('INSERT INTO transcript_scan(file, size, mtime, offset, meta) VALUES (?,?,?,?,?) '
                       'ON CONFLICT(file) DO UPDATE SET size=excluded.size, mtime=excluded.mtime, '
                       'offset=excluded.offset, meta=excluded.meta',
                       (f, st.st_size, st.st_mtime, end, json.dumps({**meta, 'kind': kind}, ensure_ascii=False)))
    return stats


def _known_repos(cfg, store):
    """{basename: main checkout} of the repos edits were found in before, plus the configured spaces' plain paths:
    a file in a removed worktree is matched to one of these by name (agent_hub.spaces.repo_of_file)."""
    from .spaces import configured
    out = {}
    for s in configured(cfg):
        for g in s['repos']:
            if not any(c in g for c in '*?['):
                p = os.path.normpath(os.path.expanduser(g))
                out.setdefault(os.path.basename(p), p)
    for (repo,) in store.db.execute('SELECT DISTINCT repo FROM edit_file'):
        out.setdefault(os.path.basename(repo), repo)
    return out


def session_edits(cfg, store, desk, alias):
    """session_edit (board session key, repo, n, last_ts) rebuilt from edit_file through the session resolver."""
    resolve = session_resolver(cfg, store, desk, alias)
    agg, cache = {}, {}
    for r in store.db.execute('SELECT session, repo, SUM(n) AS n, MAX(last_ts) AS last_ts FROM edit_file '
                              'GROUP BY session, repo'):
        raw = r['session']
        if raw not in cache:
            cache[raw] = resolve(raw)['key']
        k = (cache[raw], r['repo'])
        n, last = agg.get(k, (0, 0.0))
        agg[k] = (n + int(r['n'] or 0), max(last, r['last_ts'] or 0.0))
    with store.tx() as db:
        db.execute('DELETE FROM session_edit')
        db.executemany('INSERT INTO session_edit(key, repo, n, last_ts) VALUES (?,?,?,?)',
                       [(k, repo, n, last) for (k, repo), (n, last) in agg.items()])
    return len(agg)


# ---------------------------------------------------------------- sessions -> board keys

def session_resolver(cfg, store, desk=None, alias=None):
    """fn(raw session 'claude:<uuid>' | 'codex:<id>', model) -> {'key', 'source', 'title', 'model'}."""
    if desk is None or alias is None:
        desk, alias = desktop_sessions(cfg)
    metas = {}
    for f, meta in store.db.execute('SELECT file, meta FROM transcript_scan'):
        try:
            m = json.loads(meta or '{}')
        except ValueError:
            continue
        if m.get('session'):
            k = (m.get('kind') or 'claude', m['session'])
            if k not in metas or f.endswith(m['session'] + '.jsonl'):     # a session's own file beats its subagents'
                metas[k] = (f, m)
    runs = {}
    try:
        for rid, sid in store.db.execute("SELECT id, session_id FROM run WHERE session_id IS NOT NULL AND session_id!=''"):
            runs[sid] = rid
    except Exception:
        pass
    titles = {}

    def cli_title(sid):
        if sid not in titles:
            f = (metas.get(('claude', sid)) or (None, {}))[0]
            t = ''
            if f and f.endswith(sid + '.jsonl'):
                try:
                    from .discover.claude_cli import transcript_meta
                    mt = transcript_meta(f, cfg)
                    t = mt.get('title') or mt.get('agent_name') or ''
                except Exception:
                    t = ''
            cwd = (metas.get(('claude', sid)) or (None, {}))[1].get('cwd') or ''
            titles[sid] = t or (os.path.basename(cwd.rstrip('/')) if cwd else '') or sid[:8]
        return titles[sid]

    def codex_top(tid):
        seen = set()
        while tid not in seen:
            seen.add(tid)
            m = (metas.get(('codex', tid)) or (None, {}))[1]
            if not m.get('parent') or ('codex', m['parent']) not in metas:
                return tid, m
            tid = m['parent']
        return tid, (metas.get(('codex', tid)) or (None, {}))[1]

    def resolve(raw, model=''):
        kind, _, sid = (raw or '').partition(':')
        if kind == 'claude':
            if sid in runs:
                return {'key': 'hub-run:' + runs[sid], 'source': 'hub-run', 'title': cli_title(sid),
                        'model': U.model_name(model)}
            loc = alias.get(sid)
            if loc:
                d = desk.get(loc) or {}
                return {'key': 'desktop:' + loc, 'source': 'desktop', 'title': d.get('title') or '',
                        'model': U.model_name(d.get('model') or model)}
            return {'key': 'claude-cli:' + sid, 'source': 'claude-cli', 'title': cli_title(sid),
                    'model': U.model_name(model)}
        if kind == 'codex':
            top, m = codex_top(sid)
            base = os.path.basename((m.get('cwd') or '').rstrip('/')) or 'Codex'
            return {'key': 'codex:' + top, 'source': 'codex', 'title': f'Codex · {base}',
                    'model': model or m.get('model') or ''}
        return {'key': raw, 'source': kind, 'title': sid, 'model': model}
    return resolve


# ---------------------------------------------------------------- files

def _read_head(f):
    with open(f, 'rb') as fh:
        return fh.read(READ_CAP).decode('utf-8', errors='replace')


def _hash(f):
    h = hashlib.sha1()
    with open(f, 'rb') as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def _progress_title(d):
    j = U.read_json(os.path.join(d, 'config.json'))
    t = j.get('title') if isinstance(j, dict) else ''
    return t if isinstance(t, str) and t.strip() else ''


def scan_files(cfg, store, roots, now, texts=None):
    """Walk the roots, (re)read changed files, drop vanished ones. Returns {'files', 'read', 'gone'}. texts (a dict),
    when given, gets {id: plain text} of every file read, for sync_fts; the text itself is not stored."""
    prefixes = (cfg or {}).get('ticket_prefixes') or []
    from .grouping import extract_tickets
    old = {r['path']: r for r in store.db.execute('SELECT id, path, root, size, mtime, hash, title, type FROM doc_found')}
    seen, count, read = set(), 0, 0
    rows = []
    for root in roots:
        rp = root['path']
        for f in walk(rp):
            if f in seen or count >= MAX_FILES:
                continue
            try:
                st = os.stat(f)
            except OSError:
                continue
            if not os.path.isfile(f):
                continue
            seen.add(f)
            count += 1
            rel = os.path.relpath(f, rp)
            match = os.path.basename(rp) + '/' + rel
            in_progress = root['kind'] == 'progress' or os.path.isfile(os.path.join(os.path.dirname(f), 'progress.jsonl'))
            typ = classify(match, in_progress)
            o = old.get(f)
            if o and o['size'] == st.st_size and o['mtime'] == st.st_mtime and o['root'] == rp:
                rows.append(('keep', f, typ, o))
                continue
            fmt = fmt_of(f)
            try:
                raw = _read_head(f)
                h = _hash(f)
            except OSError:
                continue
            read += 1
            title, text = title_and_text(f, raw, fmt)
            if in_progress and os.path.basename(f).lower() == 'index.html':
                title = _progress_title(os.path.dirname(f)) or os.path.basename(os.path.dirname(f).rstrip('/'))
                if title in ('.live-progress', 'progress'):
                    title = os.path.basename(os.path.dirname(os.path.dirname(f)))
            keys = extract_tickets(match + ' ' + title, prefixes)
            repo = git_repo(os.path.dirname(f)) or ''
            rows.append(('new', f, typ, {'id': doc_id(f), 'path': f, 'root': rp, 'rel': rel, 'title': title, 'type': typ,
                                         'fmt': fmt, 'size': st.st_size, 'mtime': st.st_mtime, 'hash': h, 'repo': repo,
                                         'keys': json.dumps(keys)}))
            if texts is not None:
                texts[doc_id(f)] = text
    gone = [p for p in old if p not in seen]
    with store.tx() as db:
        for kind, f, typ, r in rows:
            if kind == 'keep':
                db.execute('UPDATE doc_found SET last_seen=?, type=? WHERE path=?', (now, typ, f))
                continue
            db.execute('INSERT INTO doc_found(id, path, root, rel, title, type, fmt, size, mtime, hash, repo, keys, '
                       'first_seen, last_seen) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(path) DO UPDATE SET '
                       'root=excluded.root, rel=excluded.rel, title=excluded.title, type=excluded.type, fmt=excluded.fmt, '
                       'size=excluded.size, mtime=excluded.mtime, hash=excluded.hash, repo=excluded.repo, '
                       'keys=excluded.keys, text=NULL, last_seen=excluded.last_seen',
                       (r['id'], f, r['root'], r['rel'], r['title'], r['type'], r['fmt'], r['size'], r['mtime'], r['hash'],
                        r['repo'], r['keys'], now, now))
        fts = _has_doc_fts(db)
        for p in gone:
            row = old[p]
            db.execute('DELETE FROM doc_found WHERE path=?', (p,))
            if fts:
                _fts_delete(db, row['id'])
    return {'files': count, 'read': read, 'gone': len(gone)}


def _has_doc_fts(db):
    return db.execute("SELECT 1 FROM sqlite_master WHERE name='doc_fts'").fetchone() is not None


def _fts_delete(db, did):
    r = db.execute('SELECT n FROM doc_fts_key WHERE id=?', (did,)).fetchone()
    if r:
        db.execute('DELETE FROM doc_fts WHERE rowid=?', (r[0],))
        db.execute('DELETE FROM doc_fts_key WHERE n=?', (r[0],))


def found_text(path, fmt=None):
    """Plain text of a found doc as the index sees it (first READ_CAP bytes, TEXT_CAP characters); '' when the file
    cannot be read. Read on demand: the text is not stored (store v8)."""
    try:
        raw = _read_head(path)
    except OSError:
        return ''
    return title_and_text(path, raw, fmt or fmt_of(path))[1]


def fold_duplicates(store):
    """Same content hash -> one doc: the copy with the oldest mtime (then the shortest path) stays; the others point
    at it (dup_of). A progress dir's index.html is never folded."""
    rows = store.db.execute('SELECT id, path, hash, mtime, type, dup_of FROM doc_found').fetchall()
    groups = {}
    for r in rows:
        if r['type'] == 'progress' and os.path.basename(r['path']).lower() == 'index.html':
            continue
        groups.setdefault(r['hash'], []).append(r)
    want = {r['id']: None for r in rows}
    for g in groups.values():
        if len(g) < 2:
            continue
        keep = min(g, key=lambda r: (r['mtime'] or 0, len(r['path']), r['path']))
        for r in g:
            if r['id'] != keep['id']:
                want[r['id']] = keep['id']
    with store.tx() as db:
        for r in rows:
            if r['dup_of'] != want[r['id']]:
                db.execute('UPDATE doc_found SET dup_of=? WHERE id=?', (want[r['id']], r['id']))
    return sum(1 for v in want.values() if v)


def main_checkout_path(p, cache=None):
    """The same file in the main checkout when p lies in a linked git worktree (.claude/worktrees/<name>/ copies
    included, even after the worktree was removed), else None."""
    if '/.claude/worktrees/' in p:
        head, rest = p.split('/.claude/worktrees/', 1)
        rest = rest.split('/', 1)[1] if '/' in rest else ''
        return os.path.join(head, rest) if rest else None
    cache = {} if cache is None else cache
    d = os.path.dirname(p)
    seen = []
    for _ in range(12):
        if d in cache:
            hit = cache[d]
            break
        seen.append(d)
        g = os.path.join(d, '.git')
        if os.path.isdir(g):
            hit = None
            break
        if os.path.isfile(g):
            main = git_repo(d)
            hit = (d, main) if main and main != d else None
            break
        parent = os.path.dirname(d)
        if parent == d:
            hit = None
            break
        d = parent
    else:
        hit = None
    for x in seen:
        cache[x] = hit
    if not hit:
        return None
    return os.path.join(hit[1], os.path.relpath(p, hit[0]))


def attribute(cfg, store, desk, alias):
    """Author (earliest write), writers and readers (board session keys) of every doc, its copies' paths included."""
    resolve = session_resolver(cfg, store, desk, alias)
    rows = store.db.execute('SELECT id, path, dup_of FROM doc_found').fetchall()
    paths = {}
    for r in rows:
        paths.setdefault(r['dup_of'] or r['id'], []).append(r['path'])
    touches = {}
    wt_cache = {}
    for t in store.db.execute('SELECT path, session, op, first_ts, last_ts, model FROM doc_touch'):
        touches.setdefault(t['path'], []).append(t)
        main = main_checkout_path(t['path'], wt_cache)     # written in a worktree, merged into the main checkout
        if main and main != t['path']:
            touches.setdefault(main, []).append(t)
    cache = {}

    def res(raw, model):
        k = (raw, model)
        if k not in cache:
            cache[k] = resolve(raw, model)
        return cache[k]
    found = 0
    with store.tx() as db:
        for r in rows:
            if r['dup_of']:
                continue
            ts = [t for p in paths.get(r['id'], []) for t in touches.get(p, [])]
            writes = sorted((t for t in ts if t['op'] == 'write'), key=lambda t: t['first_ts'] or 0)
            reads = sorted((t for t in ts if t['op'] == 'read'), key=lambda t: t['first_ts'] or 0)
            a = res(writes[0]['session'], writes[0]['model']) if writes else None
            writers = list(dict.fromkeys(res(t['session'], t['model'])['key'] for t in writes))
            readers = list(dict.fromkeys(res(t['session'], t['model'])['key'] for t in reads))
            found += bool(a)
            db.execute('UPDATE doc_found SET author_session=?, author_source=?, author_title=?, author_model=?, '
                       'author_ts=?, writers=?, readers=? WHERE id=?',
                       (a['key'] if a else None, a['source'] if a else None, a['title'] if a else None,
                        a['model'] if a else None, writes[0]['first_ts'] if writes else None,
                        json.dumps(writers, ensure_ascii=False), json.dumps(readers, ensure_ascii=False), r['id']))
    return found


def sync_fts(store, texts=None):
    """doc_fts indexes the canonical docs (title, type + path, text); rewritten only for rows that changed. The text
    comes from texts ({id: text}, what scan_files just read) or from the file; it is not stored anywhere."""
    if not _has_doc_fts(store.db):
        return 0
    texts = texts or {}
    n = 0
    rows = store.db.execute('SELECT id, path, fmt, rel, root, title, type, hash, dup_of, fts_sig FROM doc_found').fetchall()
    with store.tx() as db:
        for r in rows:
            sig = None if r['dup_of'] else f"{r['hash']}|{r['title']}|{r['type']}|{r['root']}"
            if sig == r['fts_sig']:
                continue
            _fts_delete(db, r['id'])
            if sig:
                sub = f"{tr(TYPE_LABEL.get(r['type'], r['type']))} · {os.path.basename(r['root'] or '')}/{r['rel']}"
                text = texts[r['id']] if r['id'] in texts else found_text(r['path'], r['fmt'])
                k = db.execute('INSERT INTO doc_fts_key(id) VALUES (?)', (r['id'],)).lastrowid
                db.execute('INSERT INTO doc_fts(rowid, title, sub, body) VALUES (?,?,?,?)',
                           (k, r['title'] or '', sub, text or ''))
            db.execute('UPDATE doc_found SET fts_sig=? WHERE id=?', (sig, r['id']))
            n += 1
    return n


# ---------------------------------------------------------------- refresh

_lock = threading.Lock()
_running = set()
_last = {}


def refresh(cfg, store, now=None):
    """One full pass (synchronous). Returns the stats, also kept in config_kv 'docs.scan'."""
    t0 = time.time()
    now = now or t0
    desk, alias = desktop_sessions(cfg)
    st = scan_transcripts(cfg, store)
    t1 = time.time()
    roots = resolve_roots(cfg, store, desk)
    texts = {}
    fs = scan_files(cfg, store, roots, now, texts)
    dups = fold_duplicates(store)
    authored = attribute(cfg, store, desk, alias)
    edited = session_edits(cfg, store, desk, alias)
    fts = sync_fts(store, texts)
    texts.clear()
    docs = store.db.execute('SELECT COUNT(*) FROM doc_found WHERE dup_of IS NULL').fetchone()[0]
    stats = {'at': now, 'took_s': round(time.time() - t0, 3), 'transcripts_s': round(t1 - t0, 3),
             'transcripts': st, 'files': fs, 'duplicates': dups, 'docs': docs, 'authored': authored,
             'fts_updated': fts, 'roots': len(roots), 'session_repos': edited, 'error': ''}
    store.kv_set('docs.roots_resolved', roots)
    store.kv_set('docs.scan', stats)
    with _lock:
        _last[store.path] = time.time()
    return stats


def maybe_refresh(cfg, store, force=False):
    """Start a background pass when the last one is older than REFRESH_S and none runs. Never blocks."""
    key = store.path
    with _lock:
        if key in _running or (not force and time.time() - _last.get(key, 0) < REFRESH_S):
            return False
        _running.add(key)
        _last[key] = time.time()

    def run():
        try:
            refresh(cfg, store)
        except Exception as e:                     # recorded, the next pass tries again
            try:
                prev = store.kv_get('docs.scan', {}) or {}
                store.kv_set('docs.scan', {**prev, 'error': f'{type(e).__name__}: {e}'[:300]})
            except Exception:
                pass
        finally:
            with _lock:
                _running.discard(key)
            store.close()
    threading.Thread(target=run, daemon=True, name='docs-scan').start()
    return True


def scanning(store):
    with _lock:
        return store.path in _running


def allowed_roots(cfg, store):
    """Real paths a discovered doc may be served from: the last resolved roots whose token is still configured,
    plus configured plain dirs."""
    toks = configured_roots(cfg)
    out = [r['path'] for r in (store.kv_get('docs.roots_resolved', []) or []) if r.get('token') in toks]
    for t in toks:
        if not t.startswith('@'):
            p = os.path.realpath(os.path.expanduser(t))
            if os.path.isdir(p) and p not in out and p not in ('/', os.path.realpath(U.HOME)):
                out.append(p)
    return out

