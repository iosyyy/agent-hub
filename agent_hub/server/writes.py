"""Write operations behind the phase-2 API (docs/api-v2.md "Phase 2 additions") and the CLI, plus the board cache
and the search index the server keeps.

Every op takes the parsed JSON body (a dict) and returns the reply fields (merged into {"ok": true, ...}), or raises
WriteError(status, "<message>"). Manual state always wins over discovery; null releases it. Dispatch ops call track E's
agent_hub.dispatch (start / stop / message / get); without it they answer 501.

Exceptions from agent_hub.dispatch map to replies: an attribute `status` (int) wins; else ValueError -> 400,
LookupError -> 404, anything else -> 500. str(e) is the message (track E writes it in Chinese).
"""
from __future__ import annotations

import os
import threading
import time

from .. import board as B
from .. import docs as D
from ..discover import _util as U
from ..i18n import punct, tr
from ..model import COLUMNS
from ..store import Missing, Store

MAX_TITLE = 200
MAX_BODY = 20000
BOARD_TTL = 2.0           # seconds a built board is reused when nothing was written


class WriteError(Exception):
    def __init__(self, status, msg):
        super().__init__(msg)
        self.status = status
        self.msg = msg


# ---------------------------------------------------------------- shared state

_lock = threading.Lock()
_stores = {}
_cache = {'at': 0.0, 'gen': None, 'data': None, 'path': None}
_index = {}


def cfg():
    return B.load_config()


def get_store(c=None):
    path = os.path.join(U.data_dir(c or cfg()), 'hub.db')
    with _lock:
        st = _stores.get(path)
        if st is None:
            st = _stores[path] = Store(path)
    return st


def close_thread():
    """Close this thread's store connections (each HTTP request runs in its own thread)."""
    for st in list(_stores.values()):
        st.close()


_build_lock = threading.Lock()


def get_board(force=False):
    """The board, rebuilt when older than BOARD_TTL or when any manual write happened since (any process)."""
    c = cfg()
    st = get_store(c)
    gen = st.write_gen()
    with _build_lock:
        fresh = (_cache['data'] is not None and _cache['path'] == st.path and _cache['gen'] == gen
                 and time.time() - _cache['at'] < BOARD_TTL)
        if fresh and not force:
            return _cache['data']
        data = B.build(c, store=st)
        _cache.update(at=time.time(), gen=gen, data=data, path=st.path)
        return data


def board_basis(board):
    """What of the board counts as a change: not its clock, and not the notes of the source checks that passed (one says how
    many seconds ago the PRs were read, so it differs on every build). The ETag and the change stream use the same."""
    return {**{k: v for k, v in board.items() if k != 'now'},
            'health': [{k: v for k, v in h.items() if k != 'note' or not h.get('ok')} for h in board.get('health') or []]}


def invalidate():
    with _build_lock:
        _cache.update(at=0.0, data=None)


def search(q, limit=30):
    from ..search import Index
    c = cfg()
    st = get_store(c)
    with _lock:
        idx = _index.get(st.path)
        if idx is None:
            idx = _index[st.path] = Index(st, c)
    idx.ensure(get_board)
    return {'results': idx.query(q, limit)}


# ---------------------------------------------------------------- validation helpers

def _s(body, key, required=False, max_len=MAX_TITLE, label=None):
    v = body.get(key)
    if v is None:
        if required:
            raise WriteError(400, tr('{v0} is missing', v0=label or key))
        return None
    if not isinstance(v, str):
        raise WriteError(400, tr('{v0} must be text', v0=label or key))
    v = v.strip()
    if required and not v:
        raise WriteError(400, tr('{v0} cannot be empty', v0=label or key))
    if len(v) > max_len:
        raise WriteError(400, tr('{v0} is too long (at most {max_len} characters)', v0=label or key, max_len=max_len))
    return v


def _bool_or_none(body, key):
    v = body.get(key)
    if v is not None and not isinstance(v, bool):
        raise WriteError(400, tr('{key} can only be true / false / null', key=key))
    return v


def _num(body, key):
    v = body.get(key)
    if v is None:
        return None
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v <= 0 or v > 1000:
        raise WriteError(400, tr('{key} must be a number from 0 to 1000', key=key))
    return float(v)


def _repo(c, v):
    """A repo name or short name from config -> the short name the board uses. Unknown -> 400."""
    if not v:
        return None
    for name, r in (c.get('repos') or {}).items():
        short = (r or {}).get('short') or name
        if v in (name, short):
            return short
    raise WriteError(400, tr('Unknown repo: {v}', v=v))


def _need_issue(st, iid):
    if not isinstance(iid, str) or not iid or not st.has_issue(iid):
        raise WriteError(404, tr('No such task: {iid}', iid=iid))


def _need_project(st, pid):
    if not isinstance(pid, str) or not pid or not st.has_project(pid):
        raise WriteError(404, tr('No such requirement: {pid}', pid=pid))


def _wrap_store(fn, *a, **kw):
    try:
        return fn(*a, **kw)
    except Missing as e:
        raise WriteError(404, str(e))
    except ValueError as e:
        raise WriteError(400, str(e))


# ---------------------------------------------------------------- issues / sessions / projects

def create_issue(body):
    c = cfg()
    st = get_store(c)
    title = _s(body, 'title', label=tr('title')) or ''          # empty: the agent that takes the task names it
    text = _s(body, 'body', max_len=MAX_BODY, label=tr('description')) or ''
    pid = body.get('project_id')
    if pid is not None:
        _need_project(st, pid)
    repo = _repo(c, _s(body, 'repo', label=tr('repo')))
    then = body.get('then') or 'todo'
    if then not in ('todo', 'dispatch'):
        raise WriteError(400, tr('then can only be todo or dispatch'))
    disp = None
    if then == 'dispatch':
        disp = _dispatch_module()
        _dispatch_args(body)                        # validate before anything is written
    cat = body.get('category')
    if cat is not None:
        from .. import categories as K
        try:
            cat = K.parse(cat)
        except ValueError as e:
            raise WriteError(400, str(e))
    iid = _wrap_store(st.create_issue, title, body=text, project_id=pid, repo=repo)
    if cat:
        from .. import issue_meta as M
        M.set_category(st, iid, cat, by='user')
    out = {'issue_id': iid}
    if disp is not None:
        try:
            args = _dispatch_args(body)
            imgs = args.pop('images', None)
            out['run'] = _call(disp.start, iid, **_with_images(disp.start, args, imgs))
        except WriteError as e:
            raise WriteError(e.status, tr('The task was created ({iid}), but the dispatch failed: {v1}', iid=iid, v1=e.msg))
    return out


def _patch_folded(body):
    """The folded Codex one-off card is made by the board, not stored: archiving it or filing it into a requirement
    applies to every run folded into it. Other fields have no single task to land on."""
    card = next((i for i in get_board(force=True)['issues'] if i['id'] == B.ONEOFF_ID), None)
    if not card:
        raise WriteError(404, tr('The folded card is gone (its runs were all handled)'))
    extra = set(body) - {'archived', 'project_id'}
    if extra:
        raise WriteError(400, tr('A folded card can only be archived or filed under a requirement as a whole; cannot change ') + punct('list').join(sorted(extra)))
    ids = (card.get('collapsed') or {}).get('issue_ids') or []
    for x in ids:
        patch_issue(x, body)
    invalidate()
    return {'issue_id': B.ONEOFF_ID, 'count': len(ids)}


def patch_issue(iid, body):
    if iid == B.ONEOFF_ID:
        return _patch_folded(body)
    st = get_store()
    _need_issue(st, iid)
    fields = {}
    if 'title' in body:
        fields['title'] = _s(body, 'title', label=tr('title'))
    if 'body' in body:
        fields['body'] = _s(body, 'body', max_len=MAX_BODY, label=tr('description')) or ''
    if 'column' in body:
        col = body['column']
        if col is not None and col not in COLUMNS:
            raise WriteError(400, tr('column can only be ') + ' / '.join(COLUMNS) + tr(' or null'))
        fields['column'] = col
    if 'archived' in body:
        fields['archived'] = _bool_or_none(body, 'archived')
    has_project = 'project_id' in body
    if not fields and not has_project:
        raise WriteError(400, tr('Nothing to change (title / body / column / archived / project_id)'))
    if has_project:
        pid = body['project_id']
        if pid not in (None, 'inbox'):
            _need_project(st, pid)
    if fields:
        _wrap_store(st.update_issue, iid, **fields)
    if has_project:
        _wrap_store(st.set_issue_project, iid, body['project_id'])
    return {'issue_id': iid}


def move_session(body):
    st = get_store()
    key = _s(body, 'session', required=True, label='session')
    if ':' not in key:
        raise WriteError(400, tr('Write session as <source>:<conversation id>, e.g. desktop:local_…'))
    if not st.has_session(key):
        raise WriteError(404, tr('No such conversation: {key}', key=key))
    if 'target' not in body:
        raise WriteError(400, tr('target is missing (issue:<id> / project:<id> / inbox / null)'))
    tgt = body['target']
    if tgt is None:
        st.release_membership(key)
        return {'session': key, 'target': None}
    if not isinstance(tgt, str):
        raise WriteError(400, tr('target can only be issue:<id> / project:<id> / inbox / null'))
    if tgt.startswith('issue:'):
        _need_issue(st, tgt[6:])
        st.lock_membership(key, tgt, tr('filed by hand'))
    elif tgt.startswith('project:'):
        _need_project(st, tgt[8:])
        st.lock_membership(key, tgt, tr('filed under the requirement by hand'))
    elif tgt == 'inbox':
        st.lock_membership(key, 'inbox', tr('moved back to Unsorted by hand'))
    else:
        raise WriteError(400, tr('target can only be issue:<id> / project:<id> / inbox / null'))
    return {'session': key, 'target': tgt}


def create_project(body):
    st = get_store()
    title = _s(body, 'title', required=True, label=tr('title'))
    key = _s(body, 'key', max_len=40, label=tr('ticket key'))
    if key and not all(ch.isalnum() or ch in '-_' for ch in key):
        raise WriteError(400, tr('A ticket key can only have letters, digits, - and _'))
    return {'project_id': _wrap_store(st.create_project, title, key=key)}


def patch_project(pid, body):
    st = get_store()
    _need_project(st, pid)
    title = _s(body, 'title', label=tr('title')) if 'title' in body else None
    pinned = _bool_or_none(body, 'pinned')
    archived = _bool_or_none(body, 'archived')
    extra = {k: body[k] for k in ('theme', 'body', 'status', 'priority', 'eta') if k in body}
    if title is None and pinned is None and archived is None and not extra:
        raise WriteError(400, tr('Nothing to change (title / pinned / archived / theme / body / status / priority / eta)'))
    if extra:                                    # validate before writing anything
        from .. import hierarchy as H
        _wrap_store(H.set_project_meta, st, pid, **extra)
    if title is not None or pinned is not None or archived is not None:
        st.set_project(pid, pinned=pinned, archived=archived, title=title)
    return {'project_id': pid}


def inbox_accept(body):
    iid = body.get('issue_id')
    pid = body.get('project_id')
    if not iid or not pid:
        raise WriteError(400, tr('Needs issue_id and project_id'))
    return patch_issue(iid, {'project_id': pid})


def inbox_classify(body):
    """POST /api/v2/inbox/classify: one AI pass over Unsorted in the background (agent_hub.inbox_ai)."""
    from .. import inbox_ai
    c = cfg()
    d = B.dispatch_module()
    binary = d.runner_bin(c, 'claude-print') if d else None
    ok, msg = inbox_ai.start(get_store(c), get_board(), c, binary)
    if not ok:
        raise WriteError(409, msg)
    invalidate()
    return {'started': True, 'message': msg}


def autofile_undo(body):
    """POST /api/v2/inbox/autofile/undo {issue_id}: a task the hub filed itself goes back to Unsorted and stays there
    (agent_hub.autofile)."""
    from .. import autofile
    iid = body.get('issue_id')
    if not isinstance(iid, str) or not iid.strip():
        raise WriteError(400, tr('Needs issue_id'))
    st = get_store()
    if not st.has_issue(iid.strip()):
        raise WriteError(404, tr('No such task on the board: {ref}', ref=iid.strip()))
    had = autofile.undo(st, iid.strip())
    invalidate()
    return {'undone': had}


def autofile_tick():
    """One autofile pass over the current board (the server's background loop)."""
    from .. import autofile
    c = cfg()
    d = B.dispatch_module()
    binary = d.runner_bin(c, 'claude-print') if d else None
    filed = autofile.tick(get_store(c), get_board(), c, binary)
    if filed:
        invalidate()
    return filed


def events_seen(body):
    ids = body.get('ids')
    if not isinstance(ids, list) or len(ids) > 1000 or not all(isinstance(i, int) and not isinstance(i, bool)
                                                               for i in ids):
        raise WriteError(400, tr('ids must be a list of numbers (at most 1000)'))
    get_store().mark_seen(ids)
    return {'seen': len(ids)}


# ---------------------------------------------------------------- dispatch (track E)

def _dispatch_module():
    d = B.dispatch_module()
    if d is None:
        raise WriteError(501, tr('The dispatch module is not installed'))
    return d


def _dispatch_args(body):
    profile = _s(body, 'profile', required=True, max_len=40, label='agent (profile)')
    mode = body.get('permission_mode')
    if mode is not None and mode not in B.PERMISSION_MODES:
        raise WriteError(400, tr('Permission mode not allowed: ') + str(mode) + tr(' (choose from ') + ' / '.join(B.PERMISSION_MODES) + punct('rparen'))
    out = {'profile': profile, 'budget_usd': _num(body, 'budget_usd'), 'permission_mode': mode,
           'repo': _s(body, 'repo', label=tr('repo'))}
    if 'note' in body:
        out['note'] = _s(body, 'note', max_len=MAX_BODY, label=tr('details'))
    imgs = _images(body)
    if imgs:
        out['images'] = imgs
    if rework_flag(body):
        out['rework'] = True
    return out


def rework_flag(body, key='rework', required=False):
    v = body.get(key)
    if not isinstance(v, bool) and (required or v is not None):
        raise WriteError(400, tr('{key} must be true or false', key=key))
    return bool(v)


def _images(body):
    """Optional `images`: up to 10 absolute paths from POST /api/v2/uploads (dispatch checks they live there)."""
    v = body.get('images')
    if v is None:
        return []
    if not isinstance(v, list) or len(v) > 10 or not all(isinstance(x, str) and x.startswith('/') for x in v):
        raise WriteError(400, tr('images must be the absolute paths of at most 10 uploaded images'))
    return v


def _with_images(fn, kw, images):
    """Pass images only to a dispatch function that accepts them (older modules do not)."""
    if not images:
        return kw
    import inspect
    try:
        params = inspect.signature(fn).parameters
    except (TypeError, ValueError):
        params = {}
    if 'images' not in params:
        raise WriteError(501, tr('The dispatch module does not support attached images yet'))
    return {**kw, 'images': images}


def _call(fn, *a, **kw):
    try:
        return fn(*a, **kw)
    except WriteError:
        raise
    except Exception as e:
        st = getattr(e, 'status', None)
        msg = str(e) or type(e).__name__
        if isinstance(st, int) and 400 <= st < 600:
            raise WriteError(st, msg)
        if isinstance(e, ValueError):
            raise WriteError(400, msg)
        if isinstance(e, LookupError):
            raise WriteError(404, msg)
        raise WriteError(500, tr('Dispatch error: {v0}', v0=msg))


def dispatch_issue(iid, body):
    disp = _dispatch_module()
    _need_issue(get_store(), iid)
    args = _dispatch_args(body)
    if 'note' not in args:
        args['note'] = None
    imgs = args.pop('images', None)
    return {'run': _call(disp.start, iid, **_with_images(disp.start, args, imgs))}


def run_stop(rid, body):
    return {'run': _call(_dispatch_module().stop, rid)}


def run_message(rid, body):
    text = _s(body, 'text', required=True, max_len=MAX_BODY, label=tr('message'))
    disp = _dispatch_module()
    return {'run': _call(disp.message, rid, text, **_with_images(disp.message, {}, _images(body)))}


def run_get(rid, tail=200):
    res = _call(_dispatch_module().get, rid, tail=tail)
    if not isinstance(res, dict):
        raise WriteError(404, tr('No such run: {rid}', rid=rid))
    return res


# ---------------------------------------------------------------- docs

def doc_target(st, body):
    """At most one of issue_id / project_id / session -> 'issue:…' | 'project:…' | 'session:…' | None."""
    given = [k for k in ('issue_id', 'project_id', 'session') if body.get(k)]
    if len(given) > 1:
        raise WriteError(400, tr('Give only one of issue_id / project_id / session'))
    if not given:
        return None
    k = given[0]
    v = body[k]
    if not isinstance(v, str):
        raise WriteError(400, tr('{k} must be text', k=k))
    if k == 'issue_id':
        _need_issue(st, v)
        return 'issue:' + v
    if k == 'project_id':
        _need_project(st, v)
        return 'project:' + v
    return 'session:' + session_ref(v)


def session_ref(v):
    """'desktop:local_…' stays; a bare 'local_…' becomes 'desktop:local_…'; other bare ids (a CLI session uuid) stay
    bare and are matched by native id or by a Desktop record's CLI ids at build time."""
    v = (v or '').strip()
    if not v:
        raise WriteError(400, tr('session cannot be empty'))
    if ':' in v:
        return v
    return 'desktop:' + v if v.startswith('local_') else v


def add_doc(body):
    c = cfg()
    st = get_store(c)
    title = _s(body, 'title', required=True, label=tr('title'))
    kind = body.get('kind')
    if kind not in D.KINDS:
        raise WriteError(400, tr('kind can only be ') + ' / '.join(D.KINDS))
    target = doc_target(st, body)
    path, content = body.get('path'), body.get('content')
    if bool(path) == bool(content):
        raise WriteError(400, tr('Give exactly one of path and content'))
    fmt = body.get('format')
    if fmt is not None and fmt not in ('html', 'md'):
        raise WriteError(400, tr('format can only be html or md'))
    try:
        if path:
            if not isinstance(path, str):
                raise WriteError(400, tr('path must be text'))
            d = D.add_file(st, c, path, title, kind, with_dir=bool(body.get('with_dir')))
        else:
            if not isinstance(content, str):
                raise WriteError(400, tr('content must be text'))
            d = D.add_content(st, c, content, title, kind, fmt)
    except D.DocError as e:
        raise WriteError(400, str(e))
    if target:
        st.link_doc(d['id'], target)
    return {'doc_id': d['id'], 'url': d['url'], 'linked': target,
            **{k: d[k] for k in ('storage', 'note') if k in d}}


def link_found_doc(st, did, body):
    """A discovered doc (f_…): the link replaces its place (project, issue, or project_id 'inbox' = Unsorted);
    unlink with no target drops every manual link, so automatic placement applies again."""
    if not st.found_doc(did):
        raise WriteError(404, tr('No such doc: {did}', did=did))
    if body.get('project_id') == 'inbox':
        target = 'inbox'
        if body.get('issue_id') or body.get('session'):
            raise WriteError(400, tr('Give only one of issue_id / project_id / session'))
    else:
        target = doc_target(st, body)
    if body.get('unlink'):
        st.unlink_doc(did, target)
        return {'doc_id': did, 'target': target, 'unlinked': True}
    if not target:
        raise WriteError(400, tr('Needs issue_id or project_id (project_id may be inbox)'))
    st.link_found_doc(did, target)
    return {'doc_id': did, 'target': target, 'unlinked': False}


def link_doc(did, body):
    st = get_store()
    if did.startswith('f_'):
        return link_found_doc(st, did, body)
    if not st.doc(did):
        raise WriteError(404, tr('No such doc: {did}', did=did))
    target = doc_target(st, body)
    if not target:
        raise WriteError(400, tr('Needs issue_id or project_id'))
    if body.get('unlink'):
        st.unlink_doc(did, target)
    else:
        st.link_doc(did, target)
    return {'doc_id': did, 'target': target, 'unlinked': bool(body.get('unlink'))}


def get_doc(did):
    """Copied docs keep {doc, links} (doc = the stored row + url) and gain the docs-space fields; discovered docs
    (f_…) answer the same shape with the docs-space item as `doc`."""
    from .. import doc_api
    c = cfg()
    st = get_store(c)
    if did.startswith('f_'):
        res = doc_api.detail(did, c, st, get_board())
        if res is None:
            raise WriteError(404, tr('No such doc: {did}', did=did))
        return res
    d = st.doc(did)
    if not d:
        raise WriteError(404, tr('No such doc: {did}', did=did))
    res = doc_api.detail(did, c, st, get_board()) or {}
    return {**res, 'doc': {**d, 'url': D.doc_url(did, c), **{k: v for k, v in (res.get('doc') or {}).items()
                                                            if k not in d}}, 'links': st.doc_links(did)}
