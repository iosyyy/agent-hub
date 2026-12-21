"""Wave-3 track H routes (docs/api-v3.md § H): issue extras, tags, relations, caller context and progress for the MCP
server, tool approvals and run requests. Loaded by agent_hub.server.plugins; app.py is not edited.

Reads (GET, reply as returned):
  /api/v2/tags                              {tags: [{id, name, color, count}]}
  /api/v2/issues?status&priority&tag&search&parent_id&project_id&archived&limit
                                            {issues: [compact issue]} (MCP list_issues)
  /api/v2/issues/<id>                       {issue: <board issue>, tags: [tag objects]}
  /api/v2/context?run&session&host_session&cwd
                                            {issue_id, via, workspace_id, run_id, progress_dir, issue}
  /api/v2/approvals                         {approvals: [pending]}
  /api/v2/approvals/<id>                    {approval}
  /api/v2/approvals/<id>/wait?timeout=25    {approval, final, reply?} — blocks until decided, expired or timeout
  /api/v2/run-requests                      {run_requests: [pending]}
Writes (POST / PATCH / DELETE, reply {ok: true, ...}):
  POST /api/v2/tags {name, color?}  ·  PATCH /api/v2/tags/<id> {name?, color?}  ·  DELETE /api/v2/tags/<id>
  PATCH|POST /api/v2/issues/<id>/meta {priority?, tags?, parent_id?, category?, estimate?}
                                            from an agent (X-Agent-Hub-Caller) the user's own choices are kept
  POST /api/v2/issues/<id>/tags {name | tag_id, color?}           add one tag (created by name when missing)
  POST /api/v2/issues/<id>/relations {type, issue_id}  ·  DELETE /api/v2/relations/<id>
  POST /api/v2/progress {step, status, text, major?, run?, session?, host_session?, cwd?}
  POST /api/v2/approvals {tool_name, input, run_id?, tool_use_id?, requested_by?}
  POST /api/v2/approvals/<id> {decision: allow|deny, remember?, message?}       needs X-Agent-Hub-Token
  POST /api/v2/approvals/<id>/cancel                                            MCP only (pending -> expired)
  POST /api/v2/run-requests {issue_id, profile, budget_usd?, note?, requested_by?}
  POST /api/v2/run-requests/<id>/approve {budget_usd?, permission_mode?}  ·  POST …/reject {message?}
                                                                                 both need X-Agent-Hub-Token
Progress and approval create / cancel need X-Agent-Hub-Caller: mcp (sent by bin/hub mcp; a marker, not security).
"""
from __future__ import annotations

import inspect
import json
import math
import os
import time
from http.server import BaseHTTPRequestHandler

from .. import approvals as A
from .. import board as B
from .. import issue_meta as M
from .. import locale_zh_matchers as ZHM
from ..i18n import tr, write_progress_page
from ..issue_meta import Conflict
from ..model import COLUMNS, PRIORITIES
from ..store import Missing
from . import writes as W

PROGRESS_STATUSES = ('RUNNING', 'PASS', 'FAIL', 'DONE', 'PENDING')
MAX_TEXT = 4000
CALLER_HEADER = 'X-Agent-Hub-Caller'          # 'mcp', set by agent_hub/mcp_server.py


# ---------------------------------------------------------------- request headers and the two gates

def request_headers():
    """Headers of the HTTP request being handled (set per request by the app handler; see server/reqctx.py).
    Falls back to the call stack for callers outside the app handler; {} outside a request."""
    from . import reqctx
    h = reqctx.headers()
    if h:
        return h
    f = inspect.currentframe()
    try:
        while f is not None:
            h = f.f_locals.get('self')
            if isinstance(h, BaseHTTPRequestHandler):
                return h.headers
            f = f.f_back
    finally:
        del f
    return {}


def need_mcp():
    """Run- / session-scoped writes (progress, approval create / cancel) come from `bin/hub mcp`, which sends
    X-Agent-Hub-Caller: mcp. A marker against mistakes (a browser tab, an agent's stray curl), not a security
    boundary: any local process can send the header."""
    if (request_headers().get(CALLER_HEADER) or '').strip().lower() != 'mcp':
        raise W.WriteError(403, tr("This endpoint is only for Agent Hub's MCP server (the X-Agent-Hub-Caller: mcp header is missing)"))


def need_token():
    """Decisions (allow / deny a tool, approve / reject a run request) need the per-process token the server puts
    in the board page (meta agent-hub-token), sent back as X-Agent-Hub-Token. The MCP server never has it."""
    if not A.token_ok(request_headers().get(A.TOKEN_HEADER)):
        raise W.WriteError(403, tr('Approving needs the confirmation token from the board page (an agent cannot approve for you)'))


def _finite_budget(b):
    v = b.get('budget_usd')
    if v is None:
        return None
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or v <= 0 or v > 1000:
        raise W.WriteError(400, tr('budget_usd must be a number from 0 to 1000'))
    return float(v)


def _wrap(fn, *a, **kw):
    try:
        return fn(*a, **kw)
    except W.WriteError:
        raise
    except Missing as e:
        raise W.WriteError(404, str(e))
    except Conflict as e:
        raise W.WriteError(409, str(e))
    except ValueError as e:
        raise W.WriteError(400, str(e))


def _q(q, k):
    v = (q.get(k) or [''])[0]
    return v.strip() if isinstance(v, str) else ''


def _st():
    return W.get_store()


# ---------------------------------------------------------------- tags

def tags_list(m, q):
    return {'tags': M.list_tags(_st())}


def tag_create(m, b):
    return {'tag': _wrap(M.create_tag, _st(), b.get('name'), b.get('color'))}


def tag_patch(m, b):
    if 'name' not in b and 'color' not in b:
        raise W.WriteError(400, tr('Nothing to change (name / color)'))
    return {'tag': _wrap(M.update_tag, _st(), m.group(1), name=b.get('name'), color=b.get('color'))}


def tag_delete(m, b):
    _wrap(M.delete_tag, _st(), m.group(1))
    return {'tag_id': m.group(1)}


# ---------------------------------------------------------------- issue extras

def _by():
    """'agent' when an agent's tool (MCP / CLI / hook) writes, else 'user' (the page)."""
    return 'agent' if (request_headers().get(CALLER_HEADER) or '').strip().lower() in ('mcp', 'cli', 'hook') else 'user'


def issue_meta(m, b):
    """A user's write sets the field as the user's (agents never overwrite it); an agent's write skips the fields the
    user set by hand and lists them in `kept`."""
    from .. import categories as K
    st = _st()
    iid = m.group(1)
    W._need_issue(st, iid)
    keys = [k for k in ('priority', 'tags', 'parent_id', 'category', 'estimate') if k in b]
    if not keys:
        raise W.WriteError(400, tr('Nothing to change (priority / tags / parent_id / category / estimate)'))
    if 'priority' in b and b['priority'] is not None and b['priority'] not in PRIORITIES:
        raise W.WriteError(400, tr('priority can only be ') + ' / '.join(PRIORITIES) + tr(' or null'))
    if 'tags' in b and not (isinstance(b['tags'], list) and all(isinstance(t, str) for t in b['tags'])):
        raise W.WriteError(400, tr('tags must be a list of tag ids'))
    if 'parent_id' in b and b['parent_id'] is not None and not isinstance(b['parent_id'], str):
        raise W.WriteError(400, tr('parent_id must be a task id or null'))
    if b.get('category') is not None:
        _wrap(K.parse, b['category'])
    if 'tags' in b:                                  # validate every part before writing any
        for t in b['tags']:
            if not M.tag(st, t):
                raise W.WriteError(404, tr('No such tag: {t}', t=t))
    if b.get('parent_id'):
        W._need_issue(st, b['parent_id'])
    by = _by()
    own = M.owner(st, iid) if by == 'agent' else {}
    kept = [k for k in ('category', 'priority', 'tags') if k in b and own.get(k) == 'user']
    if 'estimate' in b:
        _wrap(M.set_estimate, st, iid, b['estimate'])
    if 'parent_id' in b:
        _wrap(M.set_parent, st, iid, b['parent_id'])
    if 'priority' in b and 'priority' not in kept:
        _wrap(M.set_priority, st, iid, b['priority'], by)
    if 'tags' in b and 'tags' not in kept:
        _wrap(M.set_issue_tags, st, iid, b['tags'], by)
    if 'category' in b and 'category' not in kept:
        _wrap(M.set_category, st, iid, b['category'], by)
    return {'issue_id': iid, 'changed': [k for k in keys if k not in kept], **({'kept': kept} if kept else {})}


def issue_add_tag(m, b):
    st = _st()
    iid = m.group(1)
    W._need_issue(st, iid)
    ref = b.get('tag_id') or b.get('name') or b.get('tag')
    if not isinstance(ref, str) or not ref.strip():
        raise W.WriteError(400, tr('Needs name (a tag name) or tag_id'))
    if b.get('tag_id') and not M.tag(st, b['tag_id']):
        raise W.WriteError(404, tr('No such tag: {v0}', v0=b['tag_id']))
    return {'issue_id': iid, 'tag': _wrap(M.add_issue_tag, st, iid, ref.strip(), b.get('color'), _by())}


def relation_create(m, b):
    st = _st()
    iid = m.group(1)
    W._need_issue(st, iid)
    other = b.get('issue_id') or b.get('related_id')
    W._need_issue(st, other)
    return {'relation': _wrap(M.create_relation, st, iid, b.get('type'), other)}


def relation_delete(m, b):
    _wrap(M.delete_relation, _st(), m.group(1))
    return {'relation_id': m.group(1)}


# ---------------------------------------------------------------- issue reads (MCP)

TAG_FIELDS = ('id', 'name', 'color')


def _tag_names(board):
    return {t['id']: t['name'] for t in board.get('tags') or []}


def compact(i, names):
    return {'id': i['id'], 'key': i.get('key') or '', 'title': i['title'], 'column': i.get('column'),
            'priority': i.get('priority'), 'tags': [names.get(t, t) for t in i.get('tags') or []],
            'parent_id': i.get('parent_id'), 'children': i.get('children') or [], 'project_id': i.get('project_id'),
            'repo': i.get('repo') or '', 'needs': i.get('needs') or '', 'archived': bool(i.get('archived')),
            'created_by': i.get('created_by') or 'auto', 'last_at': i.get('last_at') or 0,
            'workspaces': len(i.get('workspaces') or []), 'runs': [r.get('id') for r in i.get('runs') or [] if r]}


def issues_list(m, q):
    board = W.get_board()
    names = _tag_names(board)
    by_name = {v.lower(): k for k, v in names.items()}
    status, prio, tag, search = _q(q, 'status'), _q(q, 'priority'), _q(q, 'tag'), _q(q, 'search')
    parent, project = _q(q, 'parent_id'), _q(q, 'project_id')
    if status and status not in COLUMNS:
        raise W.WriteError(400, tr('status can only be ') + ' / '.join(COLUMNS))
    if prio and prio not in PRIORITIES and prio != 'none':
        raise W.WriteError(400, tr('priority can only be ') + ' / '.join(PRIORITIES) + ' / none')
    try:
        limit = max(1, min(200, int(_q(q, 'limit') or 50)))
    except ValueError:
        limit = 50
    archived = _q(q, 'archived') in ('1', 'true', 'yes')
    hits = None
    if search:
        hits = {r['id'] for r in W.search(search, limit=30)['results'] if r['kind'] == 'issue'}
        low = search.lower()
        hits |= {i['id'] for i in board['issues'] if low in (i['title'] or '').lower() or low in (i.get('key') or '').lower()}
    tag_id = by_name.get(tag.lower(), tag) if tag else ''
    out = []
    for i in board['issues']:
        if i.get('archived') and not archived:
            continue
        if status and i.get('column') != status:
            continue
        if prio and (i.get('priority') or 'none') != prio:
            continue
        if tag_id and tag_id not in (i.get('tags') or []):
            continue
        if parent and (i.get('parent_id') or 'none') != parent:
            continue
        if project and (i.get('project_id') or 'inbox') != project:
            continue
        if hits is not None and i['id'] not in hits:
            continue
        out.append(compact(i, names))
        if len(out) >= limit:
            break
    return {'issues': out, 'count': len(out)}


def find_issue(board, iid):
    for i in board['issues']:
        if i['id'] == iid:
            return i
    return None


def issue_get(m, q):
    board = W.get_board()
    i = find_issue(board, m.group(1))
    if not i:
        raise W.WriteError(404, tr('No such task on the board: {v0}', v0=m.group(1)))
    tags = {t['id']: {k: t[k] for k in TAG_FIELDS} for t in board.get('tags') or []}
    return {'issue': i, 'tags': [tags[t] for t in i.get('tags') or [] if t in tags]}


# ---------------------------------------------------------------- caller context (MCP get_context / report_progress)

def _under(path, root):
    return path == root or path.startswith(root.rstrip(os.sep) + os.sep)


def resolve_caller(st, run='', session='', host_session='', cwd=''):
    """-> {issue_id, via, entry} (issue_id '' when nobody matches). Order: hub run id, Desktop session (local_…),
    Claude Code session id, then the working directory (longest worktree / cwd that contains it)."""
    W.get_board()                                     # fresh enough (cached 2 s) and fills the caller index
    idx = B.caller_index_for(st.path)
    if run:
        e = idx['by_id'].get(run)
        iid = (e or {}).get('issue_id') or A.run_issue(st, run)
        if iid:
            return {'issue_id': iid, 'via': 'run', 'entry': e or {'run_id': run, 'worktree': _run_worktree(st, run)}}
    for v, via in ((host_session, 'host_session'), (session, 'session')):
        if not v:
            continue
        e = idx['by_id'].get(v) or (idx['by_id'].get('desktop:' + v) if v.startswith('local_') else None)
        if e:
            return {'issue_id': e['issue_id'], 'via': via, 'entry': e}
    if cwd:
        real = os.path.realpath(cwd)
        for root, e in idx['paths']:
            if _under(real, root):
                return {'issue_id': e['issue_id'], 'via': 'cwd', 'entry': e}
    return {'issue_id': '', 'via': None, 'entry': {}}


def _run_worktree(st, run_id):
    try:
        r = st.db.execute('SELECT worktree FROM run WHERE id=?', (run_id,)).fetchone()
    except Exception:
        return ''
    return (r['worktree'] or '') if r else ''


def _caller_q(q):
    return {k: _q(q, k) for k in ('run', 'session', 'host_session', 'cwd')}


def _progress_dir(st, who):
    """The matched caller's existing progress dir, or None. Only dirs of a known run / session / workspace."""
    e = who.get('entry') or {}
    dirs = [d for d in e.get('progress_dirs') or [] if os.path.isfile(os.path.join(d, 'progress.jsonl'))]
    base = e.get('worktree') or e.get('cwd')
    if base:
        mine = [d for d in dirs if _under(os.path.realpath(d), os.path.realpath(base))]
        if mine:
            return mine[0]
    if dirs:
        return dirs[0]
    for b in (e.get('worktree'), e.get('cwd')):
        if b and os.path.isfile(os.path.join(b, '.live-progress', 'progress.jsonl')):
            return os.path.join(b, '.live-progress')
    return None


def context(m, q):
    st = _st()
    cq = _caller_q(q)
    who = resolve_caller(st, **cq)
    e = who.get('entry') or {}
    issue = None
    if who['issue_id']:
        board = W.get_board()
        i = find_issue(board, who['issue_id'])
        issue = compact(i, _tag_names(board)) if i else None
    return {'issue_id': who['issue_id'], 'via': who['via'], 'issue': issue, 'workspace_id': e.get('workspace_id') or '',
            'run_id': e.get('run_id') or cq['run'] or '', 'session': e.get('native_id') or '',
            'progress_dir': _progress_dir(st, who)}


def _make_progress_dir(base, title):
    """<base>/.live-progress with the template, a config.json and an empty progress.jsonl."""
    c = W.cfg()
    from ..discover.progress import repo_of_path
    _, repo = repo_of_path(base, c)
    kind = 'ui' if ((repo or {}).get('side') or '').lower() in ('frontend', 'fe', 'web', *ZHM.FRONT_SIDES) else 'backend'
    d = os.path.join(base, '.live-progress')
    os.makedirs(d, exist_ok=True)
    from ..config import REPO_DIR
    tpl = os.path.expanduser(((c.get('dispatch') or {}).get('progress_template'))
                             or os.path.join(REPO_DIR, 'src', 'progress-page.html'))
    if os.path.isfile(tpl) and not os.path.exists(os.path.join(d, 'index.html')):
        write_progress_page(tpl, os.path.join(d, 'index.html'))
    cj = os.path.join(d, 'config.json')
    if not os.path.exists(cj):
        with open(cj, 'w', encoding='utf-8') as fh:
            json.dump({'title': title or os.path.basename(base), 'kind': kind, 'views': []}, fh, ensure_ascii=False, indent=1)
    open(os.path.join(d, 'progress.jsonl'), 'a').close()
    return d


def progress(m, b):
    st = _st()
    step = W._s(b, 'step', required=True, label='step')
    status = b.get('status')
    if status not in PROGRESS_STATUSES:
        raise W.WriteError(400, tr('status can only be ') + ' / '.join(PROGRESS_STATUSES))
    text = W._s(b, 'text', required=True, max_len=MAX_TEXT, label='text')
    major = b.get('major')
    if major is not None and not isinstance(major, bool):
        raise W.WriteError(400, tr('major can only be true / false'))
    need_mcp()
    cq = {k: (b.get(k) or '').strip() if isinstance(b.get(k), str) else '' for k in ('run', 'session', 'host_session', 'cwd')}
    who = resolve_caller(st, **cq)
    if cq['run'] and who['via'] != 'run':
        raise W.WriteError(400, tr('No such run: {v0}', v0=cq['run']))
    if not who['issue_id']:
        raise W.WriteError(400, tr('The board cannot find you (not a known run, conversation or workspace); cannot write progress'))
    d = _progress_dir(st, who)
    if not d:
        e = who.get('entry') or {}
        base = e.get('worktree') or e.get('cwd')       # the matched workspace's own dir, never a dir the caller names
        if not base or not os.path.isdir(base):
            raise W.WriteError(400, tr('This conversation has no working directory; cannot write progress'))
        d = _make_progress_dir(base, (e.get('title') or '').strip())
    line = {'ts': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'step': step, 'status': status, 'text': text}
    if major:
        line['major'] = True
    with open(os.path.join(d, 'progress.jsonl'), 'a', encoding='utf-8') as fh:
        fh.write(json.dumps(line, ensure_ascii=False) + '\n')
    st._bump()
    return {'path': os.path.join(d, 'progress.jsonl'), 'line': line, 'issue_id': who['issue_id']}


# ---------------------------------------------------------------- approvals

def approvals_list(m, q):
    return {'approvals': [A.to_json(a) for a in A.pending(_st(), limit_s=A.timeout_s(W.cfg()))]}


def _need_approval(st, aid):
    a = A.get(st, aid)
    if not a:
        raise W.WriteError(404, tr('No such approval request: {aid}', aid=aid))
    return a


def approval_get(m, q):
    st = _st()
    a = A.expire_if_due(st, _need_approval(st, m.group(1)), A.timeout_s(W.cfg()))
    return {'approval': A.to_json(a)}


def approval_wait(m, q):
    st = _st()
    _need_approval(st, m.group(1))
    try:
        t = float(_q(q, 'timeout') or 25)
    except ValueError:
        t = 25.0
    a = A.wait(st, m.group(1), max(0.0, min(t, A.MAX_WAIT_S)), A.timeout_s(W.cfg()))
    out = {'approval': A.to_json(a), 'final': a['state'] != 'pending'}
    if out['final']:
        out['reply'] = A.reply(a, a.get('input'))
    return out


def approval_create(m, b):
    need_mcp()
    tool = b.get('tool_name') or b.get('tool')
    if not isinstance(tool, str) or not tool.strip():
        raise W.WriteError(400, tr('tool_name is missing'))
    inp = b.get('input')
    if inp is None:
        inp = {}
    if not isinstance(inp, dict):
        raise W.WriteError(400, tr('input must be a JSON object'))
    run_id = b.get('run_id') or ''
    if not isinstance(run_id, str):
        raise W.WriteError(400, tr('run_id must be text'))
    tuid = b.get('tool_use_id')
    return {'approval': A.to_json(_wrap(A.create, _st(), run_id, tool, inp,
                                        tool_use_id=tuid if isinstance(tuid, str) else None,
                                        requested_by=b.get('requested_by') if isinstance(b.get('requested_by'), str) else None))}


def approval_cancel(m, b):
    need_mcp()
    return {'approval': A.to_json(_wrap(A.cancel, _st(), m.group(1)))}


def approval_decide(m, b):
    need_token()
    msg = W._s(b, 'message', max_len=500, label='message')
    return {'approval': A.to_json(_wrap(A.decide, _st(), m.group(1), b.get('decision'),
                                        remember=b.get('remember', False), message=msg))}


# ---------------------------------------------------------------- run requests

def run_requests_list(m, q):
    return {'run_requests': [A.request_json(r) for r in A.pending_requests(_st())]}


def run_request_create(m, b):
    st = _st()
    W._need_issue(st, b.get('issue_id'))
    profile = W._s(b, 'profile', required=True, max_len=40, label='profile')
    budget = _finite_budget(b)
    note = W._s(b, 'note', max_len=W.MAX_BODY, label='note')
    by = b.get('requested_by') if isinstance(b.get('requested_by'), str) else None
    rq = _wrap(A.request_run, st, W.cfg(), b['issue_id'], profile, budget, note=note, requested_by=by)
    return {'run_request': A.request_json(rq)}


def run_request_approve(m, b):
    need_token()
    disp = W._dispatch_module()
    mode = b.get('permission_mode')
    if mode is not None and mode not in B.PERMISSION_MODES:
        raise W.WriteError(400, tr('Permission mode not allowed: ') + str(mode))
    budget = _finite_budget(b)
    st = _st()
    rq = A.get_request(st, m.group(1))
    if not rq:
        raise W.WriteError(404, tr('No such dispatch request: {v0}', v0=m.group(1)))
    if rq['state'] != 'pending':
        raise W.WriteError(409, tr('This dispatch request was already handled'))
    try:
        rq, run = A.approve_request(st, W.cfg(), m.group(1), disp, budget_usd=budget, permission_mode=mode)
    except (Missing, Conflict) as e:
        raise W.WriteError(404 if isinstance(e, Missing) else 409, str(e))
    except Exception as e:            # same mapping as writes._call: an int `status` wins, else 400 / 404 / 500
        s = getattr(e, 'status', None)
        code = s if isinstance(s, int) and 400 <= s < 600 else (
            400 if isinstance(e, ValueError) else 404 if isinstance(e, LookupError) else 500)
        raise W.WriteError(code, tr('Dispatch failed: {v0}', v0=str(e) or type(e).__name__))
    return {'run_request': A.request_json(rq), 'run': run}


def run_request_reject(m, b):
    need_token()
    msg = W._s(b, 'message', max_len=500, label='message')
    return {'run_request': A.request_json(_wrap(A.reject_request, _st(), m.group(1), msg))}


READ = [
    (r'^/api/v2/tags$', tags_list),
    (r'^/api/v2/issues$', issues_list),
    (r'^/api/v2/issues/([^/]+)$', issue_get),
    (r'^/api/v2/context$', context),
    (r'^/api/v2/approvals$', approvals_list),
    (r'^/api/v2/approvals/([^/]+)$', approval_get),
    (r'^/api/v2/approvals/([^/]+)/wait$', approval_wait),
    (r'^/api/v2/run-requests$', run_requests_list),
]

WRITE = [
    ('POST', r'^/api/v2/tags$', tag_create),
    ('PATCH', r'^/api/v2/tags/([^/]+)$', tag_patch),
    ('DELETE', r'^/api/v2/tags/([^/]+)$', tag_delete),
    ('PATCH', r'^/api/v2/issues/([^/]+)/meta$', issue_meta),
    ('POST', r'^/api/v2/issues/([^/]+)/meta$', issue_meta),
    ('POST', r'^/api/v2/issues/([^/]+)/tags$', issue_add_tag),
    ('POST', r'^/api/v2/issues/([^/]+)/relations$', relation_create),
    ('DELETE', r'^/api/v2/relations/([^/]+)$', relation_delete),
    ('POST', r'^/api/v2/progress$', progress),
    ('POST', r'^/api/v2/approvals$', approval_create),
    ('POST', r'^/api/v2/approvals/([^/]+)$', approval_decide),
    ('POST', r'^/api/v2/approvals/([^/]+)/cancel$', approval_cancel),
    ('POST', r'^/api/v2/run-requests$', run_request_create),
    ('POST', r'^/api/v2/run-requests/([^/]+)/approve$', run_request_approve),
    ('POST', r'^/api/v2/run-requests/([^/]+)/reject$', run_request_reject),
]
