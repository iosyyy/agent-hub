"""Docs space read side (design D1): the tree, one doc, the blog, the content-port pages of discovered docs, and the
docs.roots setting. Discovery itself is agent_hub.doc_scan (a background pass); nothing here scans or calls a model.

Requirement of a doc, first match wins (docs/design-d1.md "Data"). Only strong evidence attaches a doc:
  1. a link made by hand or by an agent's add_doc (doc_link: project:<id> | issue:<id> -> its project | 'inbox' ->
     no requirement). Always wins.
  2. a whitelisted ticket key in the path or title, when that requirement exists (p_<KEY>)
  3. a conversation of the requirement wrote it AND the file lives in a repo of the requirement's project (space);
     a file outside every repo (a report under ~/.claude/reports) goes with the conversation that wrote it first
  4. no requirement: listed under its space
A requirement's conversations work for days and touch files everywhere; that a file sits in a folder they ran in, or
that they wrote it in another project's repo, says nothing about the requirement.

Space of a doc: its requirement's when it has one; else the project of the repo (or folder) it lives in; for a file
outside every repo, the project of the task whose conversation wrote it; else Other.
"Referenced by N tasks" = tasks whose sessions read the file (Read tool calls) or that it is linked to by hand.
"""
from __future__ import annotations

import html
import json
import os
import re
import subprocess
import threading
import time

from . import doc_scan as S
from . import docs as D
from . import locale_zh_matchers as ZHM
from .discover import _util as U
from .i18n import tr

COPIED_TYPE = {'design': 'design', 'spec': 'spec', 'report': 'report', 'note': 'report'}
SIBLINGS = 20
HISTORY_N = 20
BLOG_DAYS = 7


# ---------------------------------------------------------------- context from the board and the store

class Ctx:
    def __init__(self, cfg, store, board):
        self.cfg, self.store = cfg, store
        board = board or {}
        self.projects, self.order = {}, []
        for p in board.get('projects') or []:
            self.projects[p['id']] = {'id': p['id'], 'key': p.get('key') or '', 'title': p.get('title') or p['id'],
                                      'color': p.get('color') or '', 'archived': bool(p.get('archived')),
                                      'space': p.get('space') or ''}
            self.order.append(p['id'])
        from .grouping import color_for
        for pid, pm in store.project_manual().items():
            if pid not in self.projects:
                self.projects[pid] = {'id': pid, 'key': pm.get('key') or '',
                                      'title': pm.get('title') or pm.get('auto_title') or pid,
                                      'color': color_for(pid), 'archived': bool(pm.get('archived'))}
        from .today import task_key
        self.issues, self.task_keys = {}, {}
        for r in store.db.execute('SELECT id, title, title_manual, project_id, project_manual, column_derived, '
                                  'column_manual FROM issue'):
            pm = r['project_manual']
            pid = (pm or None) if pm is not None else r['project_id']
            self.issues[r['id']] = {'id': r['id'], 'title': r['title_manual'] or r['title'] or r['id'],
                                    'column': r['column_manual'] or r['column_derived'] or '', 'project_id': pid}
        self.session_issue = {k: w['issue_id'] for k, w in store.workspaces().items() if w.get('issue_id')}
        for i in board.get('issues') or []:
            self.issues[i['id']] = {'id': i['id'], 'title': i.get('title') or i['id'], 'column': i.get('column') or '',
                                    'project_id': i.get('project_id'), 'space': i.get('space')}
            self.task_keys[i['id']] = task_key(i)
            for w in i.get('workspaces') or []:
                self.session_issue[f"{w.get('source')}:{w.get('native_id')}"] = i['id']
        from .spaces import Mapper
        self.mapper = Mapper(cfg, store)
        self.spaces = {s['key']: s for s in board.get('spaces') or []}
        links = {}
        for ln in store.doc_links():
            links.setdefault(ln['doc_id'], []).append(ln['target'])
        dup = {r['id']: r['dup_of'] for r in store.db.execute('SELECT id, dup_of FROM doc_found WHERE dup_of IS NOT NULL')}
        self.links = {}
        for did, ts in links.items():
            self.links.setdefault(dup.get(did, did), []).extend(ts)

    def issue_of_session(self, key):
        if key in self.session_issue:
            return self.session_issue[key]
        _, _, nid = (key or '').partition(':')
        for k, iid in self.session_issue.items():
            if k.endswith(':' + nid) and nid:
                return iid
        return None

    def requirement(self, doc_id, keys=(), author=None, writers=(), repo=None):
        """(project_id or None, how, evidence). author / writers: board session keys that wrote the file (the first
        writer first); repo: the main checkout the file lives in ('' / None for a file outside every repo)."""
        for t in self.links.get(doc_id, []):
            if t == 'inbox':
                return None, 'manual', tr('set to no requirement by hand')
            if t.startswith('project:'):
                return t[8:], 'manual', tr('linked to the requirement by hand')
            if t.startswith('issue:'):
                it = self.issues.get(t[6:]) or {}
                return it.get('project_id'), 'manual', tr('linked to task "{v0}" by hand', v0=it.get('title') or t[6:])
            if t.startswith('session:'):
                iid = self.issue_of_session(t[8:])
                if iid:
                    return (self.issues.get(iid) or {}).get('project_id'), 'manual', tr('linked to the conversation by hand')
        for k in keys or ():
            pid = 'p_' + k
            if pid in self.projects:
                return pid, 'ticket', tr('ticket {k}', k=k)
        home = self.mapper.key(repo) if repo else None
        if home:
            seen = set()
            for key in [author, *(writers or ())]:
                if not key or key in seen:
                    continue
                seen.add(key)
                iid = self.issue_of_session(key)
                pid = (self.issues.get(iid) or {}).get('project_id') if iid else None
                if pid and (self.projects.get(pid) or {}).get('space') == home:
                    return pid, 'author', tr("written by this requirement's conversation, in a repo of its project")
        elif not repo and author:
            iid = self.issue_of_session(author)
            pid = (self.issues.get(iid) or {}).get('project_id') if iid else None
            if pid:
                return pid, 'author', tr("written by this requirement's conversation")
        return None, None, ''

    def space(self, pid, repo=None, author=None, path=None):
        """A doc's space: its requirement's when it has one; else where the file lives (its repo's project, or a
        project that names its folder); for a file outside every repo, the space of the task whose conversation
        wrote it (a meeting note under ~/.claude/reports); else MISC."""
        from .spaces import MISC
        k = (self.projects.get(pid) or {}).get('space') if pid else None
        if not k and repo:
            k = self.mapper.key(repo)
        if not k and path:
            k = self.mapper.folder_key(os.path.dirname(path))
        if not k and author:
            iid = self.issue_of_session(author)
            k = (self.issues.get(iid) or {}).get('space') if iid else None
        return k or MISC['key']

    def ref_issues(self, doc_id, readers=(), writers=()):
        """[(issue id, how)] — manual issue links, sessions that read it, sessions that wrote it (not counted)."""
        out = {}
        for t in self.links.get(doc_id, []):
            if t.startswith('issue:') and t[6:] in self.issues:
                out.setdefault(t[6:], 'linked')
        for k in readers:
            iid = self.issue_of_session(k)
            if iid:
                out.setdefault(iid, 'read')
        for k in writers:
            iid = self.issue_of_session(k)
            if iid:
                out.setdefault(iid, 'wrote')
        return list(out.items())

    def task(self, doc_id, author=None):
        """{id, key} of the board's task a doc belongs to: linked by hand (or by its agent), else the task whose
        conversation wrote it first; None without one."""
        linked = [t[6:] for t in self.links.get(doc_id, []) if t.startswith('issue:')]
        for iid in [*linked, self.issue_of_session(author) if author else None]:
            if iid in self.task_keys:
                return {'id': iid, 'key': self.task_keys[iid]}
        return None


def _json_list(s):
    try:
        v = json.loads(s or '[]')
        return v if isinstance(v, list) else []
    except ValueError:
        return []


def _author(row):
    if row.get('author_session'):
        return {'name': row.get('author_model') or 'agent', 'model': row.get('author_model') or '',
                'session_title': row.get('author_title') or '', 'session_id': row['author_session'],
                'source': row.get('author_source') or '', 'at': row.get('author_ts')}
    return {'name': tr('you'), 'model': '', 'session_title': '', 'session_id': '', 'source': '', 'at': None}


def found_item(row, ctx, cfg):
    readers, writers = _json_list(row.get('readers')), _json_list(row.get('writers'))
    pid, how, ev = ctx.requirement(row['id'], _json_list(row.get('keys')), row.get('author_session'), writers,
                                   row.get('repo'))
    refs = ctx.ref_issues(row['id'], readers, writers)
    return {'id': row['id'], 'title': row.get('title') or os.path.basename(row['path']), 'type': row['type'],
            'type_label': tr(S.TYPE_LABEL.get(row['type'], row['type'])), 'source': 'found', 'path': row['path'],
            'rel': row.get('rel') or '', 'root': row.get('root') or '', 'format': row.get('fmt') or '',
            'date': row.get('mtime') or 0, 'url': D.doc_url(row['id'], cfg), 'author': _author(row),
            'project_id': pid, 'requirement': {'how': how, 'evidence': ev},
            'space': ctx.space(pid, row.get('repo'), row.get('author_session'), row['path']),
            'task': ctx.task(row['id'], row.get('author_session')),
            'ref_count': sum(1 for _, h in refs if h != 'wrote')}


def copied_item(d, ctx, cfg):
    pid, how, ev = ctx.requirement(d['id'])
    refs = ctx.ref_issues(d['id'])
    typ = COPIED_TYPE.get(d.get('kind'), 'report')
    return {'id': d['id'], 'title': d.get('title') or d['id'], 'type': typ, 'type_label': tr(S.TYPE_LABEL[typ]),
            'source': 'copied', 'path': '', 'rel': d.get('path') or '', 'root': '', 'format': d.get('format') or '',
            'date': d.get('created_at') or 0, 'url': D.doc_url(d['id'], cfg),
            'author': {'name': tr('you'), 'model': '', 'session_title': '', 'session_id': '', 'source': '', 'at': None},
            'project_id': pid, 'requirement': {'how': how, 'evidence': ev}, 'space': ctx.space(pid),
            'task': ctx.task(d['id']),
            'ref_count': sum(1 for _, h in refs if h != 'wrote')}


FOUND_COLS = ('id, path, root, rel, title, type, fmt, size, mtime, hash, repo, keys, author_session, author_source, '
              'author_title, author_model, author_ts, writers, readers, dup_of')


def all_items(cfg, store, ctx):
    rows = [dict(r) for r in store.db.execute(f'SELECT {FOUND_COLS} FROM doc_found WHERE dup_of IS NULL')]
    return [found_item(r, ctx, cfg) for r in rows] + [copied_item(d, ctx, cfg) for d in store.docs()]


def scan_state(store):
    s = store.kv_get('docs.scan', {}) or {}
    return {'at': s.get('at'), 'took_s': s.get('took_s'), 'docs': s.get('docs'), 'error': s.get('error') or '',
            'scanning': S.scanning(store)}


def types_json():
    return [{'id': t[0], 'label': tr(t[1]), 'bg': t[2], 'fg': t[3]} for t in S.TYPES]


# ---------------------------------------------------------------- GET /api/v2/docs

def tree(cfg, store, board):
    ctx = Ctx(cfg, store, board)
    items = all_items(cfg, store, ctx)
    groups = {}
    for it in items:
        # a requirement is one group (its space); docs with no requirement are one group per space
        groups.setdefault((it['project_id'], it['space'] if it['project_id'] is None else None), []).append(it)
    pids = {g[0] for g in groups}
    order = [p for p in ctx.order if p in pids] + sorted(p for p in pids if p and p not in ctx.order)
    keys = [(p, None) for p in order] + sorted((g for g in groups if g[0] is None), key=lambda g: g[1] or '')
    ctx.mapper.save()
    out = []
    for gk in keys:
        pid = gk[0]
        docs = sorted(groups[gk], key=lambda d: -(d['date'] or 0))
        p = ctx.projects.get(pid) or {}
        out.append({'project_id': pid, 'key': p.get('key') or '', 'title': p.get('title') or (tr('No requirement') if pid is None else pid),
                    'color': p.get('color') or '', 'count': len(docs), 'docs': docs,
                    'space': gk[1] if pid is None else ctx.space(pid)})
    return {'scan': scan_state(store), 'types': types_json(), 'total': len(items), 'groups': out,
            'spaces': space_list(ctx, out)}


def space_list(ctx, groups):
    """The spaces the tree uses, in the board's order: [{key, name, color, count}]."""
    from .spaces import MISC
    info = ctx.mapper.info()
    cnt = {}
    for g in groups:
        cnt[g['space']] = cnt.get(g['space'], 0) + g['count']
    order = [s for s in ctx.spaces if s in cnt and s != MISC['key']]
    order += sorted(k for k in cnt if k not in ctx.spaces and k != MISC['key'])
    order += [MISC['key']] if MISC['key'] in cnt else []
    out = []
    for k in order:
        s = ctx.spaces.get(k) or info.get(k) or {'name': k, 'color': ''}
        out.append({'key': k, 'name': s.get('name') or k, 'color': s.get('color') or '', 'count': cnt[k]})
    return out


# ---------------------------------------------------------------- GET /api/v2/docs/<id>

_RX_REF = re.compile(r'(<img src="|<a href=")([^"]*)"')
_RX_HTML_H = re.compile(r'<h([1-3])([^>]*)>(.*?)</h\1\s*>', re.I | re.S)
_RX_ID = re.compile(r'\bid\s*=\s*["\']([^"\']+)["\']', re.I)


def rebase(body_html, base):
    """Relative src / href of our own rendered Markdown point at the doc's folder on the content port."""
    def fix(m):
        u = m.group(2)
        if not u or re.match(r'^(https?:|mailto:|#|/)', u, re.I):
            return m.group(0)
        return f'{m.group(1)}{html.escape(base, quote=True)}{u}"'
    return _RX_REF.sub(fix, body_html)


def _read(path, cap=S.READ_CAP):
    with open(path, 'rb') as fh:
        return fh.read(cap).decode('utf-8', errors='replace')


def _drop_title(md, title):
    """The reader shows the title above the byline: a leading '# <title>' line in the body would repeat it."""
    m = re.match(r'\s*#\s+(.+?)\s*#*\s*(\n|$)', md)
    if m and S._clean_title(m.group(1)) == (title or '').strip():
        return md[m.end():]
    return md


def render_body(path, fmt, title, base):
    """(body_html or None, toc). Markdown and text render here (escaped); HTML stays in the sandboxed frame."""
    try:
        raw = _read(path)
    except OSError:
        return None, []
    if fmt == 'md':
        toc = []
        body = D.md_to_html(_drop_title(S.md_body(raw), title), toc)
        return rebase(body, base), toc
    if fmt == 'txt':
        return '<pre class="txt">' + html.escape(raw) + '</pre>', []
    toc = []
    for m in _RX_HTML_H.finditer(raw):
        text = re.sub(r'\s+', ' ', D.strip_tags(m.group(3))).strip()
        if text:
            a = _RX_ID.search(m.group(2))
            toc.append({'level': int(m.group(1)), 'text': text[:120], 'anchor': a.group(1) if a else None})
        if len(toc) >= 60:
            break
    return None, toc


_hist_cache = {}
_hist_lock = threading.Lock()


def history(path, repo, mtime):
    """git log of the file when it is in a repo (newest first), else its mtime."""
    key = (path, mtime)
    with _hist_lock:
        if key in _hist_cache:
            return _hist_cache[key]
    out = []
    if repo and os.path.isdir(repo):
        try:
            r = subprocess.run(['git', '-C', repo, 'log', '-n', str(HISTORY_N), '--follow',
                                '--format=%H%x1f%at%x1f%an%x1f%s', '--', os.path.relpath(path, repo)],
                               capture_output=True, text=True, timeout=5)
            for line in (r.stdout or '').splitlines() if r.returncode == 0 else []:
                parts = line.split('\x1f')
                if len(parts) == 4:
                    out.append({'kind': 'git', 'at': float(parts[1] or 0), 'sha': parts[0][:12], 'who': parts[2],
                                'text': parts[3]})
        except (OSError, subprocess.SubprocessError, ValueError):
            out = []
    if not out:
        out = [{'kind': 'mtime', 'at': mtime or 0, 'sha': '', 'who': '', 'text': tr('last modified')}]
    with _hist_lock:
        if len(_hist_cache) > 500:
            _hist_cache.clear()
        _hist_cache[key] = out
    return out


def detail(did, cfg, store, board):
    """None when there is no such doc."""
    ctx = Ctx(cfg, store, board)
    base = D.doc_url(did, cfg)
    if did.startswith('f_'):
        row = store.found_doc(did)
        if not row:
            return None
        if row.get('dup_of'):
            row = store.found_doc(row['dup_of']) or row
            did, base = row['id'], D.doc_url(row['id'], cfg)
        item = found_item(row, ctx, cfg)
        body, toc = render_body(row['path'], row.get('fmt'), item['title'], base)
        copies = [r['path'] for r in store.db.execute('SELECT path FROM doc_found WHERE dup_of=? ORDER BY path', (did,))]
        hist = history(row['path'], row.get('repo'), row.get('mtime'))
        refs = ctx.ref_issues(did, _json_list(row.get('readers')), _json_list(row.get('writers')))
    else:
        d = store.doc(did)
        if not d:
            return None
        item = copied_item(d, ctx, cfg)
        src = D.entry_file(d, cfg)
        body, toc = (None, [])
        if d.get('format') == 'md' and src:
            md = os.path.join(os.path.dirname(src), 'source.md')
            if os.path.isfile(md):
                body, toc = render_body(md, 'md', item['title'], base)
        copies = []
        hist = [{'kind': 'mtime', 'at': d.get('created_at') or 0, 'sha': '', 'who': '', 'text': tr('added to Agent Hub')}]
        refs = ctx.ref_issues(did)
    linked = [{'id': iid, 'title': (ctx.issues.get(iid) or {}).get('title') or iid,
               'column': (ctx.issues.get(iid) or {}).get('column') or '',
               'project_id': (ctx.issues.get(iid) or {}).get('project_id'), 'how': how} for iid, how in refs]
    siblings = []
    if item['project_id']:
        siblings = [x for x in all_items(cfg, store, ctx) if x['project_id'] == item['project_id'] and x['id'] != did]
        siblings = sorted(siblings, key=lambda x: -(x['date'] or 0))[:SIBLINGS]
    frame = progress_url(item, cfg) or base
    return {'doc': item, 'body_html': body, 'frame_url': frame, 'toc': toc, 'linked_issues': linked,
            'siblings': siblings, 'history': hist, 'copies': copies, 'links': store.doc_links(did),
            'types': types_json()}


# ---------------------------------------------------------------- content port: /d/f_<id>/<rel>

def content(did, rel, cfg, store):
    """('page', html) | ('file', path) | ('error', status, message) for the sandboxed content port."""
    row = store.found_doc(did)
    if not row:
        return ('error', 404, tr('No such doc'))
    roots = S.allowed_roots(cfg, store)
    path = os.path.realpath(row['path'])
    root = next((r for r in sorted(roots, key=len, reverse=True) if S.under(path, r)), None)
    if root is None or not os.path.isfile(path):
        return ('error', 403 if root is None else 404, tr('This file is not in a docs directory') if root is None else tr('The file is gone'))
    if rel:
        f = os.path.realpath(os.path.join(os.path.dirname(path), rel))
        if not S.under(f, root) or f == root:
            return ('error', 403, tr('Only files in the docs directories can be viewed'))
        inner = os.path.relpath(f, root).split(os.sep)
        if any(p.startswith('.') for p in inner):
            return ('error', 403, tr('Only files in the docs directories can be viewed'))
        if os.path.isdir(f):
            f = os.path.join(f, 'index.html')
        if not os.path.isfile(f):
            return ('error', 404, tr('No such file'))
    else:
        f = path
    fmt = S.fmt_of(f)
    if fmt in ('md', 'txt'):
        try:
            raw = _read(f)
        except OSError:
            return ('error', 404, tr("Couldn't read this file"))
        title = row.get('title') if f == path else os.path.basename(f)
        if fmt == 'md':
            body = D.md_to_html(_drop_title(S.md_body(raw), title))
        else:
            body = '<pre class="txt">' + html.escape(raw) + '</pre>'
        return ('page', D.page(title, body))
    return ('file', f)


# ---------------------------------------------------------------- GET /api/v2/blog

CONCL_RX = re.compile(r'(decision|conclusion|outcome|verdict|summary|result|' + ZHM.CONCLUSION_WORDS_RX + ')', re.I)
_BLOCK_TAGS = re.compile(r'<(/?)(p|div|li|ul|ol|h[1-6]|br|tr|table|section|article|blockquote|pre)\b[^>]*>', re.I)


def _plain(s):
    s = re.sub(r'!?\[([^\]]*)\]\([^)]*\)', r'\1', s)
    s = re.sub(r'[*_`]+', '', s)
    return re.sub(r'\s+', ' ', s).strip()


def first_conclusion(raw, fmt, cap=400):
    """The first paragraph (or list item) under a heading that names the decision / conclusion; else the first
    paragraph after the title."""
    if fmt == 'html':
        raw = D._DROP_RX.sub(' ', raw)
        raw = _RX_HTML_H.sub(lambda m: '\n' + '#' * int(m.group(1)) + ' ' + D.strip_tags(m.group(3)) + '\n', raw)
        raw = _BLOCK_TAGS.sub('\n\n', raw)
        raw = html.unescape(D._TAG_RX.sub(' ', raw))
    else:
        raw = S.md_body(raw)
    lines = raw.split('\n')
    heads = [n for n, ln in enumerate(lines) if re.match(r'^\s{0,3}#{1,6}\s', ln)]
    start = next((n + 1 for n in heads if CONCL_RX.search(lines[n])), None)
    if start is None:
        start = heads[0] + 1 if heads and heads[0] < 5 else 0
    block = []
    for ln in lines[start:]:
        s = ln.strip()
        if not s:
            if block:
                break
            continue
        if re.match(r'^#{1,6}\s', s):
            if block:
                break
            continue
        item = re.match(r'^([-*+]|\d{1,3}[.)])\s+(.*)$', s)
        if item:
            if block:
                break
            block.append(item.group(2))
            continue
        if s.startswith('|') or re.match(r'^[-=]{3,}$', s):
            if block:
                break
            continue
        block.append(s)
    text = _plain(' '.join(block))
    return text[:cap - 1] + '…' if len(text) > cap else text


MINUTES_RX = re.compile(r'meeting|minutes|' + ZHM.MINUTES_WORD_RX, re.I)


def is_minutes(item):
    """A meeting minute gets its own blog post: a meeting-minutes doc whose file name says so. Seat answers and briefs in a
    meeting folder are meeting docs by path (the type rule) but are not minutes."""
    name = os.path.basename(item.get('rel') or item.get('path') or '')
    return item.get('type') == 'meeting' and bool(MINUTES_RX.search(name))


def _day(ts):
    return time.strftime('%Y-%m-%d', time.localtime(ts))


def _day_start(day):
    return time.mktime(time.strptime(day, '%Y-%m-%d'))


def _day_title(day, now):
    today = _day(now)
    if day == today:
        return tr('What the agents did today')
    if day == _day(_day_start(today) - 43200):
        return tr('What the agents did yesterday')
    t = time.strptime(day, '%Y-%m-%d')
    return tr('What the agents did on {tm_mday}/{tm_mon}', tm_mon=t.tm_mon, tm_mday=t.tm_mday)


def _pr_label(url):
    parts = (url or '').rstrip('/').split('/')
    return f'{parts[-3]}#{parts[-1]}' if len(parts) >= 7 and parts[-2] == 'pull' else url


def blog(cfg, store, board, before=None, days=BLOG_DAYS, now=None):
    now = now or time.time()
    if before:
        try:
            end = _day_start(before)
        except (ValueError, OverflowError):
            raise ValueError(tr('before must be YYYY-MM-DD')) from None
    else:
        end = _day_start(_day(now)) + 86400 * 1.5
        end = _day_start(_day(end))
    ctx = Ctx(cfg, store, board)
    items = all_items(cfg, store, ctx)
    acts = []                         # (ts, kind, payload)
    for it in items:
        ts = (it['author'].get('at') or it['date']) if it['source'] == 'found' else it['date']
        if ts:
            acts.append((ts, 'doc', it))
    pr_titles = {}
    merged = {}
    for r in store.db.execute('SELECT url, data FROM pr_cache'):
        try:
            d = json.loads(r['data'] or 'null') or {}
        except ValueError:
            d = {}
        if d.get('title'):
            pr_titles[r['url']] = d['title']
        if d.get('state') == 'MERGED' and d.get('updated_at'):
            merged[r['url']] = S._ts(d['updated_at'])
    desk, _ = S.desktop_sessions(cfg)
    for s in desk.values():
        for p in s.get('prs') or []:
            if isinstance(p, dict) and p.get('url') and p.get('mergedSeenAt') and p['url'] not in merged:
                merged[p['url']] = S._ts(p['mergedSeenAt'])
    for url, ts in merged.items():
        acts.append((ts, 'merged', url))
    for r in store.db.execute('SELECT url, MIN(ts) AS ts FROM pr_link GROUP BY url'):
        if r['ts']:
            acts.append((r['ts'], 'opened', r['url']))
    for r in store.db.execute("SELECT id, ts, ref, text FROM event WHERE kind='needs_attention'"):
        acts.append((r['ts'], 'attention', dict(r)))
    acts = [a for a in acts if a[0] < end]
    by_day = {}
    for a in acts:
        by_day.setdefault(_day(a[0]), []).append(a)
    picked = sorted(by_day, reverse=True)[:max(1, min(int(days or BLOG_DAYS), 31))]
    posts = []
    for day in picked:
        lst = sorted(by_day[day], key=lambda a: -a[0])
        docs = [{'id': p['id'], 'title': p['title'], 'type': p['type'], 'type_label': p['type_label'],
                 'author': p['author']['name'], 'session_title': p['author']['session_title'], 'ts': ts,
                 'url': p['url'], 'project_id': p['project_id']} for ts, k, p in lst if k == 'doc']
        opened = [{'url': u, 'label': _pr_label(u), 'title': pr_titles.get(u, ''), 'ts': ts}
                  for ts, k, u in lst if k == 'opened']
        mer = [{'url': u, 'label': _pr_label(u), 'title': pr_titles.get(u, ''), 'ts': ts}
               for ts, k, u in lst if k == 'merged']
        att = [{'id': e['id'], 'text': e['text'] or '', 'ref': e['ref'] or '', 'ts': ts}
               for ts, k, e in lst if k == 'attention']
        bits = [tr('wrote {n_docs} docs', n_docs=len(docs)) if docs else '', tr('opened {n_opened} PRs', n_opened=len(opened)) if opened else '',
                tr('merged {n_mer} PRs', n_mer=len(mer)) if mer else '', tr('needed you {n_att} times', n_att=len(att)) if att else '']
        posts.append({'kind': 'daily', 'id': 'day:' + day, 'date': day, 'ts': _day_start(day),
                      'title': _day_title(day, now), 'summary': ' · '.join(b for b in bits if b),
                      'counts': {'docs': len(docs), 'prs_opened': len(opened), 'prs_merged': len(mer),
                                 'attention': len(att)},
                      'docs': docs[:40], 'prs_opened': opened, 'prs_merged': mer, 'attention': att[:40]})
        for ts, k, p in lst:
            if k != 'doc' or not is_minutes(p):
                continue
            excerpt = ''
            if p['source'] == 'found':
                try:
                    excerpt = first_conclusion(_read(p['path']), p['format'])
                except OSError:
                    excerpt = ''
            posts.append({'kind': 'meeting', 'id': 'meeting:' + p['id'], 'date': day, 'ts': ts, 'title': p['title'],
                          'doc_id': p['id'], 'url': p['url'], 'author': p['author'], 'project_id': p['project_id'],
                          'excerpt': excerpt})
    older = bool(picked) and any(a[0] < _day_start(picked[-1]) for a in acts)
    return {'posts': posts, 'next_before': picked[-1] if older else None}


# ---------------------------------------------------------------- docs.roots setting

def roots_list(cfg, store):
    resolved = store.kv_get('docs.roots_resolved', []) or []
    counts = {}
    for (root,) in store.db.execute('SELECT root FROM doc_found WHERE dup_of IS NULL'):
        counts[root] = counts.get(root, 0) + 1
    out = []
    defaults = set(S.DEFAULT_ROOTS)
    for tok in S.configured_roots(cfg):
        paths = [r['path'] for r in resolved if r.get('token') == tok]
        if tok.startswith('@'):
            kind, label, exists = tok[1:], tr(S.TOKENS.get(tok, tok)), True
        else:
            p = os.path.realpath(os.path.expanduser(tok))
            kind, label, exists = 'path', tok, os.path.isdir(p)
            paths = paths or ([p] if exists else [])
        out.append({'value': tok, 'kind': kind, 'label': label, 'exists': exists, 'default': tok in defaults,
                    'dirs': paths, 'docs': sum(counts.get(p, 0) for p in paths)})
    return {'roots': out, 'defaults': list(S.DEFAULT_ROOTS), 'scan': scan_state(store)}


def _write_roots(cfg, roots):
    from . import settings as ST
    raw = ST.read_user(cfg)
    d = raw.get('docs') if isinstance(raw.get('docs'), dict) else {}
    raw['docs'] = {**d, 'roots': roots}
    ST.write_user(raw, cfg)


def roots_add(cfg, value):
    """value: an absolute dir (or ~/…), or a token @progress / @repos. Returns the new list."""
    if not isinstance(value, str) or not value.strip():
        raise ValueError(tr('Give a directory'))
    value = value.strip()
    cur = S.configured_roots(cfg)
    if value.startswith('@'):
        if value not in S.TOKENS:
            raise ValueError(tr('Only @progress and @repos are known'))
        norm = value
    else:
        p = os.path.expanduser(value)
        if not os.path.isabs(p):
            raise ValueError(tr('Use an absolute path'))
        real = os.path.realpath(p)
        if not os.path.isdir(real):
            raise ValueError(tr('Directory not found'))
        if real in ('/', os.path.realpath(U.HOME)):
            raise ValueError(tr('The root or the whole home directory cannot be a docs directory'))
        norm = os.path.normpath(p)
        if any(not c.startswith('@') and os.path.realpath(os.path.expanduser(c)) == real for c in cur):
            raise ValueError(tr('This directory is already in the list'))
    if norm in cur:
        raise ValueError(tr('This directory is already in the list'))
    roots = cur + [norm]
    _write_roots(cfg, roots)
    return roots


def roots_remove(cfg, value):
    cur = S.configured_roots(cfg)
    if value not in cur:
        raise LookupError(tr('That entry is not in the list'))
    roots = [c for c in cur if c != value]
    _write_roots(cfg, roots)
    return roots


def progress_url(item, cfg):
    """A progress page opens at its own /p/<id>/ on the content port, where its progress.jsonl, config.json,
    report.json and shots/ load next to it (under /d/<doc id>/ only index.html is served)."""
    if item.get('type') != 'progress' or not item.get('path'):
        return None
    from . import legacy
    d = os.path.realpath(os.path.dirname(item['path']))
    for it in legacy.load():
        if it.get('dir') and os.path.realpath(it['dir']) == d and it.get('id'):
            return f"http://127.0.0.1:{D.content_port(cfg)}/p/{it['id']}/"
    return None
