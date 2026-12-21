"""Docs space routes (design D1, docs/api-v2.md "Docs space"): the tree, the blog and the docs.roots setting.
GET /api/v2/docs/<id> and POST /api/v2/docs/<id>/link stay in app.py / writes.py (they serve copied docs too).
Reads never scan: they start a background pass when the last one is old (agent_hub.doc_scan.maybe_refresh)."""
from __future__ import annotations

from .. import doc_api as A
from .. import doc_scan as S
from ..i18n import tr
from . import writes as W


def _ctx():
    c = W.cfg()
    st = W.get_store(c)
    S.maybe_refresh(c, st)
    return c, st


def docs_tree(m, q):
    c, st = _ctx()
    t = A.tree(c, st, W.get_board())
    if (q.get('counts') or [''])[0] == '1':
        # the sidebar's Docs count for one space: totals only, not the ~600 KB tree
        return {'total': t['total'], 'spaces': [{k: s.get(k) for k in ('key', 'count')} for s in t['spaces']],
                'scan': t['scan']}
    return t


def blog(m, q):
    c, st = _ctx()
    before = (q.get('before') or [''])[0] or None
    try:
        days = int((q.get('days') or [A.BLOG_DAYS])[0])
    except ValueError:
        days = A.BLOG_DAYS
    try:
        return A.blog(c, st, W.get_board(), before=before, days=days)
    except ValueError as e:
        raise W.WriteError(400, str(e)) from None


def roots_get(m, q):
    c = W.cfg()
    return A.roots_list(c, W.get_store(c))


def _roots_write(fn, body):
    c = W.cfg()
    v = body.get('path') if 'path' in body else body.get('value')
    if not isinstance(v, str):
        raise W.WriteError(400, tr('path is missing (a directory, or @progress / @repos)'))
    try:
        roots = fn(c, v)
    except LookupError as e:
        raise W.WriteError(404, str(e)) from None
    except ValueError as e:
        raise W.WriteError(400, str(e)) from None
    c = W.cfg()
    st = W.get_store(c)
    S.maybe_refresh(c, st, force=True)
    return {'roots': roots}


def roots_add(m, body):
    return _roots_write(A.roots_add, body)


def roots_remove(m, body):
    return _roots_write(A.roots_remove, body)


READ = [
    (r'^/api/v2/docs$', docs_tree),
    (r'^/api/v2/blog$', blog),
    (r'^/api/v2/settings/docs-roots$', roots_get),
]

WRITE = [
    ('POST', r'^/api/v2/settings/docs-roots$', roots_add),
    ('DELETE', r'^/api/v2/settings/docs-roots$', roots_remove),
]
