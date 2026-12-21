"""Search over the board: issues (title, key, body, their workspaces' titles / branches / reports), projects, PR
titles, docs (title and text without tags; docs found in place come from their own index doc_fts, which the docs
scan keeps current and which stores no text: a result's snippet is read from the file), and the names of an issue's tags (wave 3). Conversation transcripts are not indexed (docs/api-v2.md, phase 2).

The index lives in the store (search_plain, and search_fts when SQLite has FTS5 + trigram) and is rebuilt from the
latest board snapshot at most every REFRESH_S seconds, or at once after a write (the store's write_gen moved).
Queries with a term under 3 characters (trigram cannot match those) use LIKE.

  idx = Index(store, cfg); idx.ensure(get_board); idx.query('narrow screen')
  -> [{"kind": "issue|project|pr|doc", "id", "title", "sub", "hit", "href"}]  (<= 30)
"""
from __future__ import annotations

import re
import threading
import time

from . import docs as D
from .doc_scan import found_text
from .i18n import N_, tr
from .spaces import display_id

REFRESH_S = 30
LIMIT = 30
LIKE_READ_S = 1.5        # LIKE search over found docs reads their files (text not stored): at most this long
PRIO = {'issue': 0, 'project': 1, 'doc': 2, 'pr': 3}
ID_RX = re.compile(r'^[A-Za-z][A-Za-z0-9]{1,9}-\d{1,6}$')
COLUMN_ZH = {'todo': N_('To do'), 'attention': N_('Waiting on you'), 'running': N_('Active'), 'review': N_('To merge'), 'done': N_('Done')}
KIND_ZH = {'design': N_('Design draft'), 'spec': N_('Spec'), 'report': N_('Report'), 'note': N_('Note')}


def has_fts(store):
    return store.db.execute("SELECT 1 FROM sqlite_master WHERE name='search_fts'").fetchone() is not None


def rows_from_board(board, store, cfg):
    """[(kind, id, title, sub, body, href, prio)] for the index."""
    out = []
    projects = {p['id']: p for p in board.get('projects') or []}
    issue_title = {}
    prs = {}
    tag_name = {t['id']: t['name'] for t in board.get('tags') or []}
    for i in board.get('issues') or []:
        issue_title[i['id']] = i['title']
        p = projects.get(i.get('project_id'))
        hid = display_id(i)
        sub = ' · '.join(x for x in (hid, (p['title'] if p else tr('Unsorted')), i.get('key') or '',
                                     tr(COLUMN_ZH.get(i.get('column'), ''))) if x)
        parts = [hid] + list(i.get('space_aliases') or []) + [i.get('key') or '', i.get('body') or '',
                                                              i.get('last_step') or '']
        parts += [tag_name[t] for t in i.get('tags') or [] if t in tag_name]
        for w in i.get('workspaces') or []:
            parts += [w.get('title') or '', w.get('branch') or '', w.get('report') or '']
            for pr in w.get('prs') or []:
                prs.setdefault(pr['url'], (pr, i['id']))
        out.append(('issue', i['id'], i['title'] or '', sub, '\n'.join(x for x in parts if x), f"#/i/{i['id']}",
                    PRIO['issue']))
    for p in projects.values():
        sub = ' · '.join(x for x in (p.get('key') or '', tr('{v0} tasks', v0=p.get('issue_count', 0))) if x)
        out.append(('project', p['id'], p['title'] or '', sub, p.get('key') or '', f"#/p/{p['id']}", PRIO['project']))
    for url, (pr, iid) in prs.items():
        label = (pr.get('repo') or '').split('/')[-1]
        label = f"{label}#{pr.get('number')}" if label and pr.get('number') else url
        sub = ' · '.join(x for x in (label, pr.get('state') or '', issue_title.get(iid, '')) if x)
        out.append(('pr', url, pr.get('title') or label, sub, (pr.get('branch') or '') + '\n' + url, url, PRIO['pr']))
    links = {}
    for ln in store.doc_links():
        links.setdefault(ln['doc_id'], []).append(ln['target'])
    for d in store.docs():
        where = []
        for t in links.get(d['id'], []):
            if t.startswith('issue:') and t[6:] in issue_title:
                where.append(issue_title[t[6:]])
            elif t.startswith('project:') and t[8:] in projects:
                where.append(projects[t[8:]]['title'])
        sub = ' · '.join([tr(KIND_ZH.get(d['kind'], d['kind'] or ''))] + where[:2])
        out.append(('doc', d['id'], d['title'] or '', sub, D.doc_text(d, cfg), f"#/d/{d['id']}", PRIO['doc']))
    return out


class Index:
    def __init__(self, store, cfg=None):
        self.store = store
        self.cfg = cfg
        self.at = 0.0
        self.gen = None
        self.lock = threading.Lock()

    def stale(self, now=None):
        now = now or time.time()
        return now - self.at > REFRESH_S or self.gen != self.store.write_gen()

    def ensure(self, get_board, now=None):
        """Rebuild from get_board() when stale. get_board returns the current board JSON."""
        if not self.stale(now):
            return False
        with self.lock:
            if not self.stale(now):
                return False
            gen = self.store.write_gen()
            self.rebuild(get_board())
            self.gen = gen
            self.at = now or time.time()
        return True

    def rebuild(self, board):
        rows = rows_from_board(board, self.store, self.cfg)
        fts = has_fts(self.store)
        with self.store.tx() as db:
            db.execute('DELETE FROM search_plain')
            db.executemany('INSERT INTO search_plain(kind, id, title, sub, body, href, prio) VALUES (?,?,?,?,?,?,?)', rows)
            if fts:
                db.execute('DELETE FROM search_fts')
                db.executemany('INSERT INTO search_fts(kind, id, title, sub, body, href, prio) VALUES (?,?,?,?,?,?,?)',
                               rows)
        return len(rows)

    def query(self, q, limit=LIMIT):
        terms = [t for t in re.split(r'\s+', (q or '').strip()) if t]
        if not terms:
            return []
        limit = max(1, min(int(limit or LIMIT), LIMIT))
        if len(terms) == 1 and ID_RX.match(terms[0]):          # SHOP-12: that task first (current ID or an alias)
            exact = self._by_id(terms[0].upper())
            rest = [x for x in self._query(terms, limit) if not (exact and x['kind'] == 'issue' and x['id'] == exact['id'])]
            return ([exact] if exact else []) + rest[:limit - (1 if exact else 0)]
        return self._query(terms, limit)

    def _by_id(self, hid):
        rows = self.store.db.execute(
            "SELECT kind, id, title, sub, body, href, prio FROM search_plain WHERE kind='issue' AND body LIKE ? "
            "ESCAPE '\\'", (_like_pat(hid),)).fetchall()
        for r in rows:
            ids = (r['body'] or '').split('\n')
            if hid in ids:
                return _result(r, hid if ids[0] == hid else tr('old number {hid}', hid=hid))
        return None

    def _query(self, terms, limit):
        if all(len(t) >= 3 for t in terms) and has_fts(self.store):
            try:
                return self._fts(terms, limit)
            except Exception:
                pass
        return self._like(terms, limit)

    def _fts(self, terms, limit):
        match = ' AND '.join('"' + t.replace('"', '""') + '"' for t in terms)
        rows = self.store.db.execute(
            "SELECT kind, id, title, sub, href, snippet(search_fts, -1, '', '', '…', 16) AS hit, prio, "
            "bm25(search_fts, 0, 0, 10.0, 2.0, 1.0, 0, 0) AS score FROM search_fts WHERE search_fts MATCH ? "
            "ORDER BY prio, score LIMIT ?", (match, limit)).fetchall()
        out = [(r['prio'], r['score'], _result(r, r['hit'])) for r in rows]
        if has_doc_fts(self.store):
            rows = self.store.db.execute(
                "SELECT k.id, d.title, d.type, d.root, d.rel, d.path, d.fmt, bm25(doc_fts, 10.0, 2.0, 1.0) AS score "
                "FROM doc_fts JOIN doc_fts_key k ON k.n = doc_fts.rowid JOIN doc_found d ON d.id = k.id "
                "WHERE doc_fts MATCH ? ORDER BY score LIMIT ?", (match, limit)).fetchall()
            for r in rows:
                out.append((PRIO['doc'], r['score'], _found_result(r, terms)))
        else:
            out += [(PRIO['doc'], 0, x) for x in self._like_docs(terms, limit)]
        out.sort(key=lambda x: (x[0], x[1]))
        return [x[2] for x in out[:limit]]

    def _like_docs(self, terms, limit):
        """Docs found in place (agent_hub.doc_scan), duplicates folded: title / path matches from the table, then the
        files themselves (their text is not stored, store v8), newest first, for at most LIKE_READ_S seconds."""
        conds, args = [], []
        for t in terms:
            pat = _like_pat(t)
            conds.append("(title LIKE ? ESCAPE '\\' OR rel LIKE ? ESCAPE '\\')")
            args += [pat, pat]
        try:
            rows = self.store.db.execute(
                'SELECT id, title, type, root, rel, path, fmt FROM doc_found WHERE dup_of IS NULL AND '
                + ' AND '.join(conds) + " ORDER BY (title LIKE ? ESCAPE '\\') DESC, mtime DESC LIMIT ?",
                args + [_like_pat(terms[0]), limit]).fetchall()
            rest = self.store.db.execute('SELECT id, title, type, root, rel, path, fmt FROM doc_found '
                                         'WHERE dup_of IS NULL ORDER BY mtime DESC').fetchall()
        except Exception:                 # a store older than v4
            return []
        out = [_found_result(r, terms) for r in rows]
        seen = {r['id'] for r in rows}
        low = [t.lower() for t in terms]
        end = time.time() + LIKE_READ_S
        for r in rest:
            if len(out) >= limit or time.time() > end:
                break
            if r['id'] in seen:
                continue
            text = found_text(r['path'], r['fmt'])
            hay = ' '.join((r['title'] or '', r['rel'] or '', text)).lower()
            if all(t in hay for t in low):
                out.append(_found_result(r, terms, text))
        return out

    def _like(self, terms, limit):
        conds, args = [], []
        for t in terms:
            pat = _like_pat(t)
            conds.append("(title LIKE ? ESCAPE '\\' OR sub LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\')")
            args += [pat, pat, pat]
        whole = _like_pat(' '.join(terms))
        rows = self.store.db.execute(
            'SELECT kind, id, title, sub, body, href, prio FROM search_plain WHERE ' + ' AND '.join(conds) +
            " ORDER BY (title LIKE ? ESCAPE '\\') DESC, prio, (title LIKE ? ESCAPE '\\') DESC LIMIT ?",
            args + [whole, _like_pat(terms[0]), limit]).fetchall()
        out = [_result(r, _snippet(r, terms[0])) for r in rows]
        docs = self._like_docs(terms, limit)
        merged = sorted([(PRIO.get(x['kind'], 9), n, x) for n, x in enumerate(out)] +
                        [(PRIO['doc'], len(out) + n, x) for n, x in enumerate(docs)], key=lambda t: (t[0], t[1]))
        return [x[2] for x in merged[:limit]]


def has_doc_fts(store):
    return store.db.execute("SELECT 1 FROM sqlite_master WHERE name='doc_fts'").fetchone() is not None


def _doc_sub(typ, root, rel):
    import os

    from .doc_scan import TYPE_LABEL
    return f"{tr(TYPE_LABEL.get(typ, typ or ''))} · {os.path.basename(root or '')}/{rel or ''}"


def _found_result(r, terms, text=None):
    """A found doc as a result; the snippet comes from the file (read now: the text is not stored)."""
    d = {'id': r['id'], 'title': r['title'], 'sub': _doc_sub(r['type'], r['root'], r['rel']),
         'body': found_text(r['path'], r['fmt']) if text is None else text}
    hit = ''
    for t in terms:
        hit = _snippet(d, t)
        if hit:
            break
    return _doc_result(d, hit)


def _doc_result(r, hit):
    return {'kind': 'doc', 'id': r['id'], 'title': r['title'] or '', 'sub': r['sub'] or '',
            'hit': re.sub(r'\s+', ' ', hit or '').strip(), 'href': f"#/d/{r['id']}"}


def _like_pat(t):
    return '%' + t.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_') + '%'


def _snippet(r, term, width=40):
    for col in ('title', 'sub', 'body'):
        text = r[col] or ''
        k = text.lower().find(term.lower())
        if k >= 0:
            a, b = max(0, k - width // 2), min(len(text), k + len(term) + width // 2)
            s = re.sub(r'\s+', ' ', text[a:b]).strip()
            return ('…' if a else '') + s + ('…' if b < len(text) else '')
    return ''


def _result(r, hit):
    return {'kind': r['kind'], 'id': r['id'], 'title': r['title'], 'sub': r['sub'] or '',
            'hit': re.sub(r'\s+', ' ', hit or '').strip(), 'href': r['href']}
